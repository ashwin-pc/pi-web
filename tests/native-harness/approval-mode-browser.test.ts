import { afterEach, expect, it } from 'vitest';
import { chromium, expect as browserExpect, type Page } from '@playwright/test';
import { dirname, join, resolve } from 'node:path';
import { mkdir, appendFile } from 'node:fs/promises';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { holdDraftCatalog } from './fixtures/composerReady.js';
import { antigravityPeerPath, commandAntigravityPeer, readAntigravityPeerJournal, waitAntigravityPeerReady, waitAntigravityPeerJournal } from './fixtures/antigravityPeerControl.js';
import { physicalTarget } from './fixtures/approvalGeometry.js';
import { findPeer, readObserved, controlPeer, waitObserved } from './fixtures/codex-peer-control.js';
import { object } from '../../harnesses/antigravity/protocol.js';

const evidenceDirectory = process.env.PI_WEB_APPROVAL_EVIDENCE_DIR || resolve(import.meta.dirname, '../../.pi/web/artifacts/compact/pill');
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const stop of cleanup.splice(0).reverse()) await stop(); });
async function fixture(modelCount = 2) {
  const overrides: NodeJS.ProcessEnv = {};
  const app = await startAntigravityHostApp(overrides, async home => {
    overrides.PI_WEB_ANTIGRAVITY_ARGS = JSON.stringify([antigravityPeerPath, `--control-dir=${join(dirname(home), 'peers')}`, '--mode=controlHold', '--model-options=ack', '--approval-modes=ack', `--model-count=${modelCount}`]);
  });
  cleanup.push(app.stop);
  return app;
}
async function openSettings(page: Page) {
  await browserExpect(page.locator('#modelSettingsButton')).toBeEnabled();
  if (!(await page.locator('.modelSettingsContent').isVisible())) await page.locator('#modelSettingsButton').click();
}
async function evidence(page: Page, name: string) {
  if (!process.env.PI_WEB_APPROVAL_EVIDENCE) return;
  const directory = evidenceDirectory;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `approval-mode-${name}.png`), fullPage: true });
}
async function geometry(page: Page, harness: string, stage: string) {
      for (const viewport of [{ width: 344, height: 590 }, { width: 390, height: 412 }, { width: 390, height: 844 }, { width: 768, height: 844 }]) {
        await page.setViewportSize(viewport);
        await browserExpect(page.locator('.app')).toHaveCSS('height', `${viewport.height}px`);
        await browserExpect(page.locator('#modelSettingsButton')).toBeInViewport({ ratio: 1 });
        if (stage === 'live') {
          const stop = page.locator('#stopButton');
          await browserExpect(stop).toBeInViewport({ ratio: 1 });
          await browserExpect(page.locator('#expandButton')).toBeHidden();
          const target = await stop.boundingBox();
          expect(Math.min(target!.width, target!.height)).toBeGreaterThanOrEqual(44);
          await physicalTarget(page, stop);
        }
        const pill = await page.locator('#modelSettingsButton').boundingBox();
        const input = await page.locator('#prompt').boundingBox();
        expect(pill!.height).toBeGreaterThanOrEqual(44);
        expect(pill!.y + pill!.height).toBeLessThanOrEqual(viewport.height);
        expect(input!.width).toBeGreaterThanOrEqual(viewport.width === 344 ? 112 : 140);
        expect(input!.height).toBeGreaterThanOrEqual(44);
        await expect.poll(() => page.locator('#prompt').evaluate(el => {
          const r = el.getBoundingClientRect();
          // The expanded new-session editor reserves its upper right corner
          // for Expand. The live compact editor has no such reservation.
          const expand = document.querySelector('#expandButton')!.getBoundingClientRect();
          const right = expand.width ? Math.min(r.right, expand.left) : r.right;
          return [.15, .5, .85].map(f => {
            const hit = document.elementFromPoint(r.left + (right - r.left) * f, r.top + r.height / 2);
            return hit === el ? 'prompt' : hit?.outerHTML.slice(0, 100);
          });
        }), { message: `${stage} ${viewport.width}×${viewport.height}` }).toEqual(['prompt', 'prompt', 'prompt']);
        const line = page.locator('.modelSettingsApproval span');
        if (await line.count()) expect(await line.evaluate(el => ({ label: el.textContent, clipped: el.scrollWidth > el.clientWidth }))).toMatchObject({ clipped: false });
        if (process.env.PI_WEB_APPROVAL_EVIDENCE) {
          await evidence(page, `${harness}-${viewport.width}x${viewport.height}-${stage}`);
          await appendFile(join(evidenceDirectory, 'geometry.jsonl'), JSON.stringify({ harness, stage, viewport, pill, input }) + '\n');
        }
      }
      await page.setViewportSize({ width: 390, height: 844 });
}
for (const mobile of [false, true]) for (const harness of ['codex', 'antigravity'] as const) {
  it(`${harness} ${mobile ? 'mobile' : 'desktop'} approval policy is explicit, session-local, idle-only and faithfully sent to native`, async () => {
    const app = await fixture();
    const initial = (await app.request('/api/state')).body;
    const created = await app.request('/api/sessions/new', { sessionId: initial.sessionId, cwd: app.cwd, harnessId: harness, deferred: true });
    expect(created.status).toBe(200);
    const sessionId = created.body.sessionId;
    const browser = await chromium.launch({ headless: true }); cleanup.push(() => browser.close());
    const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block', viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 }, isMobile: mobile, hasTouch: mobile });
    const state = async () => (await app.request(`/api/state?sessionId=${sessionId}`)).body;
    // The first background catalog read can advertise next-turn profiles even
    // before the picker opens. Exercise both sides of discovery.
    const releaseCatalog = await holdDraftCatalog(page, sessionId);
    const discover = page.locator('#modelSettingsButton');
    const profile = discover.locator('.modelSettingsApproval');
    try {
      await page.goto(`${app.origin}/?sessionId=${sessionId}`);
      await browserExpect(discover).toBeVisible();
      await browserExpect(page.locator('#approvalProfilesButton')).toHaveCount(0);
      await browserExpect(discover.locator('button')).toHaveCount(0);
      await browserExpect(profile).toHaveText('Approvals');
      expect((await state()).approvalMode).toBeNull();
    } finally { releaseCatalog(); }
    if (harness === 'codex') {
      await browserExpect(profile).toHaveText('Inherited');
      await browserExpect(discover).toHaveAccessibleName(/Approval profile: Inherited default/);
      expect(await state()).toMatchObject({ isCreationDraft: true, approvalMode: { timing: 'next-turn' } });
    }
    await evidence(page, `${harness}-${mobile ? 'mobile' : 'desktop'}-new`);
    if (mobile) await geometry(page, harness, 'new');
    const discoverBox = await discover.boundingBox();
    expect(discoverBox!.height).toBeGreaterThanOrEqual(44);
    expect(discoverBox!.x).toBeGreaterThanOrEqual(0);
    expect(discoverBox!.x + discoverBox!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    await openSettings(page);
    const select = page.locator('.modelSettingsContent #approvalModeSelect');
    await browserExpect(select).toBeVisible();
    if (!mobile) {
      // Desktop follows DOM order; phone grid placement must not hide a regression.
      const order = await page.locator('.modelSettingsContent').evaluate(content => {
        const summary = content.querySelector('.modelSettingsCurrent')!;
        const picker = content.querySelector('.modelPicker')!;
        const approval = content.querySelector('.modelApproval')!;
        return {
          summaryBeforeResults: Boolean(summary.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING),
          resultsBeforePolicy: Boolean(picker.compareDocumentPosition(approval) & Node.DOCUMENT_POSITION_FOLLOWING),
          policyBelowResults: approval.getBoundingClientRect().top >= picker.getBoundingClientRect().bottom,
        };
      });
      expect(order).toEqual({ summaryBeforeResults: true, resultsBeforePolicy: true, policyBelowResults: true });
      const colors = await page.locator('.modelSettingsApproval').evaluate(label => {
        const root = document.documentElement;
        const before = getComputedStyle(label).color;
        const saved = ['--text', '--muted'].map(name => [name, root.style.getPropertyValue(name)]);
        try {
          root.style.setProperty('--text', '#e8f5ff');
          root.style.setProperty('--muted', '#9cc7dc');
          const after = getComputedStyle(label).color;
          const canvas = document.createElement('canvas');
          const context = canvas.getContext('2d')!;
          const luminance = (color: string) => {
            context.fillStyle = color; context.fillRect(0, 0, 1, 1);
            const values = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => {
              const channel = value / 255;
              return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
            });
            return values[0]! * .2126 + values[1]! * .7152 + values[2]! * .0722;
          };
          // #333 is lighter than either supported dark composer surface.
          const surface = luminance('#333333');
          return { before, after, contrast: [before, after].map(color => (luminance(color) + .05) / (surface + .05)) };
        } finally {
          for (const [name, value] of saved) value ? root.style.setProperty(name!, value) : root.style.removeProperty(name!);
        }
      });
      expect(colors.after).not.toBe(colors.before);
      for (const contrast of colors.contrast) expect(contrast).toBeGreaterThanOrEqual(4.5);
    }
    await browserExpect(page.getByRole('combobox', { name: 'Approval profile', exact: true })).toBeVisible();
    await expect.poll(async () => (await state()).approvalMode?.choices?.length ?? 0).toBeGreaterThan(0);
    const before = (await state()).approvalMode;
    expect(before.timing).toBe(harness === 'codex' ? 'next-turn' : 'immediate');
    expect(before.choices.map((choice: { id: string }) => choice.id)).toEqual(harness === 'codex' ? ['untrusted', 'on-request', 'never'] : ['default', 'accept-edits', 'plan']);
    await browserExpect(page.locator('#approvalModeDescription')).not.toHaveText('');
    await browserExpect(page.locator('#approvalModeContext')).not.toHaveText('');
    await browserExpect(page.locator('.modelApproval summary')).toBeVisible();
    if (mobile) {
      await browserExpect(page.locator('.modelSettingsContent > .modelSettingsHint')).toBeHidden();
      await browserExpect(page.locator('#approvalModeDescription')).toBeHidden();
      const filters = page.getByRole('button', { name: 'Filter models' });
      await browserExpect(page.locator('.modelPickerFilters')).toBeHidden();
      await filters.click();
      await browserExpect(page.getByRole('button', { name: 'Refresh models' })).toBeVisible();
      const filterHeight = await page.locator('.modelPickerFilters').evaluate(el => el.getBoundingClientRect().height);
      expect(filterHeight).toBeLessThanOrEqual(48);
      await filters.click();
      const firstModel = page.locator('.modelPickerChoice').first();
      await browserExpect(firstModel).toBeInViewport({ ratio: 1 });
      expect((await firstModel.boundingBox())!.y - (await page.locator('#modelSettingsPopover').boundingBox())!.y).toBeLessThan(160);
    }
    const target = harness === 'codex' ? 'never' : 'accept-edits';
    const approvalRequests: string[] = [];
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/session/approval-mode' && request.method() === 'POST') approvalRequests.push(request.postData() ?? ''); });
    await select.evaluate(element => { (window as any).__staleApprovalChange = (element as HTMLSelectElement).onchange; });
    const changed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/session/approval-mode' && response.request().method() === 'POST');
    await select.selectOption(target);
    const response = await changed;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).toMatchObject({ sessionId, revision: before.revision, mode: target });
    const selectedPolicy = (await response.json()).approvalMode;
    expect(selectedPolicy).toMatchObject(harness === 'codex' ? { pending: target } : { current: target });
    if (harness === 'codex') {
      expect(selectedPolicy.current).toBe(before.current);
      await browserExpect(page.locator('.approvalTiming')).toHaveText(/Current: .+\s+Next turn: Never ask/);
    }
    await browserExpect(select).toBeEnabled();
    // An old DOM callback cannot submit a newly-stale profile revision.
    await select.evaluate(element => { const control = element as HTMLSelectElement; control.value = Array.from(control.options).find(option => option.value && option.value !== control.value)!.value; return (window as any).__staleApprovalChange.call(element, new Event('change')); });
    await browserExpect(select).toHaveValue(target);
    expect(approvalRequests).toHaveLength(1);
    expect((await app.request('/api/session/approval-mode', { sessionId, revision: before.revision, mode: target })).status).toBe(409);
    for (const mode of ['danger-full-access', 'workspace-write', 'read-only', 'not-an-advertised-policy']) {
      const invalid = await app.request('/api/session/approval-mode', { sessionId, revision: selectedPolicy.revision, mode });
      expect(invalid.status, `${mode}: ${JSON.stringify(invalid.body)}`).toBe(409);
      expect((await state()).approvalMode).toEqual(selectedPolicy);
    }
    await openSettings(page);
    await browserExpect(select).toHaveValue(target);
    await browserExpect(discover).toContainText(selectedPolicy.choices.find((choice: { id: string }) => choice.id === target).label);
    await browserExpect(page.locator('html')).not.toHaveAttribute('data-model-transition', /.*/);
    await evidence(page, `${harness}-${mobile ? 'mobile' : 'desktop'}`);
    await page.locator('.modelApproval summary').click();
    // The complete control, explanation and native context must fit the viewport.
    for (const selector of ['#approvalModeSelect', '#approvalModeDescription', '#approvalModeContext']) {
      const box = await page.locator(selector).boundingBox();
      expect(box, selector).not.toBeNull();
      expect(box!.x, selector).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width, selector).toBeLessThanOrEqual(page.viewportSize()!.width);
      expect(box!.y + box!.height, selector).toBeLessThanOrEqual(page.viewportSize()!.height);
    }
    const ag = harness === 'antigravity' ? await waitAntigravityPeerReady(app.peers) : undefined;
    const policyFrames = async () => ag ? (await readAntigravityPeerJournal(ag.directory)).filter(row => row.event === 'frame_received' && object(row.frame)?.method === 'session/set_config_option' && object(object(row.frame)?.params)?.configId !== 'model') : [];
    if (ag) {
      expect((await policyFrames()).map(row => object(object(row.frame)?.params)?.value)).toEqual([target]);
      expect((await readAntigravityPeerJournal(ag.directory)).filter(row => row.event === 'prompt_received')).toHaveLength(0);
    }
    // Navigation and opening/closing the menu must not submit a policy mutation.
    const mutations: string[] = [];
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/session/approval-mode' && request.method() === 'POST') mutations.push(request.postData() ?? ''); });
    await page.locator('#modelSettingsButton').click();
    await browserExpect(page.locator('.modelSettingsContent')).toBeHidden();
    const other = await app.request('/api/sessions/new', { sessionId, cwd: app.cwd, harnessId: harness, deferred: true });
    expect(other.status).toBe(200);
    await page.goto(`${app.origin}/?sessionId=${other.body.sessionId}`);
    const otherPolicy = (await app.request(`/api/state?sessionId=${other.body.sessionId}`)).body.approvalMode;
    expect(otherPolicy?.pending).toBeUndefined();
    expect(otherPolicy?.current).not.toBe(target);
    await page.goto(`${app.origin}/?sessionId=${initial.sessionId}`);
    await page.goto(`${app.origin}/?sessionId=${sessionId}`);
    await openSettings(page);
    await browserExpect(select).toHaveValue(target);
    expect(mutations).toEqual([]);
    if (ag) expect(await policyFrames()).toHaveLength(1);
    await page.locator('#modelSettingsButton').click();
    await browserExpect(page.locator('.modelSettingsContent')).toBeHidden();
    await page.locator('#prompt').fill('synthetic approval policy coverage only');
    await browserExpect(page.locator('#primaryButton')).toBeEnabled();
    await page.locator('#primaryButton').click();
    await browserExpect(discover).toBeVisible();
    await browserExpect(page.locator('#approvalProfilesButton')).toHaveCount(0);
    await browserExpect(discover.locator('button')).toHaveCount(0);
    await browserExpect(discover.locator('.modelSettingsApproval')).not.toHaveText('');
    await evidence(page, `${harness}-${mobile ? 'mobile' : 'desktop'}-after-send`);
    await expect.poll(async () => ({ streaming: (await state()).isStreaming, messages: await page.locator('#messages').innerText() })).toMatchObject({ streaming: true });
    if (mobile) await geometry(page, harness, 'live');
    const busy = await state();
    await openSettings(page);
    await browserExpect(select).toBeDisabled();
    const refused = await app.request('/api/session/approval-mode', { sessionId, revision: busy.approvalMode.revision, mode: harness === 'codex' ? 'untrusted' : 'plan' });
    expect(refused.status).toBe(409);
    expect((await state()).approvalMode).toEqual(busy.approvalMode);
    if (ag) {
      expect(await policyFrames()).toHaveLength(1);
      await commandAntigravityPeer(ag.directory, { action: 'respondPrompt', stopReason: 'end_turn' });
    } else {
      const peer = await findPeer(join(app.root, 'codex-peer'), row => row.direction === 'client' && row.message.method === 'turn/start');
      const turn = await waitObserved(peer, row => row.direction === 'client' && row.message.method === 'turn/start');
      expect(turn.message.params).toMatchObject({ approvalPolicy: target });
      expect(turn.message.params).not.toHaveProperty('sandboxPolicy');
      expect(turn.message.params).not.toHaveProperty('approvalsReviewer');
      expect((await readObserved(peer)).filter(row => row.direction === 'client' && row.message.method === 'turn/start')).toHaveLength(1);
      await controlPeer(peer, { action: 'complete', status: 'completed' });
    }
    await expect.poll(async () => (await state()).isStreaming).toBe(false);
  }, 45000);
}
it('approval discovery explains preparation failure and late readiness without inventing profiles', async () => {
  const app = await fixture();
  const initial = (await app.request('/api/state')).body;
  const created = await app.request('/api/sessions/new', { sessionId: initial.sessionId, cwd: app.cwd, harnessId: 'antigravity', deferred: true });
  const browser = await chromium.launch({ headless: true }); cleanup.push(() => browser.close());
  const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.route('**/api/session/prepare-models', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic profile discovery unavailable' }) }));
  await page.goto(`${app.origin}/?sessionId=${created.body.sessionId}`);
  // Capture the first visible frame as well as the settled state: the picker
  // can defer preparation until its opening view transition is finished.
  await page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>('#modelSettingsPopover')!;
    const observer = new MutationObserver(() => {
      if (panel.hidden) return;
      panel.dataset.firstProfileStatus = panel.querySelector('#approvalModeDescription')?.textContent ?? '';
      panel.dataset.firstCatalogStatus = panel.querySelector('.modelPicker [role="status"]')?.textContent ?? '';
      observer.disconnect();
    });
    observer.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  });
  await openSettings(page);
  await browserExpect(page.locator('#approvalModeDescription')).toContainText('Synthetic profile discovery unavailable');
  await browserExpect(page.locator('#approvalModeDescription')).toBeVisible();
  expect(await page.locator('#modelSettingsPopover').getAttribute('data-first-profile-status')).toBe('Loading approval profiles…');
  await browserExpect(page.locator('#approvalModeSelect')).toBeHidden();
  expect(await page.locator('#modelSettingsPopover').getAttribute('data-first-catalog-status')).toBe('Loading models…');
  await browserExpect(page.locator('.modelPicker [role="status"]')).toHaveText('Unable to load models.');
  await evidence(page, 'discovery-failure-mobile');
  await page.locator('#modelSettingsButton').click();
  await browserExpect(page.locator('.modelSettingsContent')).toBeHidden();
  await page.unroute('**/api/session/prepare-models');
  let release!: () => void;
  const readiness = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/session/prepare-models', async route => { await readiness; await route.continue(); });
  await openSettings(page);
  await browserExpect(page.locator('#approvalModeDescription')).toHaveText('Loading approval profiles…');
  await browserExpect(page.locator('.modelPicker [role="status"]')).toHaveText('Loading models…');
  await browserExpect(page.locator('.modelPicker input')).toHaveAttribute('aria-busy', 'true');
  await browserExpect(page.locator('#approvalModeDescription')).toBeVisible();
  await browserExpect(page.locator('#approvalModeSelect')).toBeHidden();
  release();
  await browserExpect(page.getByRole('combobox', { name: 'Approval profile', exact: true })).toBeVisible();
  await browserExpect(page.locator('#approvalModeSelect')).toBeEnabled();
  await browserExpect(page.locator('#modelSettingsButton')).toContainText('Default');
  const search = page.locator('.modelPicker input');
  await browserExpect(search).toHaveAttribute('aria-busy', 'false');
  await search.fill('does not match any model');
  await browserExpect(page.locator('.modelPicker [role="status"]')).toHaveText('No matching models.');
  await browserExpect(page.locator('.modelPicker [role="status"]')).toBeVisible();
}, 30000);

it('Pi does not expose native approval policy controls or advertise native policy state', async () => {
  const app = await fixture();
  const initial = (await app.request('/api/state')).body;
  const created = await app.request('/api/sessions/new', { sessionId: initial.sessionId, cwd: app.cwd, harnessId: 'pi', deferred: true });
  expect(created.status).toBe(200);
  const browser = await chromium.launch({ headless: true }); cleanup.push(() => browser.close());
  const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block' });
  await page.goto(`${app.origin}/?sessionId=${created.body.sessionId}`);
  await browserExpect(page.locator('#modelSettingsButton .modelSettingsApproval')).toHaveCount(0);
  await page.locator('#modelSettingsButton').click();
  await browserExpect(page.locator('#approvalModeSelect')).toHaveCount(0);
  expect((await app.request(`/api/state?sessionId=${created.body.sessionId}`)).body.approvalMode).toBeUndefined();
}, 30000);


it('all harnesses share composer geometry and search-first phone pickers without invented controls', async () => {
  const browser = await chromium.launch({ headless: true }); cleanup.push(() => browser.close());
  const measurements = new Map<string, unknown>();
  for (const harness of ['pi', 'antigravity', 'codex']) {
    const app = await fixture(10);
    const initial = (await app.request('/api/state')).body;
    const page = await browser.newPage({ extraHTTPHeaders: { 'x-ag-fixture-user': 'synthetic-owner' }, serviceWorkers: 'block', reducedMotion: 'reduce' });
    const created = await app.request('/api/sessions/new', { sessionId: initial.sessionId, cwd: app.cwd, harnessId: harness, deferred: true });
    expect(created.status).toBe(200);
    await page.goto(`${app.origin}/?sessionId=${created.body.sessionId}`);
    await browserExpect(page.locator('#modelSettingsButton')).toBeEnabled();
    for (const stage of ['new', 'active']) {
      for (const viewport of [{ width: 390, height: 844 }, { width: 344, height: 590 }, { width: 1280, height: 800 }]) {
        await page.setViewportSize(viewport);
        await browserExpect(page.locator('.app')).toHaveCSS('height', `${viewport.height}px`);
        if (stage === 'active') await browserExpect(page.locator('#promptForm')).toHaveClass(/compactInactive/);
        else {
          // Main uses a compact editor on every empty, unfocused session.
          // Measure a focused first prompt and an unfocused conversation.
          await page.locator('#prompt').focus();
          await browserExpect(page.locator('#promptForm')).not.toHaveClass(/compactInactive/);
        }
        const geometry = await page.evaluate(() => Object.fromEntries(['#promptForm', '.composerFooter', '#modelSettingsButton', '.actionLauncher'].map(selector => {
          const r = document.querySelector(selector)!.getBoundingClientRect();
          // Optional Attach legitimately occupies a footer slot. It must not
          // change footer/pill height, compact pill width, form or launcher.
          if (selector === '.composerFooter') return [selector, { y: r.y, height: r.height }];
          if (selector === '#modelSettingsButton') return [selector, { y: r.y, ...(document.querySelector('.compactInactive') ? { width: r.width } : {}), height: r.height }];
          return [selector, { x: r.x, y: r.y, width: r.width, height: r.height }];
        })));
        const key = `${stage}-${viewport.width}`;
        if (harness === 'pi') measurements.set(key, geometry);
        else expect(geometry, `${harness} ${key}`).toEqual(measurements.get(key));
        expect((await page.locator('#modelSettingsButton').boundingBox())!.height).toBeGreaterThanOrEqual(44);
        expect((await page.locator('#prompt').boundingBox())!.width).toBeGreaterThanOrEqual(viewport.width === 344 ? 112 : 140);
        if (stage === 'active' && harness === 'pi') {
          const pill = (await page.locator('#modelSettingsButton').boundingBox())!;
          const thinking = (await page.locator('#modelSettingsThinking .modelSettingsThinkingIcon').boundingBox())!;
          expect(Math.abs((thinking.y + thinking.height / 2) - (pill.y + pill.height / 2))).toBeLessThan(1);
        }
        await evidence(page, `${harness}-${key}-composer`);
        await openSettings(page);
        await browserExpect(page.locator('.modelPicker input')).toHaveAttribute('aria-busy', 'false');
        if (harness === 'pi') await browserExpect(page.locator('.modelApproval, .modelSettingsApproval')).toHaveCount(0);
        if (viewport.width < 700) {
          await browserExpect(page.locator('.modelPickerFilters')).toBeHidden();
          await browserExpect(page.getByRole('button', { name: 'Filter models' })).toBeVisible();
          await browserExpect(page.locator('.modelPickerClose')).toBeVisible();
          const first = page.locator('.modelPickerChoice').first();
          await browserExpect(first).toBeInViewport({ ratio: 1 });
          expect((await first.boundingBox())!.y - (await page.locator('#modelSettingsPopover').boundingBox())!.y).toBeLessThan(160);
          if (harness === 'antigravity' && viewport.width === 390) {
            const rows = await page.locator('.modelPickerRow').evaluateAll(elements => elements.filter(el => {
              const r = el.getBoundingClientRect(), list = el.closest('.modelPickerList')!.getBoundingClientRect();
              return r.top >= list.top && r.bottom <= list.bottom;
            }).length);
            expect(rows).toBeGreaterThanOrEqual(7);
          }
          await evidence(page, `${harness}-${key}-picker`);
          await page.locator('.modelPickerClose').click();
        } else {
          await evidence(page, `${harness}-${key}-picker`);
          await page.locator('#modelSettingsButton').click();
        }
        await browserExpect(page.locator('.modelSettingsContent')).toBeHidden();
      }
      // Simulate a keyboard-reduced phone viewport while retaining the draft.
      await page.setViewportSize({ width: 390, height: 412 });
      await page.locator('#prompt').fill('unsent picker draft');
      await openSettings(page);
      const search = page.locator('.modelPicker input');
      await browserExpect(search).toBeInViewport({ ratio: 1 });
      await search.fill('synthetic-no-matching-model');
      await browserExpect(page.locator('.modelPicker [role="status"]')).toHaveText('No matching models.');
      await search.fill('');
      await search.press('Escape');
      await browserExpect(page.locator('.modelSettingsContent')).toBeHidden();
      await browserExpect(page.locator('#modelSettingsButton')).toBeFocused();
      await browserExpect(page.locator('#prompt')).toHaveValue('unsent picker draft');
      await page.locator('#prompt').fill('');
      await page.locator('#prompt').blur();
      if (stage === 'new') {
        let releasePrompt!: () => void;
        let promptIntercepted!: () => void;
        const promptHeld = new Promise<void>(resolve => { releasePrompt = resolve; });
        const promptReached = new Promise<void>(resolve => { promptIntercepted = resolve; });
        if (harness === 'pi') await page.route('**/api/prompt', async route => {
          promptIntercepted();
          await promptHeld;
          await route.continue();
        });
        const promptResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/prompt' && response.request().method() === 'POST');
        await page.locator('#prompt').fill('synthetic picker geometry only');
        await page.locator('#primaryButton').click();
        await browserExpect(page.locator('#messages')).toContainText('synthetic picker geometry only');
        if (harness === 'pi') {
          await promptReached;
          // Exercise the optimistic window deterministically: the server is
          // still idle while the browser correctly offers Stop for the send.
          // Neither that idle state nor the user bubble proves completion.
          try {
            expect((await app.request(`/api/state?sessionId=${created.body.sessionId}`)).body.isStreaming, `${harness}: pre-dispatch idle`).toBe(false);
            await browserExpect(page.locator('#stopButton'), `${harness}: optimistic Stop`).toBeVisible();
          } finally { releasePrompt(); }
        }
        expect((await promptResponse).ok(), `${harness}: prompt acknowledged`).toBe(true);
        // Native peers hold their turns: prove host admission before completing
        // them, so a pre-dispatch idle read cannot settle this test.
        if (harness !== 'pi') {
          await expect.poll(async () => (await app.request(`/api/state?sessionId=${created.body.sessionId}`)).body.isStreaming,
            { message: `${harness}: admitted active turn` }).toBe(true);
          await browserExpect(page.locator('#stopButton'), `${harness}: admitted Stop`).toBeVisible();
        }
        if (harness === 'antigravity') {
          const peer = await waitAntigravityPeerReady(app.peers);
          // The optimistic user message can precede native dispatch. Wait for
          // the actual prompt receipt before completing the synthetic turn.
          await waitAntigravityPeerJournal(peer.directory, row => row.event === 'prompt_received');
          await commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'end_turn' });
        } else if (harness === 'codex') {
          const peer = await findPeer(join(app.root, 'codex-peer'), row => row.direction === 'client' && row.message.method === 'turn/start');
          await controlPeer(peer, { action: 'complete', status: 'completed' });
        }
        await expect.poll(async () => (await app.request(`/api/state?sessionId=${created.body.sessionId}`)).body.isStreaming,
          { message: `${harness}: completed turn idle` }).toBe(false);
        await browserExpect(page.locator('#stopButton'), `${harness}: completed Stop`).toBeHidden();
        await page.locator('#prompt').blur();
        await browserExpect(page.locator('#promptForm')).toHaveClass(/compactInactive/);
      }
    }
  }
}, 60000);
