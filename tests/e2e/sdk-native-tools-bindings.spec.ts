import type { Page } from "@playwright/test";
import { ScriptedHost, record, rows } from "../fixtures/scriptedHost.js";
import { examples } from "../fixtures/scriptedExamples.js";
import { nativeRead, editBefore, editAfter } from "../fixtures/scriptedData.js";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./helpers/scriptedProviderTest.js";

async function navigate(app: ScriptedHost, page: Page, sessionId: string) {
  const target = new URL("/", app.origin);
  target.searchParams.set("sessionId", sessionId);
  await page.goto(target.href);
}

test("renders tool results as tool cards instead of tool bubbles", async ({
  sdkApp: app,
  page,
}) => {
  const fixture = await prepareNativeTools(app, page, "tool");
  await navigate(app, page, fixture.binding.sessionId);
  await page.locator("#prompt").fill("use tool");
  await page.locator("#primaryButton").click();

  const card = page.locator(".toolCard.toolCard--success").last();
  await expect(card).toBeVisible();
  await expect(card.locator(".toolCardName")).toHaveText("read");
  await expect(card.locator(".toolCardSubtitle")).toHaveText(fixture.readPath);
  await expect(card.locator(".toolCardBody")).toContainText(
    "file contents here",
  );
  await expect(page.locator(".toolCard--running")).toHaveCount(0);
  await expect(page.locator(".message.tool")).toHaveCount(0);
  await fixture.drainAndVerify();
});

test("restores pending tool calls after refresh", async ({
  sdkApp: app,
  page,
}) => {
  const fixture = await prepareNativeTools(app, page, "pending");
  await navigate(app, page, fixture.binding.sessionId);
  await page.locator("#prompt").fill("pending tool refresh");
  await page.locator("#primaryButton").click();

  const liveCard = page
    .locator(".toolCard.toolCard--running", { hasText: "read" })
    .last();
  await expect(liveCard).toBeVisible();
  await expect(liveCard.locator(".toolCardSubtitle")).toHaveText(
    fixture.readPath,
  );

  await page.reload();

  const restoredCard = page
    .locator(".toolCard.toolCard--running", { hasText: "read" })
    .last();
  await expect(restoredCard).toBeVisible();
  await expect(restoredCard.locator(".toolCardSubtitle")).toHaveText(
    fixture.readPath,
  );
  await expect(page.locator(".message.tool")).toHaveCount(0);
  await fixture.drainAndVerify();
});

test("renders edit tool calls as a responsive intraline diff with an icon layout toggle", async ({
  sdkApp: app,
  page,
}) => {
  const fixture = await prepareNativeTools(app, page, "edit");
  await navigate(app, page, fixture.binding.sessionId);
  await page.locator("#prompt").fill("edit diff");
  await page.locator("#primaryButton").click();

  const card = page
    .locator(".toolCard.toolCard--success", { hasText: "edit" })
    .last();
  await expect(card).toBeVisible();
  await expect(card.locator(".toolCardName")).toHaveText("edit");
  await expect(card.locator(".toolCardSubtitle")).toHaveText(fixture.editPath);
  const startsStacked = (page.viewportSize()?.width || 0) <= 700;
  await expect(card.locator(".diffContainer")).toHaveClass(
    startsStacked ? /diffContainer--stacked/ : /diffContainer--sideBySide/,
  );
  await expect(card.locator(".diffLayoutToggle")).toHaveAttribute(
    "aria-label",
    startsStacked
      ? "Switch to side-by-side diff view"
      : "Switch to top/bottom diff view",
  );
  await expect(card.locator(".diffLayoutToggle svg")).toHaveCount(1);
  await expect(card.locator(".diffLine--changed")).toHaveCount(2);
  await expect(card.locator(".diffWord--del", { hasText: "41" })).toBeVisible();
  await expect(card.locator(".diffWord--add", { hasText: "42" })).toBeVisible();
  await expect(
    card.locator(".diffWord--del", { hasText: "log" }),
  ).toBeVisible();
  await expect(
    card.locator(".diffWord--add", { hasText: "info" }),
  ).toBeVisible();
  await expect(card.locator(".toolCardBody")).toHaveCount(0);

  await card.locator(".diffLayoutToggle").click();
  await expect(card.locator(".diffContainer")).toHaveClass(
    startsStacked ? /diffContainer--sideBySide/ : /diffContainer--stacked/,
  );
  await expect(card.locator(".diffLayoutToggle")).toHaveAttribute(
    "aria-label",
    startsStacked
      ? "Switch to top/bottom diff view"
      : "Switch to side-by-side diff view",
  );
  await fixture.drainAndVerify();
});

async function prepareNativeTools(
  app: ScriptedHost,
  page: Page,
  kind: "tool" | "pending" | "edit",
) {
  const script =
    kind === "edit"
      ? examples.nativeEdit
      : kind === "pending"
        ? examples.nativePending
        : examples.nativeTool;
  const id = await app.initial(script);
  const readPath = "src/native/read.txt",
    editPath = "src/native/example.ts";
  mkdirSync(join(app.root, "workspace/src/native"), { recursive: true });
  writeFileSync(
    join(app.root, "workspace", kind === "edit" ? editPath : readPath),
    kind === "edit" ? editBefore : nativeRead,
  );

  await page.context().setExtraHTTPHeaders({
    "x-scripted-fixture-user": "synthetic-owner",
    "x-pi-web-test-client-intent": "playwright-test",
  });
  return {
    binding: { sessionId: id },
    readPath,
    editPath,
    async drainAndVerify() {
      await app.idle(id);
      const requests = app.requests(id);
      expect(requests).toHaveLength(2);
      const starts = app.log("tool_execution_start", id),
        ends = app.log("tool_execution_end", id);
      expect(starts).toHaveLength(1);
      expect(ends).toHaveLength(1);
      expect(ends[0]).toMatchObject({
        toolCallId: starts[0]!.toolCallId,
        toolName: kind === "edit" ? "edit" : "read",
        isError: false,
      });
      const result = requests[1]!.messages.filter(
        (row) => row.role === "toolResult",
      );
      expect(result).toMatchObject([
        {
          toolCallId: starts[0]!.toolCallId,
          toolName: ends[0]!.toolName,
          isError: false,
          content: record(ends[0]!.result).content,
        },
      ]);
      expect(
        readFileSync(
          join(app.root, "workspace", kind === "edit" ? editPath : readPath),
          "utf8",
        ),
      ).toBe(kind === "edit" ? editAfter : nativeRead);
      const history = rows((await app.messages(id)).messages).filter(
        (row) => row.role !== "system",
      );
      expect(history.map((row) => row.role)).toEqual([
        "user",
        "assistant",
        "toolResult",
        "assistant",
      ]);
      expect(record(history[3]!.raw)).toMatchObject({
        stopReason: "stop",
        content: [{ type: "text", text: "Mock response." }],
      });
      const context = await app.get(`/api/session/context?sessionId=${id}`);
      expect(
        rows(record(context.tools).configured).find(
          (row) => row.name === (kind === "edit" ? "edit" : "read"),
        ),
      ).toMatchObject({ sourceInfo: { source: "builtin" } });
    },
  };
}
