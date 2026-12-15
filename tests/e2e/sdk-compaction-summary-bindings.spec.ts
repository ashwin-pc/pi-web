import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";
import { expect,test } from "./helpers/scriptedProviderTest.js";

// User-approved SDK-only history/count/controller adaptations. Originals and their goldens remain unchanged.
test("renders completed compaction summaries through the real SDK", async ({ page, sdkApp }) => {
  // base-874ce22c624e: genuine eligible setup replaces mock canned usage/history.
  const fixture = await ScriptedProviderPage.prepareCompaction(sdkApp, page, "compactionSummary");
  await page.goto(`${sdkApp.listenerReceipt.origin}/?sessionId=${fixture.binding.sessionId}`);
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
  await page.locator("#prompt").fill("compact context");
  await page.locator("#primaryButton").click();
  const compaction = page.locator(".message.system.compaction").last();
  await expect(compaction).toContainText(`Context compacted from ${fixture.tokensBefore().toLocaleString("en-US")} tokens.`);
  await expect(compaction).toContainText("Mock compacted context summary.");
  await fixture.drainAndVerify();
});

test.describe("native summarized branch retries", () => {
  test.use({ sdkRuntimePreset: "branchSummaryRetry" });
  test("shows actual summarization retries without invented metadata", async ({ page, sdkApp }) => {
    // base-43c9045c0832: approved real branch navigation replaces mock-only summary-retry fill/click.
    const fixture = await ScriptedProviderPage.prepareCompaction(sdkApp, page, "branchSummaryRetry");
    await page.goto(`${sdkApp.listenerReceipt.origin}/?sessionId=${fixture.binding.sessionId}`);
    await fixture.startSummary();
    const card = page.locator(".toolCard.runtimeErrorCard").last();
    await expect(card).toContainText("retrying summary");
    await expect(card).toContainText("attempt 2/3");
    await expect(card).toContainText("retrying branch summary");
    await fixture.drainAndVerify();
  });
});
