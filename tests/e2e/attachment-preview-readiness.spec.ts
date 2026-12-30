import { leaveViewer } from "./helpers/filesPanel.js";
import { expect, test } from "@playwright/test";

const VALID_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

// Normal-app product regressions, not SDK execution/migration evidence. Only the
// existing native preview GET is held; upload and application state stay real.
for (const activation of ["click", "Enter", "Space"] as const) {
  test(`uploaded attachment ${activation} activation survives pending blob readiness`, async ({ page }, testInfo) => {
    await page.request.post("/api/mock/reset");
    await page.request.patch("/api/settings", { data: {
      appearance: { density: "comfortable", accentColor: "#e2b15f", loadingAnimation: "fireworks" },
      composer: { queueMode: "steer", expanded: false },
      defaults: { model: null, thinkingLevel: null },
    } });
    await page.goto("/");
    await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
    await expect(page.locator("#connectionStatus")).toBeHidden();

    let release!: () => void;
    const released = new Promise<void>(resolve => { release = resolve; });
    let arrived!: (url: string) => void;
    const requested = new Promise<string>(resolve => { arrived = resolve; });
    let heldRequests = 0;
    await page.route("**/api/attachments/**", async route => {
      if (route.request().method() !== "GET") return route.continue();
      heldRequests += 1;
      arrived(route.request().url());
      await released;
      await route.continue(); // SAME request; no fulfill, refetch or uploaded-URL fallback.
    });

    try {
      const uploaded = page.waitForResponse(response =>
        new URL(response.url()).pathname === "/api/attachments"
        && response.request().method() === "POST" && response.status() === 201);
      await page.locator("#imageInput").setInputFiles({ name: "readiness.png", mimeType: "image/png", buffer: VALID_PNG });
      const upload = await (await uploaded).json();
      const previewRequest = await requested;
      expect(previewRequest).toBe(new URL(upload.attachment.contentUrl, page.url()).href);
      await page.locator("#prompt").focus();
      const chip = page.locator('.attachmentChip img[alt="readiness.png"]');
      await expect(chip).toBeVisible();
      expect(await chip.getAttribute("src")).toBeNull();
      await expect(page.locator("#filesPanel")).toBeHidden();
      const opener = await chip.elementHandle();

      // The user acts BEFORE readiness. Exactly one activation is performed.
      if (activation === "click") await chip.click();
      else {
        await chip.focus();
        await chip.press(activation === "Space" ? " " : "Enter");
      }
      release();

      // On the old code this is the intended BEFORE failure: readiness fills
      // the chip but never replays the user's activation into the panel.
      await expect(page.locator("#filesPanel")).toBeVisible();
      await expect(page.locator("#artifactBrowserPreviewTitle")).toHaveText("readiness.png");
      const panelImage = page.locator("#artifactBrowserPreviewBody > img");
      await expect(panelImage).toBeVisible();
      const source = await chip.evaluate(image => (image as HTMLImageElement).currentSrc || (image as HTMLImageElement).src);
      expect(source).toMatch(/^blob:/);
      expect(await panelImage.evaluate(image => (image as HTMLImageElement).currentSrc || (image as HTMLImageElement).src)).toBe(source);
      await expect.poll(() => panelImage.evaluate(image => ({ width: (image as HTMLImageElement).naturalWidth, height: (image as HTMLImageElement).naturalHeight }))).toEqual({ width: 1, height: 1 });
      expect(await opener!.evaluate(element => element.isConnected && element === document.querySelector('.attachmentChip img[alt="readiness.png"]'))).toBe(true);
      expect(heldRequests).toBe(1);

      const screenshot = testInfo.outputPath(`attachment-preview-ready-${activation.toLowerCase()}.png`);
      await page.screenshot({ path: screenshot });
      await testInfo.attach(`Ready blob preview (${activation})`, { path: screenshot, contentType: "image/png" });
      await leaveViewer(page);
      await expect(page.locator("#filesPanel")).toBeHidden();
      await expect(chip).toBeFocused();
    } finally {
      release();
    }
  });
}
