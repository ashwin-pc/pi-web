import type { Page } from "@playwright/test";
import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

test.use({ sdkRuntimePreset: "githubReference" });

async function openSessionDetails(page: Page) {
  await page.locator(".actionLauncherToggle").click();
  await page.getByRole("menuitem", { name: "Session details" }).click();
}

test("base-5356501b14ca git:24-89 GitHub issue numbers attach a structured reference to the prompt", async ({ sdkApp: app, page }) => {
  // Mock reset/state are replaced by the selected real SDK startup registration.
  await page.route("**/api/web-contributions/invoke", async (route) => {
    const request = route.request().postDataJSON();
    if (request.event?.action === "attach-context") {
      await route.fulfill({ json: {
        ok: true,
        title: "GitHub",
        composerContext: {
          type: "reference",
          id: "github:ashwin-pc/pi-web:issue:123",
          label: "GitHub issue #123",
          title: "Fix the mobile composer",
          reference: {
            provider: "github",
            repository: "ashwin-pc/pi-web",
            resource: "issue",
            number: 123,
            url: "https://github.com/ashwin-pc/pi-web/issues/123",
          },
        },
      } });
      return;
    }
    await route.fulfill({ json: {
      ok: true,
      title: "GitHub",
      html: `<button type="button" class="testIssueNumber" data-web-git-tab-action="attach-context" data-web-git-tab-payload='{"kind":"issue","number":123,"tab":"issues"}'>#123</button>`,
    } });
  });

  // Original root navigation boundary, now the independently owned actual SDK root.
  const fixture = await ScriptedProviderPage.openGithubReference(app, page);
  await openSessionDetails(page);
  await page.locator("#sessionInfoGit").click();
  await expect(page.locator(".gitExtensionTab", { hasText: "GitHub" })).toBeVisible();
  await page.locator(".gitExtensionTab", { hasText: "GitHub" }).click();
  await page.locator(".testIssueNumber").click();

  const contextChip = page.locator(".contextAttachmentChip");
  await expect(contextChip).toContainText("GitHub issue #123");
  await expect(contextChip).toContainText("Fix the mobile composer");

  await page.locator("#prompt").fill("Please implement this.");
  const promptRequest = page.waitForRequest((request) => request.url().endsWith("/api/prompt") && request.method() === "POST");
  await page.locator("#primaryButton").click();
  const body = (await promptRequest).postDataJSON();
  expect(body.message).toBe("Please implement this.");
  expect(body.attachments).toEqual([{
    type: "reference",
    id: "github:ashwin-pc/pi-web:issue:123",
    label: "GitHub issue #123",
    title: "Fix the mobile composer",
    reference: {
      provider: "github",
      repository: "ashwin-pc/pi-web",
      resource: "issue",
      number: 123,
      url: "https://github.com/ashwin-pc/pi-web/issues/123",
    },
  }]);
  await expect(contextChip).toHaveCount(0);
  await page.unrouteAll({ behavior: "wait" });
  await fixture.drainAndVerify();
});
