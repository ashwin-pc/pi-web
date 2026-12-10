import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { copyFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const artifactPath = resolve(".pi/web/artifacts/activity-progress-tab-switch.webm");
test.skip(process.env.PI_WEB_CAPTURE_VIDEO !== "1", "Opt-in capture test; set PI_WEB_CAPTURE_VIDEO=1 to record the demo video.");
test.use({ video: { mode: "on", size: { width: 1280, height: 800 } } });

test("base-6440a58e8ea7 activity-progress-video:11-60 records native activity and tool timers after switching session tabs", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.prepareNativeTools(app, page, "activity");
  if (!fixture.older) throw new Error("Missing genuine older video role");
  await seedSessionUiState(page, {
    pinnedSessions: [
      { id: fixture.binding.sessionId, label: "Current mock session" },
      { id: fixture.older.sessionId, label: "Older mock session" },
    ], sessionMarkers: [],
  }, { ownedOrigin: app.listenerReceipt.origin, mutationHeaders: app.mutationHeaders });
  const target = new URL("/", app.listenerReceipt.origin);
  target.searchParams.set("sessionId", fixture.binding.sessionId);
  await page.goto(target.href);
  await expect(page.locator("#sessionBar")).toBeVisible();
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await page.locator("#prompt").fill("progress demo");
  await page.locator("#primaryButton").click();
  const liveCard = page.locator(".toolCard.toolCard--running", { hasText: "read" }).last();
  await expect(liveCard).toBeVisible();
  // Approved native running/timer oracle; stock read emits no fake Opening partial.
  await expect(liveCard.locator(".toolCardProgress")).toContainText(/running/);
  await page.waitForTimeout(2300);
  await expect(page.locator("#runtimeStatus")).toContainText(/Running [2-9]s|Running \d+m/);
  await expect(liveCard.locator(".toolCardProgress")).toContainText(/running [2-9]s|running \d+m/);
  await page.reload();
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await expect(page.locator("#runtimeStatus")).toContainText(/Running [2-9]s|Running \d+m/);
  await expect(page.locator(".toolCard.toolCard--running", { hasText: "read" }).last().locator(".toolCardProgress")).toContainText(/running [2-9]s|running \d+m/);
  await page.waitForTimeout(600);
  await page.locator(".sessionBarTab").filter({ hasText: "Older mock session" }).click();
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  await page.waitForTimeout(600);
  await page.locator(".sessionBarTab").filter({ hasText: "Current mock session" }).click();
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  const restoredCard = page.locator(".toolCard.toolCard--running", { hasText: "read" }).last();
  await expect(page.locator("#runtimeStatus")).toContainText(/Running [2-9]s|Running \d+m/);
  await expect(restoredCard).toBeVisible();
  await expect(restoredCard.locator(".toolCardProgress")).toContainText(/running [2-9]s|running \d+m/);
  await page.waitForTimeout(1200);
  const video = page.video();
  await page.close();
  if (!video) throw new Error("Playwright video capture was not enabled");
  await mkdir(dirname(artifactPath), { recursive: true });
  await copyFile(await video.path(), artifactPath);
  await fixture.drainAndVerify();
});
