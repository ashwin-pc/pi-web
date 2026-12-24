import { it } from 'vitest';
import { chromium, expect, type Page, type Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ScriptedHost } from '../../tests/fixtures/scriptedHost.js';
import { text } from '../../tests/fixtures/scriptedModel.js';
import { startAntigravityHostApp } from '../../tests/native-harness/fixtures/antigravityHostApp.js';
import { acceptedTurn, controlPeer, peerForThread } from '../../tests/native-harness/fixtures/codex-peer-control.js';
import { commandAntigravityPeer, readAntigravityPeerJournal, waitAntigravityPeerJournal, waitAntigravityPeerReady } from '../../tests/native-harness/fixtures/antigravityPeerControl.js';
import { openLauncherAction } from '../../tests/e2e/helpers/actionLauncher.js';

type Harness = 'pi' | 'codex' | 'antigravity';
// User-visible acceptance contract, not capability/refusal assertions. No real providers.
async function fixture(harness: Harness) {
  if (harness === 'pi') {
    const app = await ScriptedHost.start();
    const id = await app.create({ turns: Array.from({ length: 8 }, () => [text('History acceptance reply')]) });
    return { url: () => `${app.origin}/?sessionId=${id}`, headers: app.browserHeaders,
      verifyEditContext: () => {
        const input = app.requests(id).at(-1)!.messages.filter(row => row.role !== 'system');
        expect(input).toMatchObject([
          { role: 'user', content: [{ type: 'text', text: 'History seed question' }] },
          { role: 'assistant' },
          { role: 'user', content: [{ type: 'text', text: 'Corrected question' }] },
        ]);
      },
      finish: async () => { await app.idle(id); }, restart: () => app.restart(), close: () => app.close() };
  }
  let app = await startAntigravityHostApp({ PI_WEB_CODEX_PEER_COMPLETE_HISTORY_TOOL: '1' }, undefined, { replay: true });
  const retired: number[] = [];
  const initial = (await app.request('/api/state')).body.sessionId;
  const created = await app.request('/api/sessions/new', { sessionId: initial, cwd: app.cwd, harnessId: harness });
  expect(created.status).toBe(200);
  const id = created.body.sessionId;
  let completed = 0;
  let previousTurn: string | undefined;
  return { url: () => `${app.origin}/?sessionId=${id}`,
    headers: { 'x-ag-fixture-user': 'synthetic-owner', 'x-pi-web-test-client-intent': 'playwright-test' },
    finish: async () => {
      if (harness === 'codex') {
        const bindings = JSON.parse(await readFile(join(app.root, 'bindings.json'), 'utf8'));
        const native = bindings.bindings.find((row: { id: string }) => row.id === id).nativeSession.sessionId;
        const peer = await peerForThread(join(app.root, 'codex-peer'), native);
        const turn = await acceptedTurn(peer, previousTurn);
        previousTurn = turn.turnId;
        await controlPeer(peer, { action: 'complete', status: 'completed' });
      } else {
        const peer = await waitAntigravityPeerReady(app.peers, { excludePids: retired });
        if (retired.length) {
          const journal = await readAntigravityPeerJournal(peer.directory);
          expect(journal.filter(r => r.event === 'session_load')).toHaveLength(1);
          expect(journal.some(r => r.event === 'session_new')).toBe(false);
        }
        await waitAntigravityPeerJournal(peer.directory, row => row.event === 'prompt_received');
        await expect.poll(async () => (await readAntigravityPeerJournal(peer.directory)).filter(row => row.event === 'prompt_received').length).toBe(completed + 1);
        await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'History acceptance reply' } } });
        await commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'end_turn' });
      }
      completed++;
      await expect.poll(async () => (await app.request(`/api/state?sessionId=${id}`)).body.isStreaming).toBe(false);
    },
    restart: async () => {
      if (harness === 'antigravity') {
        retired.push((await waitAntigravityPeerReady(app.peers)).pid);
        completed = 0; // The new peer owns its own request log.
      }
      app = await app.restart();
    }, close: () => app.stop() };
}

/** Native touchstart/end, including fold/tablet widths; never mouse-hover hidden actions.
 * Uses the supplemental touch driver's visible-viewport centre and 650ms hold.
 */
async function longPress(page: Page, message: Locator, label: string) {
  let box: Awaited<ReturnType<Locator['boundingBox']>> = null;
  await expect(async () => {
    await expect(message).toBeVisible();
    await message.scrollIntoViewIfNeeded();
    box = await message.boundingBox();
    expect(box).not.toBeNull();
  }).toPass({ timeout: 5000 });
  if (!box) throw Error('Acceptance message must be visible');
  const x = box.x + box.width / 2;
  const y = (Math.max(0, box.y) + Math.min(page.viewportSize()!.height, box.y + box.height)) / 2;
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.waitForTimeout(650);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await cdp.detach(); }
  const menu = page.locator('.messageActionMenu');
  await expect(menu, `touch menu must expose ${label}`).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: label, exact: true }), `${label} is required, not a skip for unsupported harnesses`).toBeVisible();
  await menu.getByRole('menuitem', { name: label, exact: true }).tap();
}

for (const harness of ['pi', 'codex', 'antigravity'] as const) {
  // Editing is a shared transcript operation. Retaining and navigating alternative
  // branches is a separate Pi feature, not a prerequisite for native editing.
  const outcomes = harness === 'pi' ? ['tree-edit', 'tree-continue', 'cold-refusal'] : ['tree-edit', 'cold-refusal'];
  for (const outcome of outcomes) {
    it(`${harness}: ${outcome}`, async () => {
      const driver = await fixture(harness);
      const browser = await chromium.launch({ headless: true });
      try {
        const context = await browser.newContext({ extraHTTPHeaders: driver.headers, serviceWorkers: 'block', hasTouch: true,
          viewport: { width: Number(process.env.HISTORY_PROBE_WIDTH ?? 390), height: Number(process.env.HISTORY_PROBE_HEIGHT ?? 844) } });
        const page = await context.newPage();
        await page.goto(driver.url());
        const send = async (prompt: string) => {
          await page.locator('#prompt').fill(prompt);
          await page.locator('#primaryButton').tap();
          await expect(page.locator('.message.user', { hasText: prompt })).toBeVisible();
          await driver.finish();
          await expect(page.locator('.message.assistant').last()).toContainText(harness === 'codex' ? 'persisted controlled assistant' : 'History acceptance reply');
          await expect(page.locator('#stopButton')).toBeHidden();
          // The terminal event schedules a normal transcript refresh; let that UI
          // ownership handoff settle before beginning a sustained touch gesture.
          await page.waitForTimeout(300);
        };
        await send('History seed question');
        if (outcome === 'cold-refusal') {
          // Historical matrix label retained; success means recovery, NEVER refusal.
          await driver.restart();
          await page.goto(driver.url());
          await expect(page.locator('.message.user', { hasText: 'History seed question' }), 'same-session nonempty transcript must recover after actual child retirement').toBeVisible();
          await expect(page.locator('.message.assistant')).toContainText(harness === 'codex' ? 'persisted controlled assistant' : 'History acceptance reply');
          await send('History recovered follow-up');
          await expect(page.locator('.message.assistant')).toHaveCount(2);
          await expect(page.locator('.message.user > .body')).toHaveText(['History seed question', 'History recovered follow-up']);
          await expect(page.locator('.runtimeErrorCard')).toHaveCount(0);
          return;
        }
        await send('History original continuation');
        if (outcome === 'tree-edit') {
          await send('Discarded later question');
          await longPress(page, page.locator('.message.user', { hasText: 'History original continuation' }).first(), 'Edit');
          await expect(page.locator('#prompt')).toHaveValue('History original continuation');
          await send('Corrected question');
          if ('verifyEditContext' in driver) driver.verifyEditContext?.();
          await page.reload();
          const users = page.locator('.message.user > .body');
          await expect(users).toHaveText(['History seed question', 'Corrected question']);
          await expect(page.locator('.message.assistant')).toHaveCount(2);
          await send('Follow-up after correction');
          await expect(users).toHaveText(['History seed question', 'Corrected question', 'Follow-up after correction']);
          await expect(page.locator('#messages .runtimeErrorCard')).toHaveCount(0);
          return;
        }
        await longPress(page, page.locator('.message.assistant').first(), 'Continue');
        await expect(page.locator('.message.user', { hasText: 'History original continuation' })).toHaveCount(0);
        await send('History alternative continuation');
        // Public tree UI proves both branches retained, then original remains usable.
        await openLauncherAction(page, 'Conversation tree');
        const panel = page.locator('.conversationTreePanel');
        await expect(panel).toBeVisible();
        await expect(panel.getByRole('treeitem', { name: /History original continuation/ })).toBeVisible();
        await expect(panel.getByRole('treeitem', { name: /History alternative continuation/ })).toBeVisible();
        await panel.getByRole('treeitem', { name: /History original continuation/ }).tap();
        await panel.getByRole('button', { name: 'Edit from here', exact: true }).tap();
        await expect(page.locator('#prompt')).toHaveValue('History original continuation');
        // Wide touch layouts retain the side panel; close it via its normal UI
        // before sending instead of force-tapping through an overlay.
        if (await panel.isVisible()) await panel.getByRole('button', { name: 'Close conversation tree', exact: true }).tap();
        await send('History original branch still usable');
      } finally { await browser.close(); await driver.close(); }
    }, 90_000);
  }
}
