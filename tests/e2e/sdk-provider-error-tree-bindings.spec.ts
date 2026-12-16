import { openScriptedPage } from "./helpers/scriptedPage.js";
import { rows } from "../fixtures/scriptedHost.js";
import { expect, test } from "./helpers/scriptedProviderTest.js";

test("renders assistant provider errors as compact expandable error cards in chat", async ({
  sdkApp: app,
  page,
}) => {
  const failure =
    'Codex error: {"type":"error","error":{"type":"usage_limit_reached","message":"The usage limit has been reached","resets_in_seconds":120},"status_code":429}';
  const setting = await page.request.patch(app.origin + "/api/settings", {
    headers: app.headers,
    data: { appearance: { density: "compact" } },
  });
  expect(setting.ok()).toBe(true);
  await setting.dispose();
  const binding = await openScriptedPage(app, page, {
    input: "provider error",
    name: "Fixture error",
    turns: [[{ type: "error", message: failure }]],
  });
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");

  await page.locator("#prompt").fill("provider error");
  await page.locator("#primaryButton").click();

  const card = page.locator(".runtimeErrorCard.toolCard--error").last();
  await expect(card).toBeVisible();
  await expect(card).toHaveClass(/toolCard--compactCollapsed/);
  await expect(card.locator(".toolCardName")).toHaveText("assistant error");
  await expect(card.locator(".toolCardSubtitle")).toContainText(
    "The usage limit has been reached",
  );
  await expect(card.locator(".toolCardBody")).toBeHidden();

  const collapsedHeight = await card.evaluate(
    (el: HTMLElement) => el.getBoundingClientRect().height,
  );
  expect(collapsedHeight).toBeLessThanOrEqual(32);

  await card.locator(".toolCardExpandToggle").click();
  await expect(card).not.toHaveClass(/toolCard--compactCollapsed/);
  await expect(card.locator(".toolCardBody")).toBeVisible();
  await expect(card.locator(".toolCardBody")).toContainText(
    "usage_limit_reached",
  );

  await app.idle(binding.sessionId);
  expect(app.requests(binding.sessionId)).toHaveLength(1);
  expect(app.log("response", binding.sessionId)).toMatchObject([
    { stopReason: "error", output: { errorMessage: failure } },
  ]);
  expect(
    rows((await app.messages(binding.sessionId)).messages).filter(
      (row) => row.role === "assistant",
    ),
  ).toMatchObject([{ raw: { stopReason: "error", errorMessage: failure } }]);
});
