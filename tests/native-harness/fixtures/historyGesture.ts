import { expect, type Locator, type Page } from '@playwright/test';

/** Native touchstart/end on phone and Fold, not hidden mouse hover actions. */
export async function longPress(page: Page, message: Locator, label: string) {
  const measurement: { box?: Awaited<ReturnType<Locator['boundingBox']>> } = {};
  await expect(async () => {
    await expect(message).toBeVisible();
    await message.scrollIntoViewIfNeeded();
    measurement.box = await message.boundingBox();
    expect(measurement.box).not.toBeNull();
  }).toPass({ timeout: 5000 });
  const { box } = measurement;
  if (!box) throw Error('Acceptance message must be visible');
  const x = box.x + box.width / 2;
  const y = (Math.max(0, box.y) + Math.min(page.viewportSize()!.height, box.y + box.height)) / 2;
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.waitForTimeout(650); // sustained touch, not a readiness delay
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await cdp.detach(); }
  const menu = page.locator('.messageActionMenu');
  await expect(menu, `touch menu must expose ${label}`).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: label, exact: true }), `${label} is required, not a skip for unsupported harnesses`).toBeVisible();
  await menu.getByRole('menuitem', { name: label, exact: true }).tap();
}
