import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// Original interleaving.spec.ts:1–18, unchanged sampling semantics. This reports
// natural SDK continuation order; the old predicate did not assert that order.
function getMessageOrder(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const messages = document.querySelectorAll("#messages > *");
    return Array.from(messages).map((el) => {
      const isToolCard = el.classList.contains("toolCard");
      if (isToolCard) {
        const toolName = el.querySelector(".toolCardName")?.textContent?.trim();
        const toolBadge = el.querySelector(".toolCardBadge")?.textContent?.trim();
        return `[toolCard: ${toolName} (${toolBadge})]`;
      }
      const role = el.classList.contains("assistant") ? "assistant" : el.classList.contains("user") ? "user" : "system";
      const body = el.querySelector(".body")?.textContent?.trim().slice(0, 80);
      return `[${role}: "${body}"]`;
    });
  });
}

test("base-98fc1bea8c8a assistant-collapse:43-58 long streaming assistant prose stays open live and after settlement", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openNextFour(app, page, "collapsePaced");
  await page.locator("#prompt").fill("streaming markdown benchmark paced");
  await page.locator("#primaryButton").click();

  const latest = page.locator("#messages > .message.assistant").last();
  await expect(latest).toHaveClass(/collapsible/, { timeout: 15_000 });
  await expect(latest).not.toHaveClass(/collapsed/);
  await expect(latest.locator(".messageToggle")).toHaveText("Show less");
  await expect(page.locator("#stopButton")).toBeHidden({ timeout: 20_000 });
  await expect(latest).not.toHaveClass(/collapsed/);

  await latest.locator(".messageToggle").click();
  await expect(latest).toHaveClass(/collapsed/);
  await fixture.drainAndVerify();
});

test("base-898efd5478f5 interleaving:24-68 poll DOM during and after a run to observe message order", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openNextFour(app, page, "interleavingRead");
  // Wait for page to be ready
  await expect(page.locator("#prompt")).toBeVisible();

  // Send a prompt
  await page.locator("#prompt").fill("interleaving test with tool");
  await expect(page.locator("#primaryButton")).toBeEnabled();
  await page.locator("#primaryButton").click();

  const allSnapshots: { timeMs: number; order: string[] }[] = [];
  const start = Date.now();

  // Poll every 30ms until streaming stops and then a bit more
  let stoppedStreamingAt: number | null = null;
  for (let i = 0; i < 300; i++) {
    const order = await getMessageOrder(page);
    allSnapshots.push({ timeMs: Date.now() - start, order });

    const isStreaming = await page.locator("#primaryButton").evaluate(
      el => el.classList.contains("dangerAction")
    );
    if (!isStreaming && stoppedStreamingAt === null && i > 0) {
      stoppedStreamingAt = Date.now() - start;
    }
    // Once streaming has stopped, keep polling for 600ms more to catch refreshMessages settling
    if (stoppedStreamingAt !== null && (Date.now() - start) > stoppedStreamingAt + 1000) break;
    await page.waitForTimeout(30);
  }

  // Print only snapshots where the DOM changed
  console.log("\n=== DOM snapshots (only on change) ===");
  let last = "";
  for (const snap of allSnapshots) {
    const s = JSON.stringify(snap.order);
    if (s !== last) {
      console.log(`+${snap.timeMs}ms:`, snap.order);
      last = s;
    }
  }
  console.log(`\nStreaming stopped at: +${stoppedStreamingAt}ms`);
  console.log("Final DOM order:", allSnapshots[allSnapshots.length - 1]?.order);

  expect(allSnapshots.length).toBeGreaterThan(0);
  // Only additional SDK proof follows the original weak observer predicate.
  await fixture.drainAndVerify();
});

test("base-0a275d8c9a91 pi-web:1161-1178 sends leading-whitespace slash input as a normal prompt", async ({ sdkApp: app, page }) => {
  let promptBody: any;
  await page.route("**/api/prompt", async (route) => {
    promptBody = route.request().postDataJSON();
    await route.continue();
  });

  const fixture = await ScriptedProviderPage.openNextFour(app, page, "whitespaceReload");
  await page.locator("#prompt").fill(" /reload");
  await expect(page.locator("#slashCommands")).toBeHidden();
  await page.locator("#primaryButton").click();

  await expect.poll(() => promptBody?.message).toBe("/reload");
  await expect(page.locator(".message.user", { hasText: "/reload" })).toBeVisible();
  await expect(page.locator(".message.system", { hasText: "› /reload" })).toHaveCount(0);
  await expect(page.locator(".message.system", { hasText: "Reloaded pi resources" })).toHaveCount(0);
  await fixture.drainAndVerify();
});

test("base-d57ddd446118 pi-web:1179-1202 sends leading-whitespace shell escape input as a normal prompt", async ({ sdkApp: app, page }) => {
  let promptBody: any;
  await page.route("**/api/prompt", async (route) => {
    promptBody = route.request().postDataJSON();
    await route.continue();
  });

  const fixture = await ScriptedProviderPage.openNextFour(app, page, "whitespaceShell");
  await page.locator("#prompt").fill(" !echo hi");
  await page.locator("#primaryButton").click();

  await expect.poll(() => promptBody?.message).toBe("!echo hi");
  await expect(page.locator(".message.user", { hasText: "!echo hi" })).toBeVisible();
  await expect(page.locator(".message.system", { hasText: "› !echo hi" })).toHaveCount(0);
  await fixture.drainAndVerify();
});
