import { expect, test } from "@playwright/test";
import { sessionTabBox } from "./helpers/sessionBar.js";

test("tab coordinate preparation survives replacement while layout is settling", async ({ page }) => {
  await page.setContent(`
    <div id="tab" style="position:absolute;left:10px;top:10px;width:100px;height:40px">Initial tab</div>
  `);
  const tab = page.locator("#tab");
  await expect(tab).toBeVisible();
  const pinned = await tab.elementHandle();
  expect(pinned).not.toBeNull();
  await tab.evaluate(element => {
    // Keep layout unsettled while startup replaces its tab DOM. The old helper
    // resolves one handle then waits for stability on that soon-detached node.
    // Drive the replacement by animation frames, not a wall-clock sleep.
    let frame = 0;
    const hydrate = () => {
      if (++frame < 30) {
        // Geometry advances on every frame, including the first: a pending CSS
        // animation can legitimately sample its zero position twice at startup.
        (element as HTMLElement).style.left = `${10 + frame}px`;
        requestAnimationFrame(hydrate); return;
      }
      const replacement = element.cloneNode(true) as HTMLElement;
      replacement.style.left = "180px";
      replacement.style.width = "160px";
      replacement.textContent = "Hydrated tab";
      element.replaceWith(replacement);
    };
    requestAnimationFrame(hydrate);
  });

  // Negative control: the old pinned-handle stability wait fails on replacement.
  // Run concurrently so the positive helper still observes unsettled geometry.
  const oldNegative = expect(pinned!.scrollIntoViewIfNeeded()).rejects.toThrow(/not attached|detached/i);
  const box = await sessionTabBox(tab);
  await oldNegative;
  await expect(tab).toHaveText("Hydrated tab");
  expect(box).toEqual({ x: 180, y: 10, width: 160, height: 40 });
});

test("tab coordinates come from the current layout when a visible node is replaced", async ({ page }) => {
  await page.setContent('<div id="tab" style="position:absolute;left:10px;top:10px;width:100px;height:40px">Initial tab</div>');
  const tab = page.locator("#tab");
  await expect(tab).toBeVisible();
  await tab.evaluate(element => {
    const original = element.getBoundingClientRect.bind(element);
    element.getBoundingClientRect = () => {
      // Model startup hydration landing between resolving a visible tab and
      // measuring it. Replace once, at the next layout frame, without a sleep.
      element.getBoundingClientRect = original;
      requestAnimationFrame(() => {
        const replacement = element.cloneNode(true) as HTMLElement;
        replacement.textContent = "Hydrated tab";
        replacement.style.left = "180px";
        replacement.style.width = "160px";
        element.replaceWith(replacement);
      });
      return original();
    };
  });

  const box = await sessionTabBox(tab);
  await expect(tab).toHaveText("Hydrated tab");
  expect(box).toEqual({ x: 180, y: 10, width: 160, height: 40 });
});
