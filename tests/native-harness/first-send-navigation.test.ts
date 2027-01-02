import { afterEach, expect, it } from 'vitest';
import { chromium, expect as browserExpect } from '@playwright/test';
import { join } from 'node:path';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { expectAgentSelectionReady, submitWithHeldPrompt } from './fixtures/composerReady.js';
import { openLauncherAction } from '../e2e/helpers/actionLauncher.js';
import { acceptedTurn, findPeer, readObserved, controlPeer } from './fixtures/codex-peer-control.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it('navigating away during first send never turns the pending indicator into an unsent draft', async () => {
  const app = await startAntigravityHostApp();
  cleanups.push(app.stop);
  const initial = (await app.request('/api/state')).body.sessionId;
  const browser = await chromium.launch({ headless: true });
  cleanups.push(() => browser.close());
  const page = await browser.newPage({
    extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block',
  });
  const tab = (sessionId: string) => page.locator(`.sessionBarTab[data-session-id="${sessionId}"]`);
  const activeId = () => new URL(page.url()).searchParams.get('sessionId');
  const prompt = page.locator('#prompt');
  page.setDefaultTimeout(5000);
  await page.goto(`${app.origin}/?sessionId=${initial}`);
  await tab(initial).getByRole('button', { name: /^Keep in / }).click();
  await openLauncherAction(page, 'New session');
  await page.locator('#sessionAgents').waitFor({ state: 'visible' });
  const piDraft = activeId();
  await page.locator('[data-agent="codex"]').click();
  await expect.poll(activeId).not.toBe(piDraft);
  await expectAgentSelectionReady(page);
  const id = activeId()!;
  await tab(id).getByRole('button', { name: /^Keep in / }).click();
  const text = 'Synthetic first send must not become an unsent draft';
  const storedDraft = () => page.evaluate(sessionId => {
    const record = JSON.parse(localStorage.getItem('pi-web-session-drafts-v1') || '{}');
    return record.sessions?.[sessionId];
  }, id);
  await submitWithHeldPrompt(page, text, async () => {
    await tab(initial).locator('.sessionBarTabOpen').click();
    await expect.poll(activeId).toBe(initial);
    await browserExpect(prompt).toHaveValue('');
    await browserExpect(tab(id).locator('.sessionBarDraftIcon')).toBeVisible();
    // Checking the pending indicator must not materialize editable draft text.
    expect(await storedDraft()).toMatchObject({ text: '', pendingSubmission: { text, restored: false } });
  });
  const peer = await findPeer(join(app.root, 'codex-peer'), row =>
    row.direction === 'client' && row.message.method === 'turn/start');
  await acceptedTurn(peer);
  await controlPeer(peer, { action: 'complete' });
  await browserExpect(tab(id).locator('.sessionBarDraftIcon')).toHaveCount(0);
  await tab(id).locator('.sessionBarTabOpen').click();
  await expect.poll(activeId).toBe(id);
  await browserExpect(page.locator('#messages')).toContainText(text);
  await browserExpect(prompt).toHaveValue('');
  expect(await storedDraft()).toBeUndefined();
  const messages = (await app.request(`/api/messages?sessionId=${id}`)).body.messages;
  expect(messages.filter((message: { role: string; text: string }) => message.role === 'user' && message.text === text)).toHaveLength(1);
  await page.reload();
  await browserExpect(page.locator('#messages')).toContainText(text);
  await browserExpect(prompt).toHaveValue('');
  expect((await readObserved(peer)).filter(row => row.direction === 'client' && row.message.method === 'turn/start')).toHaveLength(1);
}, 30_000);
