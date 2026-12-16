import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  convertToLlm,
  serializeConversation,
  findCutPoint,
  DEFAULT_COMPACTION_SETTINGS,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { record, rows } from "../fixtures/scriptedHost.js";
import { seedReply as seedFinal } from "../fixtures/scriptedData.js";
import { text, tool } from "../fixtures/scriptedModel.js";
import { expect, test } from "./helpers/scriptedProviderTest.js";

const summary = "Mock compacted context summary.";
const input = "Can you add image attachments?";
const evidence = (index: number) =>
  (
    `Evidence ${index + 1}: preserve launch decisions, customer needs, and measured outcomes.`.padEnd(
      95,
      " ",
    ) + "\n"
  ).repeat(128);
const agentEvents = (events: Record<string, unknown>[]) =>
  events
    .filter((row) => row.type === "agent_event")
    .map((row) => record(row.event));

test("renders completed compaction summaries through the real SDK", async ({
  page,
  sdkApp,
}) => {
  const paths = Array.from(
    { length: 8 },
    (_, index) => `compaction-evidence/evidence-${index}.txt`,
  );
  const id = await sdkApp.initial({
    name: "Current mock session",
    tools: ["read"],
    compactOn: ["compact context"],
    turns: [
      paths.map((path, index) =>
        tool("read", { path }, `summary-read-${index}`),
      ),
      [text(seedFinal)],
    ],
  });
  sdkApp.fallback({ turns: [[text(summary)]] });
  mkdirSync(join(sdkApp.root, "workspace/compaction-evidence"), {
    recursive: true,
  });
  paths.forEach((path, index) =>
    writeFileSync(join(sdkApp.root, "workspace", path), evidence(index)),
  );
  await sdkApp.prompt(id, input);
  const before = await sdkApp.idle(id);
  const tokensBefore = Number(
    record(sdkApp.log("agent_end", id).at(-1)!.contextUsage).tokens,
  );
  expect(tokensBefore).toBeGreaterThan(20000);
  const entries = readFileSync(String(before.sessionFile), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .slice(1) as SessionEntry[];
  const cut = findCutPoint(
    entries,
    0,
    entries.length,
    DEFAULT_COMPACTION_SETTINGS.keepRecentTokens,
  );
  expect(cut.isSplitTurn).toBe(true);
  const keptId = entries[cut.firstKeptEntryIndex]!.id;
  const expectedConversation = serializeConversation(
    convertToLlm(
      entries
        .slice(cut.turnStartIndex, cut.firstKeptEntryIndex)
        .flatMap((entry) =>
          entry.type === "message" && entry.message.role !== "system"
            ? [entry.message]
            : [],
        ),
    ),
  );
  const wire = await sdkApp.wire(id);

  await page.context().setExtraHTTPHeaders({
    "x-scripted-fixture-user": "synthetic-owner",
    "x-pi-web-test-client-intent": "playwright-test",
  });
  await page.goto(`${sdkApp.origin}/?sessionId=${id}`);
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await page.locator("#prompt").fill("compact context");
  await page.locator("#primaryButton").click();
  const compaction = page.locator(".message.system.compaction").last();
  await expect(compaction).toContainText(
    `Context compacted from ${tokensBefore.toLocaleString("en-US")} tokens.`,
  );
  await expect(compaction).toContainText(summary);

  await sdkApp.wait("compact_complete", id);
  await sdkApp.idle(id);
  const requests = sdkApp.requests();
  expect(requests).toHaveLength(3);
  expect(requests.slice(0, 2).map((row) => row.sessionId)).toEqual([id, id]);
  expect(requests[2]!.sessionId).not.toBe(id);
  expect(requests[2]!.tools).toEqual([]);
  expect(JSON.stringify(requests[2]!.messages)).toContain(
    JSON.stringify(expectedConversation).slice(1, -1),
  );
  expect(sdkApp.log("tool_execution_end", id)).toHaveLength(8);
  paths.forEach((_, index) =>
    expect(
      sdkApp
        .log("tool_execution_end", id)
        .find((row) => row.toolCallId === `summary-read-${index}`),
    ).toMatchObject({
      toolName: "read",
      isError: false,
      result: { content: [{ type: "text", text: evidence(index) }] },
    }),
  );
  expect(
    requests[1]!.messages.filter((row) => row.role === "toolResult"),
  ).toHaveLength(8);
  const lifecycle = agentEvents(wire.events).filter(
    (row) => row.type === "compaction_start" || row.type === "compaction_end",
  );
  expect(lifecycle).toMatchObject([
    { type: "compaction_start", reason: "manual" },
    {
      type: "compaction_end",
      reason: "manual",
      aborted: false,
      willRetry: false,
      result: { tokensBefore, firstKeptEntryId: keptId },
    },
  ]);
  const history = rows((await sdkApp.messages(id)).messages);
  const compacted = history.filter(
    (row) => record(row.raw).role === "compactionSummary",
  );
  expect(compacted).toHaveLength(1);
  expect(compacted[0]!.raw).toMatchObject({
    tokensBefore,
    summary: expect.stringContaining(summary),
  });
  const tree = await sdkApp.get(`/api/session/tree?sessionId=${id}`);
  expect(tree.leafId).toBe(compacted[0]!.entryId);
  expect(rows(tree.nodes)).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: keptId })]),
  );
  const result = record(lifecycle[1]!.result);
  const usage = record(result.usage);
  expect(Number(usage.input)).toBeGreaterThan(0);
  expect(usage.totalTokens).toBe(Number(usage.input) + Number(usage.output));
  expect(usage).toMatchObject(
    record(record(sdkApp.log("response").at(-1)!.output).usage),
  );
  const persisted = readFileSync(String(before.sessionFile), "utf8")
    .trim()
    .split("\n")
    .map((line) => record(JSON.parse(line)))
    .filter((row) => row.type === "compaction")
    .at(-1)!;
  expect(persisted).toMatchObject({
    id: compacted[0]!.entryId,
    firstKeptEntryId: keptId,
    tokensBefore,
    summary: result.summary,
    usage,
  });
  expect(persisted.fromHook).not.toBe(true);
  expect(sdkApp.log("session_start")).toHaveLength(1);
});

test.describe("native summarized branch retries", () => {
  test.use({
    sdkRetry: {
      enabled: true,
      maxRetries: 3,
      baseDelayMs: 400,
      maxAgentDelayMs: 800,
      provider: { maxRetries: 0 },
    },
  });
  test("shows actual summarization retries without invented metadata", async ({
    page,
    sdkApp,
  }) => {
    const inputA = "Prepare launch evidence branch A.",
      inputB = "Prepare launch evidence branch B.";
    const replyA = "Launch evidence branch A is ready.",
      replyB = "Launch evidence branch B is ready.";
    const error = "summary provider busy (503)";
    const id = await sdkApp.initial({
      name: "Current mock session",
      turns: [[text(replyA)], [text(replyB)]],
    });
    const root = await sdkApp.get(`/api/session/tree?sessionId=${id}`);
    await sdkApp.prompt(id, inputA);
    await sdkApp.idle(id);
    const target = String(
      (await sdkApp.get(`/api/session/tree?sessionId=${id}`)).leafId,
    );
    await sdkApp.request("/api/session/tree/navigate", {
      sessionId: id,
      targetId: root.leafId,
    });
    await sdkApp.prompt(id, inputB);
    await sdkApp.idle(id);
    const abandoned = String(
      (await sdkApp.get(`/api/session/tree?sessionId=${id}`)).leafId,
    );
    sdkApp.fallback({
      turns: [
        [
          { type: "delay", milliseconds: 500 },
          { type: "error", message: error },
        ],
        [
          { type: "delay", milliseconds: 500 },
          { type: "error", message: error },
        ],
        [{ type: "delay", milliseconds: 500 }, text(summary)],
      ],
    });
    const wire = await sdkApp.wire(id);

    await page.context().setExtraHTTPHeaders({
      "x-scripted-fixture-user": "synthetic-owner",
      "x-pi-web-test-client-intent": "playwright-test",
    });
    let browserHello = false;
    page.on("websocket", (socket) => {
      if (new URL(socket.url()).host !== new URL(sdkApp.origin).host) return;
      socket.on("framereceived", (frame) => {
        const message = record(JSON.parse(String(frame.payload)));
        if (message.type === "hello" && message.sessionId === id)
          browserHello = true;
      });
    });
    await page.goto(`${sdkApp.origin}/?sessionId=${id}`);
    await sdkApp.until(() => browserHello);
    // Dispatch without awaiting completion: the UI assertions observe the live retry.
    const navigation = sdkApp.request("/api/session/tree/navigate", {
      sessionId: id,
      targetId: target,
      summarize: true,
    });
    void navigation.catch(() => undefined);
    const card = page.locator(".toolCard.runtimeErrorCard").last();
    await expect(card).toContainText("retrying summary");
    await expect(card).toContainText("attempt 2/3");
    await expect(card).toContainText("retrying branch summary");

    await navigation;
    await sdkApp.idle(id);
    const requests = sdkApp.requests();
    expect(requests).toHaveLength(5);
    expect(requests.slice(0, 2).map((row) => row.sessionId)).toEqual([id, id]);
    const nativeIds = requests.slice(2).map((row) => row.sessionId);
    expect(new Set(nativeIds).size).toBe(1);
    expect(nativeIds[0]).not.toBe(id);
    for (const request of requests.slice(2)) {
      expect(request.tools).toEqual([]);
      expect(JSON.stringify(request.messages)).toContain(inputB);
      expect(JSON.stringify(request.messages)).toContain(replyB);
      expect(JSON.stringify(request.messages)).not.toContain(replyA);
    }
    expect(
      sdkApp
        .log("response")
        .slice(2)
        .map((row) => row.stopReason),
    ).toEqual(["error", "error", "stop"]);
    const retries = agentEvents(wire.events).filter(
      (row) => row.type === "auto_retry_start" || row.type === "auto_retry_end",
    );
    expect(retries.map((row) => row.source)).toEqual([
      "summarization",
      "branchSummary",
      "summarization",
      "branchSummary",
      "summarization",
    ]);
    expect(retries[0]).toMatchObject({
      attempt: 1,
      maxAttempts: 3,
      delayMs: 400,
      errorMessage: error,
    });
    expect(retries[2]).toMatchObject({
      attempt: 2,
      maxAttempts: 3,
      delayMs: 800,
      errorMessage: error,
    });
    expect(retries[4]).toMatchObject({ type: "auto_retry_end", success: true });
    for (const event of [retries[1]!, retries[3]!])
      for (const key of ["attempt", "maxAttempts", "delayMs", "errorMessage"])
        expect(event).not.toHaveProperty(key);
    const tree = await sdkApp.get(`/api/session/tree?sessionId=${id}`);
    expect(
      rows(tree.nodes).find((row) => row.id === target)?.isOnActivePath,
    ).toBe(true);
    const summaries = rows((await sdkApp.messages(id)).messages).filter(
      (row) => record(row.raw).role === "branchSummary",
    );
    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.raw).toMatchObject({
      summary: expect.stringContaining(summary),
    });
    const state = await sdkApp.state(id);
    const persisted = readFileSync(String(state.sessionFile), "utf8")
      .trim()
      .split("\n")
      .map((line) => record(JSON.parse(line)))
      .filter((row) => row.type === "branch_summary")
      .at(-1)!;
    expect(persisted).toMatchObject({
      id: summaries[0]!.entryId,
      fromId: abandoned,
      summary: expect.stringContaining(summary),
    });
    expect(tree.leafId).toBe(persisted.id);
    expect(persisted.fromHook).not.toBe(true);
    const usage = record(persisted.usage);
    expect(Number(usage.input)).toBeGreaterThan(0);
    expect(usage.totalTokens).toBe(Number(usage.input) + Number(usage.output));
    expect(usage).toMatchObject(
      record(record(sdkApp.log("response").at(-1)!.output).usage),
    );
    expect(sdkApp.log("session_start")).toHaveLength(1);
  });
});
