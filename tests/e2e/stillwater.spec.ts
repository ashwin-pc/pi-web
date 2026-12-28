import { expect, test } from "@playwright/test";
import { openLauncherAction } from "./helpers/actionLauncher.js";

test.describe("New session", () => {
  test.beforeEach(async ({ page }) => {
    // Each scenario starts with a populated conversation, not another test's last draft.
    expect((await page.request.post("/api/mock/reset")).ok()).toBe(true);
  });

  test("opens the existing composer for the first message only, without summoning a touch keyboard", async ({
    page,
  }, info) => {
    const touch = !!info.project.use.hasTouch;
    const artwork: string[] = [];
    page.on("request", (request) => {
      if (/\/assets\/(?:plate|paint|engine)-/.test(request.url())) artwork.push(request.url());
    });
    await page.goto("/");
    await expect(page.locator("#messages .message").first()).toBeVisible();
    expect(artwork).toEqual([]);
    const prompt = page.locator("#prompt");
    const form = page.locator("#promptForm");
    const original = await prompt.evaluateHandle((node) => ({ input: node, form: node.closest("form") }));
    await openLauncherAction(page, "New session");
    const chooser = page.locator("#emptyCwdChooser");
    await expect(chooser).toBeVisible();
    await expect(form).not.toHaveClass(/compactInactive/);
    if (touch) await expect(prompt).not.toBeFocused();
    else await expect(prompt).toBeFocused();
    await expect.poll(() => prompt.evaluate((node) => node.clientHeight)).toBeGreaterThan(100);
    const cwd = await page.locator("#statusPath").textContent();
    const folder = chooser.getByRole("button", { name: "Change working directory" });
    await expect(folder).toHaveAccessibleDescription(cwd!);
    await expect(folder.locator(".emptyCwdPath")).toHaveText(cwd!.split(/[\\/]/).at(-1)!);
    await expect(chooser.getByRole("button", { name: "Background" })).toBeVisible();
    await expect(page.locator("#sessionScene .swLand")).toBeAttached();
    const offset = await page.evaluate(() => {
      const center = (selector: string) => {
        const box = document.querySelector(selector)!.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      };
      const a = center("#identityNewSessionMedia"),
        b = center("#swFrame");
      return Math.hypot(a.x - b.x, a.y - b.y);
    });
    expect(offset).toBeLessThan(1);
    if (touch) await prompt.tap();
    await page.keyboard.type("A first message");
    await expect(prompt).toHaveValue("A first message");
    await page.locator("#primaryButton").click();
    await expect(page.locator("#messages .message.user")).toContainText("A first message");
    await expect(chooser).toBeHidden();
    await expect(page.locator("#stillwaterLake")).toBeHidden();
    await expect(page.locator("#sessionScene .swLight")).not.toBeVisible();
    await expect(page.locator("#stopButton")).toBeHidden();
    if (touch) {
      await expect(form).toHaveClass(/compactInactive/);
      await expect(prompt).not.toBeFocused();
      await prompt.tap();
    } else await expect(prompt).toBeFocused();
    await page.keyboard.type("A follow-up");
    await expect(prompt).toHaveValue("A follow-up");
    await expect.poll(() => prompt.evaluate((node) => node.clientHeight)).toBeLessThan(84);
    expect(
      await original.evaluate(
        ({ input, form }) =>
          input === document.querySelector("#prompt") && form === document.querySelector("#promptForm"),
      ),
    ).toBe(true);
  });

  test("draws the lake only when WebGL is available and motion is allowed", async ({ page }) => {
    await page.goto("/");
    const supported = await page.evaluate(() => Boolean(document.createElement("canvas").getContext("webgl2")));
    await openLauncherAction(page, "New session");
    const still = page.locator("#sessionScene .swLand");
    const live = page.locator("#stillwaterLake");
    await expect(still).toBeAttached();
    if (supported) {
      await expect(live).toBeVisible();
      await expect(still).toBeHidden();
      expect(await live.evaluate((canvas: HTMLCanvasElement) => canvas.getContext("webgl2")!.getError())).toBe(0);
    } else {
      await expect(still).toBeVisible();
      await expect(live).toBeHidden();
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(still).toBeVisible();
    await expect(live).toBeHidden();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    if (supported) await expect(live).toBeVisible();
    else await expect(still).toBeVisible();
  });

  test("keeps the controls usable when the keyboard shortens the screen", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await openLauncherAction(page, "New session");
    await expect(page.locator("#sessionScene .swLand")).toBeVisible();
    await expect(page.locator("#stillwaterLake")).toBeHidden();
    await page.locator("#sessionBackground").click();
    await expect(page.getByRole("switch", { name: "Motion" })).toBeDisabled();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.locator("#prompt").fill("keep my draft");
    for (const [width, height] of [
      [344, 590],
      [390, 412],
    ]) {
      await page.setViewportSize({ width, height });
      const controls = page.locator(".emptyWorkspaceControls");
      await expect(controls).toBeInViewport({ ratio: 1 });
      for (const label of ["Background", "Change working directory"]) {
        const button = controls.getByRole("button", { name: label });
        await button.click({ trial: true });
        const box = (await button.boundingBox())!;
        expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      }
      await expect(page.locator("#prompt")).toHaveValue("keep my draft");
    }
  });
});
