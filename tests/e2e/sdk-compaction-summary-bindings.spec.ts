import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { expect, test } from "./helpers/scriptedProviderTest.js";

test("renders completed compaction summaries through the real SDK", async ({ page, sdkApp }) => {
  // Populate eligible history through real SDK reads before compacting.
  const fixture = await ScriptedProviderPage.prepareCompaction(sdkApp, page, "compactionSummary");
  await page.goto(`${sdkApp.origin}/?sessionId=${fixture.binding.sessionId}`);
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await page.locator("#prompt").fill("compact context");
  await page.locator("#primaryButton").click();
  const compaction = page.locator(".message.system.compaction").last();
  await expect(compaction).toContainText(
    `Context compacted from ${fixture.tokensBefore().toLocaleString("en-US")} tokens.`,
  );
  await expect(compaction).toContainText("Mock compacted context summary.");
  await fixture.drainAndVerify();
});

test.describe("native summarized branch retries", () => {
  test.use({ sdkRuntimePreset: "branchSummaryRetry" });
  test("shows actual summarization retries without invented metadata", async ({ page, sdkApp }) => {
    // Exercise the real SDK branch navigation and summary retry.
    const fixture = await ScriptedProviderPage.prepareCompaction(
      sdkApp,
      page,
      "branchSummaryRetry",
    );
    await page.goto(`${sdkApp.origin}/?sessionId=${fixture.binding.sessionId}`);
    await fixture.startSummary();
    const card = page.locator(".toolCard.runtimeErrorCard").last();
    await expect(card).toContainText("retrying summary");
    await expect(card).toContainText("attempt 2/3");
    await expect(card).toContainText("retrying branch summary");
    await fixture.drainAndVerify();
  });
});
