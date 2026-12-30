import { expect } from 'vitest';
import type { Locator, Page } from '@playwright/test';

// Only the real Pi SDK runs this fixed command, in the disposable workspace.
// Append, don't overwrite: a second execution must be detectable.
export const reviewMarker = 'approval-executions.txt';
export const longReviewCommand = [
  `printf 'approved\\n' >> ${reviewMarker}`,
  ...Array.from({ length: 18 }, (_, i) => `# Review "src/${'long-unbroken-reviewed-path-'.repeat(9)}file-${i}.ts"`),
  "# 'src/path with spaces/审批.ts' END_EXACT_REVIEW_INPUT  ",
].join('\n');

export async function physicalTarget(page: Page, control: Locator, minimumHeight = 44) {
  const geometry = await control.evaluate(element => {
    const r = element.getBoundingClientRect(), v = window.visualViewport;
    const box = { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    const viewport = { left: v?.offsetLeft ?? 0, top: v?.offsetTop ?? 0, width: v?.width ?? innerWidth, height: v?.height ?? innerHeight };
    const hit = [.25, .5, .75].every(f => { const target = document.elementFromPoint(r.x + r.width * f, r.y + r.height / 2); return !!target && element.contains(target); });
    // Zen removes the tab strip from layout; its empty rect at (0, 0) is not an occluder.
    const tabs = document.querySelector('.sessionBar');
    const bar = tabs && getComputedStyle(tabs).display !== 'none' ? tabs.getBoundingClientRect() : undefined;
    const fab = document.querySelector('[aria-label="Open session actions"]')?.getBoundingClientRect();
    const fabOverlap = fab ? Math.max(0, Math.min(r.right, fab.right) - Math.max(r.left, fab.left)) * Math.max(0, Math.min(r.bottom, fab.bottom) - Math.max(r.top, fab.top)) : 0;
    return { box, viewport, hit, fabOverlap, tabTop: bar?.top ?? innerHeight, scroll: [scrollX, scrollY] };
  });
  expect(geometry.box.width).toBeGreaterThan(0);
  expect(geometry.box.x).toBeGreaterThanOrEqual(geometry.viewport.left);
  expect(geometry.box.y).toBeGreaterThanOrEqual(geometry.viewport.top);
  expect(geometry.box.right).toBeLessThanOrEqual(geometry.viewport.left + geometry.viewport.width);
  expect(geometry.box.bottom).toBeLessThanOrEqual(Math.min(geometry.viewport.top + geometry.viewport.height, geometry.tabTop));
  expect(geometry.box.height).toBeGreaterThanOrEqual(minimumHeight);
  expect(geometry.hit, 'physical target must be unobscured without assistive scrolling').toBe(true);
  expect(geometry.fabOverlap, 'approval/Stop must not collide with the session-actions FAB').toBe(0);
  return { x: geometry.box.x + geometry.box.width / 2, y: geometry.box.y + geometry.box.height / 2, scroll: geometry.scroll };
}
