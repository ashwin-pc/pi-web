import { expect, type Page } from '@playwright/test';

/** A hidden connection banner can precede hydration. Only a ready composer
 * shows the Send action with the platform's submit shortcut. */
export async function expectComposerReady(page: Page) {
  const button = page.locator('#primaryButton');
  await expect(button).toHaveAttribute('aria-label', 'Send');
  await expect(button).toHaveAttribute('title', /^Send \((Ctrl\+Enter|⌘Enter)\)$/);
}
