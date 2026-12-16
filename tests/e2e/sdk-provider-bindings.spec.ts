import { record, rows } from "../fixtures/scriptedHost.js";
import { expectPrefix } from "../fixtures/scriptedAssertions.js";
import { openScriptedPage, pageSettings } from "./helpers/scriptedPage.js";
import { examples } from "../fixtures/scriptedExamples.js";
import {
  exactAttempt,
  expect,
  sentOnce,
  test,
} from "./helpers/scriptedProviderTest.js";

test("clicking stop aborts streaming", async ({ sdkApp: app, page }) => {
  const binding = await openScriptedPage(
    app,
    page,
    examples.slowTask,
    pageSettings.stop,
  );
  const wire = await app.wire(binding.sessionId);
  await page.locator("#prompt").fill("slow running task");
  await page.locator("#primaryButton").click();

  await Promise.all([
    expect(page.locator("#stopButton")).toBeVisible(),
    (async () => {
      await app.wait("hold", binding.sessionId);
      await expectPrefix(wire, binding.sessionId);
    })(),
  ]);
  // Gate remains CLOSED; actual button is the first/only cancellation initiator.
  await page.locator("#stopButton").click();
  await expect(page.locator("#stopButton")).toBeHidden({ timeout: 3000 });

  // Verify SDK cancellation after the UI Stop oracle.
  await app.wait("hold", binding.sessionId);
  await expectPrefix(wire, binding.sessionId);
  await app.wait(
    "response",
    binding.sessionId,
    (row) => row.turn === 0 && row.stopReason === "aborted",
  );
  await app.idle(binding.sessionId);
  expect(
    app
      .log("response", binding.sessionId)
      .some((row) => row.turn === 0 && row.stopReason === "stop"),
  ).toBe(false);
  const messages = await sentOnce(app, binding);
  const assistant = messages.find(
    (message) =>
      message.role === "assistant" &&
      record(message.raw).stopReason === "aborted",
  );
  expect(assistant).toBeDefined();
  expect(record(assistant?.raw).content).toEqual([
    { type: "text", text: "Prefix — " },
  ]);
  for (const message of messages.filter(
    (message) => message.role === "assistant",
  )) {
    expect(
      rows(record(message.raw).content).some(
        (block) =>
          typeof block.text === "string" &&
          block.text.includes("Tail complete"),
      ),
    ).toBe(false);
  }
  exactAttempt(app, binding, "aborted");
});

test("streams assistant thinking parts as separate cards", async ({
  sdkApp: app,
  page,
}) => {
  const binding = await openScriptedPage(
    app,
    page,
    examples.thinkingCard,
    undefined,
  );
  await page.locator("#prompt").fill("please show a thinking card");
  await page.locator("#primaryButton").click();

  const card = page.locator(".toolCard.toolCard--thinking").last();
  // Observe the DOM concurrently with SDK readiness after Send.
  await Promise.all([
    (async () => {
      await expect(card.locator(".toolCardName")).toHaveText("thinking");
      await expect(card).toHaveClass(/toolCard--thinkingStreaming/);
      await expect(card.locator(".toolCardBody")).toContainText(
        "First I will inspect the request",
      );
      await expect(
        page.locator(".message.assistant > .body:empty"),
      ).toHaveCount(0);
      await expect(card.locator(".toolCardThinkingHeading")).toHaveText(
        "Inspecting request",
      );
      await expect(card.locator(".toolCardThinkingHeading")).toHaveCSS(
        "font-weight",
        "800",
      );
      await expect(card.locator(".toolCardBody")).not.toContainText(
        "**Inspecting request**",
      );
    })(),
    app.wait("hold", binding.sessionId),
  ]);
  // Only after ALL seven live predicates: finish real SDK thinking and text, no timer sleep.
  app.release("model");
  await expect(page.locator(".message.assistant").last()).toContainText(
    "Final answer after thinking.",
  );
  await expect(page.locator(".message.assistant").last()).not.toContainText(
    "First I will inspect",
  );

  await app.wait(
    "response",
    binding.sessionId,
    (row) => row.turn === 0 && row.stopReason === "stop",
  );
  await app.idle(binding.sessionId);
  const messages = await sentOnce(app, binding);
  const assistants = messages.filter((message) => message.role === "assistant");
  expect(assistants).toHaveLength(1);
  expect(record(assistants[0]?.raw).content).toEqual([
    {
      type: "thinking",
      thinking:
        "**Inspecting request**\n\nFirst I will inspect the request and decide what to answer.",
    },
    { type: "text", text: "Final answer after thinking." },
  ]);
  exactAttempt(app, binding, "done");
});
