import { expect, test } from "./helpers/scriptedProviderTest.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

// Only placeholder mock-current identities below become actual owned SDK binding IDs.
// Original unscoped markdown Self reference remains byte-for-byte unchanged.
test("base-8a372ca16764 pi-web:1859-1877 renders markdown artifact links inline", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openInlineArtifact(app, page, "markdown");
  const artifactRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(`/api/session-artifacts/${fixture.binding.sessionId}/report.md`)) artifactRequests.push(request.url());
  });
  await page.locator("#prompt").fill("show markdown artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

  const preview = page.locator(".artifactPreview--markdown").last();
  await expect(preview.locator(".artifactPreviewTitle")).toHaveText("Artifact report");
  await expect(preview.locator(".artifactPreviewContent h1")).toHaveText("Artifact report");
  await expect(preview.locator(".artifactPreviewContent strong")).toHaveText("markdown");
  await expect(preview.locator(".artifactPreviewContent pre code")).toContainText("const preview = true;");
  await expect(page.locator(".artifactPreview--markdown")).toHaveCount(1);
  await expect(page.locator(`a[href="/api/session-artifacts/${fixture.binding.sessionId}/report.md"]`)).toHaveCount(1);
  await expect(preview.locator('.artifactPreviewContent a[href="/api/artifacts/report.md"]')).toHaveText("Self reference");
  await expect.poll(() => artifactRequests.length).toBeGreaterThan(0);
  await fixture.drainAndVerify();
});

test("base-bb39f99697e4 pi-web:2163-2174 renders video artifact links inline", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openInlineArtifact(app, page, "video");
  await page.locator("#prompt").fill("show video artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

  const preview = page.locator(".artifactPreview--video").last();
  await expect(preview.locator(".artifactPreviewTitle")).toHaveText("e2e-video-artifact.webm");
  const video = preview.locator("video.artifactPreviewVideo");
  await expect(video).toBeVisible();
  await expect(video.locator("source")).toHaveAttribute("src", `/api/session-artifacts/${fixture.binding.sessionId}/e2e-video-artifact.webm`);
  await expect(video.locator("source")).toHaveAttribute("type", "video/webm");
  await fixture.drainAndVerify();
});

test("base-6ff6dc1474ea pi-web:2175-2190 renders audio artifact links inline", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openInlineArtifact(app, page, "audio");
  await page.locator("#prompt").fill("show audio artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());

  const preview = page.locator(".artifactPreview--audio").last();
  await expect(preview.locator(".artifactPreviewTitle")).toHaveText("e2e-audio-artifact.mp3");
  const audio = preview.locator("audio.artifactPreviewAudio");
  await expect(audio).toBeVisible();
  await expect(audio.locator("source")).toHaveAttribute("src", `/api/session-artifacts/${fixture.binding.sessionId}/e2e-audio-artifact.mp3`);
  await expect(audio.locator("source")).toHaveAttribute("type", "audio/mpeg");

  const downloadStarted = page.waitForEvent("download");
  await preview.getByRole("button", { name: "Download artifact" }).click();
  expect((await downloadStarted).suggestedFilename()).toBe("e2e-audio-artifact.mp3");
  await fixture.drainAndVerify(await downloadStarted);
});

test("base-5eb8856e89c9 pi-web:2191-2216 image actions appear on hover with preview, download and open buttons", async ({ sdkApp: app, page }) => {
  const fixture = await ScriptedProviderPage.openInlineArtifact(app, page, "image");
  const artifactRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(`/api/session-artifacts/${fixture.binding.sessionId}/e2e-test.png`)) artifactRequests.push(request.url());
  });
  await page.locator("#prompt").fill("show artifact");
  await page.locator("#primaryButton").click();

  const frame = page.locator(".message.assistant .imageFrame").last();
  await expect(frame).toBeVisible();
  await expect(frame.locator("img")).toHaveAttribute("src", `/api/session-artifacts/${fixture.binding.sessionId}/e2e-test.png`);
  await expect.poll(() => artifactRequests.length).toBeGreaterThan(0);

  // move mouse away so no hover state bleeds in
  await page.mouse.move(0, 0);
  const actions = frame.locator(".imageActions");
  await expect(actions).toBeHidden();

  await frame.hover();
  await expect(actions).toBeVisible();

  await expect(frame.locator('[title="Preview"]')).toBeVisible();
  await expect(frame.locator('[title="Download"]')).toBeVisible();
  await expect(frame.locator('[title="Open in new tab"]')).toBeVisible();
  await fixture.drainAndVerify();
});
