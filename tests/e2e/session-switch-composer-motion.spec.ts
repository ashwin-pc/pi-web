import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

test("mobile tapping the compact prompt starts the composer transform animation", async ({ page, isMobile }) => {
  test.skip(!isMobile, "The expansion animation is touch-only");
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, {
    lanes: [{ sessionId: "mock-current", lane: "pinned", since: "2026-01-01T00:00:00.000Z" }],
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  await page.locator(".sessionBarTab").filter({ hasText: "Current mock session" }).click();
  const form = page.locator("#promptForm");
  await expect(form).toHaveClass(/compactInactive/);
  await expect(page.locator("#prompt")).not.toBeFocused();
  // Record calls before tapping: the animation can finish before an assertion
  // observes getAnimations(), especially on a busy mobile test runner.
  await page.evaluate(() => {
    const originalAnimate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const animation = originalAnimate.call(this, keyframes, options);
      if (this.id === "promptForm") {
        const frames = (animation.effect as KeyframeEffect).getKeyframes();
        if (frames.some((frame) => typeof frame.transform === "string" && frame.transform.startsWith("scale("))) {
          this.setAttribute("data-transform-animation-started", "true");
        }
      }
      return animation;
    };
  });
  await page.locator("#prompt").tap();
  await expect(page.locator("#prompt")).toBeFocused();
  await expect(form).not.toHaveClass(/compactInactive/);
  await expect(form).toHaveAttribute("data-transform-animation-started", "true");
});

test("pinned draft restoration and input focus avoid layout animations", async ({ page, isMobile }) => {
  if (isMobile) {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "virtualKeyboard", { value: { overlaysContent: false } });
    });
  }
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, {
    lanes: ["mock-current", "mock-older"].map((sessionId) => ({
      sessionId, lane: "pinned", since: "2026-01-01T00:00:00.000Z",
    })),
  });
  await page.goto("/");
  await expect(page.locator("#connectionStatus")).toBeHidden();
  if (isMobile) await expect(page.locator("html")).toHaveClass(/chatKeyboardCapable/);
  const current = page.locator(".sessionBarTab").filter({ hasText: "Current mock session" });
  const older = page.locator(".sessionBarTab").filter({ hasText: "Older mock session" });
  await expect(current).toBeVisible();
  await expect(older).toBeVisible();
  await current.click();
  await page.locator("#prompt").fill("Draft preserved across pinned sessions");
  await older.click();
  await expect(page.locator("#prompt")).toHaveValue("");
  await page.evaluate(async () => {
    const composer = document.querySelector<HTMLElement>(".composer")!;
    await Promise.all(composer.getAnimations().map((animation) => animation.finished));
    composer.dataset.restoreTransitions = "0";
    composer.dataset.restoreMotion = "";
    composer.addEventListener("transitionrun", (event) => {
      if (event.target !== composer) return;
      // Browsers report individual corners, not the border-radius shorthand.
      if (event.propertyName === "translate" || /^border-.*radius$/.test(event.propertyName)) {
        composer.dataset.restoreMotion += event.propertyName;
      }
      if (["height", "margin-right"].includes(event.propertyName)) {
        composer.dataset.restoreTransitions = String(Number(composer.dataset.restoreTransitions) + 1);
      }
    });
  });
  for (let index = 0; index < 6; index++) {
    await (index % 2 === 0 ? current : older).click();
    await expect(page.locator("#prompt")).toHaveValue(index % 2 === 0 ? "Draft preserved across pinned sessions" : "");
    // Cross a rendering boundary so transitionrun dispatches if restoration
    // accidentally starts a transition; do not depend on a fixed wall-clock delay.
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
    await expect(page.locator(".composer")).not.toHaveClass(/restoringSessionDraft/);
  }
  await expect(page.locator(".composer")).toHaveAttribute("data-restore-transitions", "0");
  await expect(page.locator(".composer")).toHaveAttribute("data-restore-motion", "");
  await expect(page.locator("#messages")).toHaveCSS("clip-path", "none");
  await page.locator("#prompt").focus();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.locator(".composer")).toHaveAttribute("data-restore-transitions", "0");
  const transitions = await page.locator(".composer").evaluate(element => getComputedStyle(element).transitionProperty);
  expect(transitions).not.toMatch(/\b(height|margin-right|box-shadow)\b/);
});
