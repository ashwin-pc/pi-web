import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";

// Compare rendered pixels of the real APNG, not naturalWidth or CSS motion.
// Canvas drawImage snapshots an APNG's static poster in Chromium. Collect
// compositor frames instead: sequential screenshots can miss this single-play
// animation entirely when capture overhead exceeds its one-second playback.
test("new-session APNG has moving frames, settles, and respects reduced motion", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Pixel-frame playback smoke on desktop Chromium");
  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", { data: { identity: { avatar: { type: "preset", id: "fox" } } } });
  let release!: () => void;
  let started!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const requested = new Promise<void>(resolve => { started = resolve; });
  await page.route("**/avatars/fox/new-session.apng", async route => {
    started();
    await held;
    await route.continue();
  });
  try {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await requested;
    const response = page.waitForResponse(value => value.url().endsWith("/api/sessions/new"));
    await page.locator("#newSessionHeaderButton").evaluate((button: HTMLButtonElement) => button.click());
    expect((await response).ok()).toBe(true);
    await expect(page.locator("#emptyCwdChooser")).toBeVisible();
    // Isolate the transparent avatar before playback, not once per capture.
    // Neither the lake nor CSS motion may supply false-positive moving pixels.
    await page.addStyleTag({ content: `
      #sessionScene { visibility: hidden; }
      *, *::before, *::after { animation: none !important; transition: none !important; }
    ` });
    const image = page.locator("#identityNewSessionAnimation");
    const bounds = await image.boundingBox();
    expect(bounds).not.toBeNull();
    const cdp = await page.context().newCDPSession(page);
    const renderedFrames: string[] = [];
    cdp.on("Page.screencastFrame", event => {
      renderedFrames.push(event.data);
      // Acknowledge immediately; decoding/cropping happens after playback so
      // processing a captured frame cannot delay collection of the next one.
      void cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId });
    });
    try {
      await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 });
      release();
      await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
      await page.waitForTimeout(1300);
      await cdp.send("Page.stopScreencast");
    } finally {
      await cdp.detach();
    }
    const frames = await page.evaluate(async ({ renderedFrames, bounds }) => {
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bounds!.width);
      canvas.height = Math.round(bounds!.height);
      const context = canvas.getContext("2d")!;
      const crops: string[] = [];
      for (const frame of renderedFrames) {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${frame}`)).blob());
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, bounds!.x, bounds!.y, bounds!.width, bounds!.height, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        crops.push(canvas.toDataURL());
      }
      return crops;
    }, { renderedFrames, bounds });
    // Exclude endpoints: initial-vs-final alone does not prove intermediate
    // animation playback. At least two different intermediate frames must render.
    expect(new Set(frames.slice(1, -1)).size).toBeGreaterThan(1);
    expect(frames[0]).not.toBe(frames.at(-1));
    const fingerprint = async () => createHash("sha256").update(await image.screenshot({ animations: "disabled" })).digest("hex");
    const settled = await fingerprint();
    await page.waitForTimeout(250);
    expect(await fingerprint()).toBe(settled);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await expect(page.locator("#identityNewSessionStill")).toHaveAttribute("src", "/avatars/fox/still.png");
    await expect(page.locator("#identityNewSessionAnimation")).toHaveCount(0);
  } finally {
    release();
    await page.request.patch("/api/settings", { data: { identity: { avatar: { type: "preset", id: "current-pi" } } } });
  }
});
