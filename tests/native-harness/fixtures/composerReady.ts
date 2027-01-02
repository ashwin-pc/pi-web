import { expect, type Page } from '@playwright/test';

/** Hold only this draft's next catalog read, before it can publish profiles. */
export async function holdDraftCatalog(page: Page, sessionId: string) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(url => url.pathname === '/api/models' && url.searchParams.get('sessionId') === sessionId,
    async route => { await gate; await route.continue(); }, { times: 1 });
  return release;
}

/** Inspect optimistic UI before dispatch, then wait for the actual admission response. */
export async function submitWithHeldPrompt(
  page: Page, text: string, whileHeld: () => Promise<void>, expectedStatus: 200 | 202 = 200,
) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/prompt', async route => {
    await gate;
    await route.continue();
  }, { times: 1 });
  await page.locator('#prompt').fill(text);
  const [request] = await Promise.all([
    page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === '/api/prompt'),
    page.locator('#primaryButton').click(),
  ]);
  try {
    await whileHeld();
  } finally {
    release();
  }
  expect((await request.response())?.status()).toBe(expectedStatus);
}

/** Agent selection updates the URL and placeholder before it finishes loading
 * models and messages. Chromium can silently drop a fill on the inert form. */
export async function expectAgentSelectionReady(page: Page) {
  await expect(page.locator('#promptForm')).toHaveJSProperty('inert', false);
}

/** A hidden connection banner can precede hydration. Only a ready composer
 * shows the Send action with the platform's submit shortcut. */
export async function expectComposerReady(page: Page) {
  const button = page.locator('#primaryButton');
  await expect(button).toHaveAttribute('aria-label', 'Send');
  await expect(button).toHaveAttribute('title', /^Send \((Ctrl\+Enter|⌘Enter)\)$/);
}
