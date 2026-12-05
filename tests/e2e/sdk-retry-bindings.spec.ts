import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// Explicit finite SDK settings, selected before actual SDK startup; not title inference.
test.use({ sdkRuntimePreset: "retryErrors" });

// TODO(#167): Re-enable after multi-harness terminal-error presentation is wired
// through settlement and Reload, with truthful attempt counts and real SDK manual
// continuation verified. See https://github.com/ashwin-pc/pi-web/pull/167.
// User-approved temporary deferral: keep the original retry-errors.spec.ts test
// enabled, preserve this body, and do not count this skipped SDK port as migrated.
test.skip("base-21428207c489 retry-errors:8-40 shows retryable model errors live and terminal retry affordances", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openRetryErrors(app, page);
  await page.locator("#prompt").fill("retry failure");
  await page.locator("#primaryButton").click();

  const retryCard = page.locator(".runtimeErrorCard").last();
  await expect(retryCard.locator(".toolCardName")).toHaveText("retrying assistant request");
  await expect(retryCard.locator(".toolCardSubtitle")).toContainText("Throttling error (429)");
  await expect(retryCard.locator(".toolCardSubtitle")).toContainText("attempt 1/3");
  await expect(page.locator("#runtimeStatus")).toContainText("retrying");
  await expect(page.locator("#stopButton")).toBeVisible();
  await expect(retryCard).not.toContainText("_readableState");

  const terminalCard = page.locator(".runtimeErrorCard", { hasText: "response failed" }).last();
  await expect(terminalCard).toBeVisible();
  await expect(terminalCard.locator(".toolCardSubtitle")).toContainText("Service unavailable (503)");
  await expect(terminalCard.locator(".runtimeErrorAction", { hasText: "Retry" })).toBeVisible();
  await expect(terminalCard.locator(".runtimeErrorAction", { hasText: "Switch model" })).toBeVisible();
  await expect(page.locator(".runtimeErrorCard", { hasText: "_readableState" })).toHaveCount(0);
  await expect(page.locator("#stopButton")).toBeHidden();

  await page.reload();
  const reloadedTerminalCard = page.locator(".runtimeErrorCard", { hasText: "response failed" }).last();
  await expect(reloadedTerminalCard).toBeVisible();
  await expect(reloadedTerminalCard.locator(".toolCardSubtitle")).toContainText(/failed after \d+ attempts/);
  await expect(reloadedTerminalCard.locator(".runtimeErrorAction", { hasText: "Retry" })).toBeVisible();
  await expect(page.locator(".runtimeErrorCard", { hasText: "assistant error" })).toHaveCount(0);

  await reloadedTerminalCard.locator(".runtimeErrorAction", { hasText: "Retry" }).click();
  await expect(page.locator(".message.assistant", { hasText: "Recovered after manual continue." }).last()).toBeVisible();
  await expect(page.locator(".message.user", { hasText: "Please retry the previous request." })).toHaveCount(0);

  await fixture.drainAndVerify();
});
