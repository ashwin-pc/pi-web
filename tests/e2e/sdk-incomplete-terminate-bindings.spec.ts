import { text, tool } from "../fixtures/scriptedModel.js";
import { rows } from "../fixtures/scriptedHost.js";
import { readFileSync } from "node:fs";
import { expect, test } from "./helpers/scriptedProviderTest.js";

test("continues an incomplete tool-result turn without adding a user message (SDK terminate)", async ({
  page,
  sdkApp,
}) => {
  const id = await sdkApp.initial({
    name: "Current mock session",
    terminateTool: true,
    turns: [
      [tool("fixture_echo", { value: "synthetic" }, "terminated-tool")],
      [text("Completed after manual continue.")],
    ],
  });

  await page.context().setExtraHTTPHeaders({
    "x-scripted-fixture-user": "synthetic-owner",
    "x-pi-web-test-client-intent": "playwright-test",
  });
  const target = `${sdkApp.origin}/?sessionId=${id}`;
  await page.goto(target);
  await page
    .locator("#settingDensitySelect")
    .evaluate((select: HTMLSelectElement) => {
      select.value = "compact";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  await page.locator("#prompt").fill("incomplete tool result");
  await page.locator("#primaryButton").click();

  const incompleteCard = page
    .locator(".runtimeErrorCard", { hasText: "response incomplete" })
    .last();
  await expect(incompleteCard).toBeVisible();
  await expect(incompleteCard.locator(".toolCardBody")).toHaveCount(1);
  await expect(incompleteCard.locator(".toolCardBody")).toBeVisible();
  await expect(incompleteCard.locator(".toolCardBody")).toContainText(
    "Continue from the current context",
  );
  await expect(
    incompleteCard.locator(".runtimeErrorAction", { hasText: "Continue" }),
  ).toBeVisible();
  await expect(
    incompleteCard.locator(".runtimeErrorAction", { hasText: "Switch model" }),
  ).toBeVisible();

  await page.reload();
  const reloadedIncompleteCard = page
    .locator(".runtimeErrorCard", { hasText: "response incomplete" })
    .last();
  await expect(reloadedIncompleteCard).toBeVisible();
  await reloadedIncompleteCard
    .locator(".runtimeErrorAction", { hasText: "Continue" })
    .click();
  await expect(
    page
      .locator(".message.assistant", {
        hasText: "Completed after manual continue.",
      })
      .last(),
  ).toBeVisible();
  await expect(
    page.locator(".message.user", {
      hasText: "Please retry the previous request.",
    }),
  ).toHaveCount(0);

  await sdkApp.idle(id);
  expect(sdkApp.requests(id)).toHaveLength(2);
  expect(
    sdkApp.requests(id)[1]!.messages.filter((row) => row.role !== "system"),
  ).toMatchObject([
    {
      role: "user",
      content: [{ type: "text", text: "incomplete tool result" }],
    },
    { role: "assistant", stopReason: "toolUse" },
    {
      role: "toolResult",
      toolCallId: "terminated-tool",
      toolName: "fixture_echo",
      isError: false,
      content: [{ type: "text", text: "Echo: synthetic" }],
    },
  ]);
  const history = rows((await sdkApp.messages(id)).messages).filter(
    (row) => row.role !== "system",
  );
  expect(history.map((row) => row.role)).toEqual([
    "user",
    "assistant",
    "toolResult",
    "assistant",
  ]);
  const state = await sdkApp.state(id);
  expect(state.sessionId).toBe(id);
  const entries = readFileSync(String(state.sessionFile), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(entries[0]).toMatchObject({ type: "session", id });
  expect(
    entries
      .filter((row) => row.type === "message" && row.message.role !== "system")
      .map((row) => row.message.role),
  ).toEqual(["user", "assistant", "toolResult", "assistant"]);
  expect(new Set(entries.slice(1).map((row) => row.id)).size).toBe(
    entries.length - 1,
  );
});
