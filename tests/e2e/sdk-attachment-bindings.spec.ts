import { test, expect } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// Exact original valid PNG bytes for browser upload/preview cases, not the API's three-byte fixture.
const VALID_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test.describe("attachment pointer preview bindings", () => {
  test.use({ locale: "en-US" });
  for (const clock of [
    { name: "short clock", hour: 1, minute: 11, label: "You · 1:11 AM" },
    { name: "wide clock", hour: 11, minute: 58, label: "You · 11:58 AM" },
  ]) {
    for (const prompt of ["Hi", "photo and report"]) {
      test(`base-fff582cdb7ce attachment-preview:14-94 attachment pointer preview with ${clock.name} and prompt ${prompt}`, async ({ sdkApp: app, page }) => {
        // Original displayed-clock override only: Date.now/stream/animation timers remain real.
        await page.addInitScript(({ hour, minute }) => {
          const format = Date.prototype.toLocaleTimeString;
          Date.prototype.toLocaleTimeString = function (
            locales?: Parameters<Date["toLocaleTimeString"]>[0],
            options?: Parameters<Date["toLocaleTimeString"]>[1],
          ) {
            return format.call(new Date(2026, 9, 2, hour, minute), locales, options);
          };
        }, clock);
        const history = await ScriptedProviderPage.openAttachments(app, page,
          prompt === "Hi" ? "attachmentPreviewHi" : "attachmentPreviewPhoto");
        await expect(page.locator("#prompt")).toBeVisible();
        await page.locator("#imageInput").setInputFiles({ name: "session-photo.png", mimeType: "image/png", buffer: VALID_PNG });
        await page.locator("#prompt").fill(prompt);
        await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
        const image = page.locator(".message.user .messageAttachmentImage");
        await expect(image).toBeVisible();
        await page.locator("#prompt").fill("show markdown artifact");
        await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
        await expect(page.locator(".artifactPreview--markdown")).toBeVisible();
        await expect(image).toHaveAttribute("src", /^blob:/);
        const message = page.locator(".message.user").filter({ has: page.locator(".messageAttachmentImage") });
        const summary = message.locator(".messageAttachmentSummary");
        await expect(message.locator(".messageTimestamp")).toHaveText(clock.label);
        await expect(message.locator(".messageAttachmentPreview .imageFrame, .messageAttachmentPreview .imageActions")).toHaveCount(0);
        await expect(image).toHaveAttribute("aria-label", "Preview session-photo.png");
        await message.hover();
        const layout = await image.evaluate(img => {
          const rect = img.getBoundingClientRect();
          const thumbnail = img.closest(".messageAttachmentPreview")!.getBoundingClientRect();
          const message = img.closest(".message")!;
          const footer = message.querySelector(".messageAttachmentBaseline")!.getBoundingClientRect();
          const actions = message.querySelector(".messageActions")!.getBoundingClientRect();
          return {
            fits: rect.width > 0 && rect.height > 0
              && rect.left >= thumbnail.left && rect.right <= thumbnail.right + 1
              && rect.top >= thumbnail.top && rect.bottom <= thumbnail.bottom + 1,
            actionsClear: (actions.width === 0 && actions.height === 0) || actions.top >= footer.bottom,
            noEmptyActionRow: actions.width > 0 || parseFloat(getComputedStyle(message).paddingBottom) === 0,
            notNested: !img.parentElement?.closest("button, [role='button']"),
            image: rect.toJSON(), thumbnail: thumbnail.toJSON(), footer: footer.toJSON(), actions: actions.toJSON(),
          };
        });
        expect(layout, JSON.stringify(layout)).toMatchObject({ fits: true, actionsClear: true, noEmptyActionRow: true, notNested: true });

        // Original real pointer click; keyboard/force cannot substitute for this regression.
        await image.click();
        const source = await page.locator("#artifactBrowserPreviewOpen").getAttribute("href");
        expect(source).toMatch(/^blob:/);
        await expect(page.locator("#artifactBrowserPreviewBody > img")).toHaveAttribute("src", source!);
        await page.getByRole("button", { name: "Next preview" }).click();
        await expect(page.locator("#artifactBrowserPreviewBody h1")).toHaveText("Artifact report");
        await page.goBack();
        await expect(page.locator("#artifactBrowserPreviewBody > img")).toHaveAttribute("src", source!);
        await page.keyboard.press("Escape");
        await expect(page.locator("#filesPanel")).toBeHidden();
        await expect(image).toBeFocused();
        await expect(summary).toHaveAttribute("aria-expanded", "false");

        // Separate count control owns details; preview clicks must not toggle it.
        await summary.click();
        await expect(summary).toHaveAttribute("aria-expanded", "true");
        await expect(message.locator(".messageAttachmentPopover")).toBeVisible();
        await summary.click();
        await expect(summary).toHaveAttribute("aria-expanded", "false");
        for (const key of ["Enter", "Space"]) {
          await image.press(key);
          await expect(page.locator("#artifactBrowserPreviewBody > img")).toHaveAttribute("src", source!);
          await expect(summary).toHaveAttribute("aria-expanded", "false");
          await page.keyboard.press("Escape");
          await expect(page.locator("#filesPanel")).toBeHidden();
          await expect(image).toBeFocused();
        }

        await history.drainAndVerify();
      });
    }
  }
});

test("base-b8c3ad6276db pi-web:1250-1268 supports dragging, dropping, and submitting generic attachments", async ({ sdkApp: app, page }) => {
  const history = await ScriptedProviderPage.openAttachments(app, page, "attachmentDrop");
  // Original synthetic DataTransfer/File + dispatchEvent fixture, not physical OS-drag proof.
  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["notes"], "dropped.txt", { type: "text/plain" }));
    return transfer;
  });

  await page.locator("#promptForm").dispatchEvent("dragenter", { dataTransfer });
  await expect(page.locator("#promptForm")).toHaveClass(/dragOver/);
  await page.locator("#promptForm").dispatchEvent("drop", { dataTransfer });

  await expect(page.locator(".attachmentChip")).toContainText("dropped.txt");
  await expect(page.locator("#primaryButton")).toBeEnabled();
  await page.locator("#prompt").fill("summarize this");
  await page.locator("#primaryButton").click();
  await expect(page.locator(".message.user .messageAttachmentPreview")).toHaveText("TXT");
  await expect(page.locator(".message.user .messageAttachmentCount")).toHaveText("1 attached");

  await history.drainAndVerify();
});

test("base-72eea1f1f191 pi-web:1269-1287 reconciles an attachment prompt without briefly duplicating its server-enriched message", async ({ sdkApp: app, page }) => {
  const history = await ScriptedProviderPage.openAttachments(app, page, "attachmentCorrelation");
  const file = {
    name: "tiny.png",
    mimeType: "image/png",
    buffer: VALID_PNG,
  };
  await page.locator("#imageInput").setInputFiles(file);
  await page.locator("#prompt").fill("slow image correlation");
  await page.locator("#primaryButton").click();

  await expect(page.locator("#stopButton")).toBeVisible();
  await expect(page.locator(".message.user", { hasText: "slow image correlation" })).toHaveCount(1);
  await expect(page.locator(".message.user .messageAttachmentImage")).toHaveCount(1);
  await expect(page.locator(".message.user .messageAttachmentCount")).toHaveText("1 attached");
  await expect(page.locator("#messages")).not.toContainText("pi-web-attachments-v1");
  await expect(page.locator("#stopButton")).toBeHidden({ timeout: 5000 });
  await expect(page.locator(".message.user", { hasText: "slow image correlation" })).toHaveCount(1);

  await history.drainAndVerify();
});

test("base-6c3f7e5e725b pi-web:1319-1347 supports attachment-only prompts and attachment removal", async ({ sdkApp: app, page }) => {
  const history = await ScriptedProviderPage.openAttachments(app, page, "attachmentOnly");
  const file = {
    name: "tiny.png",
    mimeType: "image/png",
    buffer: VALID_PNG,
  };
  await page.locator("#imageInput").setInputFiles(file);
  await page.locator("#prompt").focus();
  await expect(page.locator(".attachmentChip")).toBeVisible();
  await expect(page.locator("#primaryButton")).toBeEnabled();

  await page.locator(".removeAttachment").click();
  await expect(page.locator(".attachmentChip")).toHaveCount(0);
  await expect(page.locator("#primaryButton")).toBeDisabled();

  await page.locator("#imageInput").setInputFiles(file);
  await page.locator("#prompt").focus();
  await expect(page.locator(".attachmentChip")).toBeVisible();
  await page.locator("#primaryButton").click();
  await expect(page.locator(".message.user .messageAttachmentImage")).toBeVisible();
  await expect(page.locator(".message.user .messageAttachmentCount")).toHaveText("1 attached");
  await page.locator(".message.user .messageAttachmentImage").click();
  await expect(page.locator("#artifactBrowserPreviewBody > img")).toBeVisible();
  await page.locator("#artifactBrowserPreviewBack").click();
  await expect(page.getByText("Mock response.").first()).toBeVisible();

  await history.drainAndVerify();
});

test("base-d15c28781946 pi-web:2326-2347 navigates a session attachment blob and a file-backed preview without substituting its source", async ({ sdkApp: app, page }) => {
  const history = await ScriptedProviderPage.openAttachments(app, page, "attachmentNavigation");
  await page.locator("#imageInput").setInputFiles({ name: "session-photo.png", mimeType: "image/png", buffer: VALID_PNG });
  await page.locator("#prompt").fill("photo and report");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(page.locator(".message.user .messageAttachmentImage")).toBeVisible();
  await page.locator("#prompt").fill("show markdown artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(page.locator(".artifactPreview--markdown")).toBeVisible();
  await page.locator(".message.user .messageAttachmentImage").click();
  const source = await page.locator("#artifactBrowserPreviewOpen").getAttribute("href");
  expect(source).toMatch(/^blob:/);
  await expect(page.locator("#artifactBrowserPreviewBody > img")).toHaveAttribute("src", source!);
  await page.getByRole("button", { name: "Next preview" }).click();
  await expect(page.locator("#artifactBrowserPreviewBody h1")).toHaveText("Artifact report");
  await page.goBack();
  await expect(page.locator("#artifactBrowserPreviewBody > img")).toHaveAttribute("src", source!);
  await page.goForward();
  await expect(page.locator("#artifactBrowserPreviewBody h1")).toHaveText("Artifact report");
  await page.getByRole("button", { name: "Previous preview" }).click();
  await expect(page.locator("#artifactBrowserPreviewBody > img")).toHaveAttribute("src", source!);

  await history.drainAndVerify();
});
