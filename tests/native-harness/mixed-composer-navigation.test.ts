import { it, expect } from 'vitest';
import { chromium, expect as visible } from '@playwright/test';
import { join } from 'node:path';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { acceptedTurn, assertApprovalCancelledBeforeStop, controlPeer, findPeer, readObserved, waitObserved } from './fixtures/codex-peer-control.js';
import { physicalTarget } from './fixtures/approvalGeometry.js';

// Exercise both sides of the merged composer through the normal server and its
// existing deterministic Pi extension/native process fixtures, never route mocks.
for (const viewport of [{ name: 'phone', width: 390, height: 844 }, { name: 'fold-cover', width: 344, height: 882 }, { name: 'fold', width: 768, height: 1024 }]) {
  it(`mixed composer: Pi suggestions and pending Codex approval stay session-owned on ${viewport.name}`, async () => {
    const app = await startAntigravityHostApp();
    const browser = await chromium.launch({ headless: true });
    const evidence = process.env.PI_WEB_MIXED_EVIDENCE;
    try {
      expect((await app.request('/api/mock/reset', { recommendedAddonsExtension: true })).status).toBe(200);
      const pi = (await app.request('/api/state')).body.sessionId;
      const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true, serviceWorkers: 'block',
        extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner', 'x-pi-web-test-client-intent': 'playwright-test' } });
      const page = await context.newPage();
      const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
      const open = async (id: string) => {
        await page.goto(`${app.origin}/?sessionId=${id}`);
        await visible(page.locator('#connectionStatus')).toBeHidden();
      };
      const capture = async (name: string) => {
        if (evidence) await page.screenshot({ path: join(evidence, viewport.name, `${name}.png`), fullPage: true });
      };
      await open(pi);
      await page.locator('#prompt').fill('Help me prepare the launch brief.');
      await page.locator('#primaryButton').tap();
      const suggestion = page.locator('#composerSuggestions').getByRole('button', { name: 'Review accessibility', exact: true });
      await visible(suggestion).toBeVisible();
      await suggestion.tap();
      const piDraft = 'Review accessibility before we share the launch brief. Summarize any issues and the next steps.';
      await visible(page.locator('#prompt')).toHaveValue(piDraft);
      await capture('before-pi-suggestion');
      const created = await app.request('/api/sessions/new', { sessionId: pi, cwd: app.cwd, harnessId: 'codex' });
      expect(created.status).toBe(200); const codex = created.body.sessionId;
      await open(codex);
      await visible(page.locator('#composerSuggestions')).toBeHidden();
      await visible(page.locator('#prompt')).toHaveValue('');
      await visible(page.locator('#messages')).not.toContainText('launch brief');
      await page.locator('#prompt').fill('Controlled native review'); await page.locator('#primaryButton').tap();
      const peer = await findPeer(join(app.root, 'codex-peer'), row => row.direction === 'client' && row.message.method === 'turn/start');
      const turn = await acceptedTurn(peer);
      await controlPeer(peer, { action: 'emit', message: { id: 'mixed-review', method: 'item/commandExecution/requestApproval', params: { ...turn, itemId: 'mixed-command', command: 'printf controlled-review', cwd: app.cwd } } });
      const approval = page.locator('#harnessInteractions');
      await visible(approval.locator('[data-interaction-id]')).toHaveCount(1);
      await page.locator('#prompt').fill('Native unsent follow-up');
      await capture('before-native-approval');
      await page.getByRole('button', { name: /^Session overview — / }).tap();
      await visible(page.getByRole('region', { name: 'Session overview', exact: true })).toBeVisible();
      await visible(approval).toBeHidden();
      await visible(page.locator('#composerSuggestions')).toBeHidden();
      // Browser Back returns from the canonical overview without replacing the session.
      await page.goBack();
      await visible(approval.locator('[data-interaction-id]')).toHaveCount(1);
      await visible(page.locator('#prompt')).toHaveValue('Native unsent follow-up');
      await open(pi);
      await visible(approval).toBeHidden();
      await visible(page.locator('#stopButton')).toBeHidden();
      await visible(page.locator('#prompt')).toHaveValue(piDraft);
      await visible(page.locator('#messages')).not.toContainText('Controlled native review');
      await open(codex);
      await page.reload(); // New socket and history snapshot must retain the native interaction and draft.
      await visible(page.locator('#connectionStatus')).toBeHidden();
      await visible(approval.locator('[data-interaction-id]')).toHaveCount(1);
      await visible(page.locator('#prompt')).toHaveValue('Native unsent follow-up');
      await visible(page.locator('#composerSuggestions')).toBeHidden();
      const stop = page.locator('#stopButton');
      await visible(stop).toBeVisible();
      await capture('after-return-reconnect');
      // The draft expands the composer and moves the launcher above it. Even
      // the rightmost approval choice must retain its complete touch target.
      for (const choice of ['Allow once', 'Decline action', 'Stop turn']) {
        await physicalTarget(page, approval.getByRole('button', { name: choice, exact: true }));
      }
      const target = await physicalTarget(page, stop, 38); // Existing compact Stop contract, as in approval-layout coverage.
      expect((await readObserved(peer)).filter(row => row.direction === 'client' && row.message.id === 'mixed-review')).toHaveLength(0);
      await page.touchscreen.tap(target.x, target.y);
      await waitObserved(peer, row => row.direction === 'client' && row.message.method === 'turn/interrupt');
      await controlPeer(peer, { action: 'complete' });
      await visible(stop).toBeHidden(); await visible(approval).toBeHidden();
      await visible(page.locator('#prompt')).toHaveValue('Native unsent follow-up');
      await assertApprovalCancelledBeforeStop(peer, 'mixed-review', turn.turnId);
      await capture('after-stop');
      expect(errors).toEqual([]);
    } finally { await browser.close(); await app.stop(); }
  }, 60_000);
}
