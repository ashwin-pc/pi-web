import { expect, test } from 'vitest';
import { chromium, expect as browserExpect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { webGuidance } from '../../server/harnesses/guidance.js';
import { isAbsolute, join } from 'node:path';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import {
  antigravityPeerPath,
  commandAntigravityPeer,
  readAntigravityPeerJournal,
  waitAntigravityPeerJournal,
  waitAntigravityPeerReady,
} from './fixtures/antigravityPeerControl.js';

const userText = 'Please make a small standalone click counter for this synthetic workspace.';
const html = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic counter</title>
<style>
*{box-sizing:border-box}body{margin:0;padding:28px 18px;background:#101c36;color:#17223b;font:16px system-ui}
main{max-width:340px;margin:auto;padding:24px;background:#fff6df;border-radius:20px;box-shadow:8px 8px 0 #5364dc}
small{color:#67508c;font-weight:700;letter-spacing:.12em}h1{font-size:25px;line-height:1.15}
output{display:block;margin:20px 0;font-size:76px;font-weight:800;font-variant-numeric:tabular-nums;color:#294cba}
button{width:100%;padding:18px;border:0;border-radius:12px;background:#ffbd69;color:#17223b;font:700 20px system-ui}
p{font-size:13px;color:#5b6172}
</style></head><body><main><small>ONE SMALL STEP</small><h1>Workspace click counter</h1>
<output id="count">0</output><button id="increment">Add one</button><p>A tiny interactive workspace experiment.</p></main>
<script>
let count=0;document.querySelector('#increment').onclick=()=>document.querySelector('#count').textContent=String(++count);
try{localStorage.getItem('synthetic');document.body.dataset.storage='accessible'}catch{document.body.dataset.storage='blocked'}
try{parent.document.title;document.body.dataset.parent='accessible'}catch{document.body.dataset.parent='blocked'}
</script></body></html>`;
const reply = '[Open the workspace click counter](/api/artifacts/counter.html)';
type Frame = {
  method?: string;
  params?: {
    prompt?: unknown;
    sessionId?: string;
    _meta?: { antigravity?: { systemPrompt?: { append?: unknown } } };
  };
};

// Normal application, authenticated browser, and owned synthetic ACP executable only.
// The product dist is deliberately read-only: build it separately before running.
test('Antigravity receives web guidance at creation; a sandboxed preview survives cold load without replay', async () => {
  const out = process.env.PI_WEB_GUIDANCE_EVIDENCE_DIR;
  if (out && !isAbsolute(out)) throw Error('PI_WEB_GUIDANCE_EVIDENCE_DIR must be an isolated absolute path');
  if (out) await mkdir(out, { recursive: true });
  let app = await startAntigravityHostApp();
  const browser = await chromium.launch({ headless: true });
  const browserContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
    extraHTTPHeaders: {
      'x-ag-fixture-user': 'synthetic-owner',
      'x-pi-web-test-client-intent': 'playwright-test',
    },
  });
  const page = await browserContext.newPage();
  page.setDefaultTimeout(5000);
  const external: string[] = [];
  await browserContext.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === app.origin) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  let stage = 'creation',
    id = '';
  const capture = async (name: string, error?: unknown) => {
    if (!out) return;
    await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
    await writeFile(
      join(out, `${name}.json`),
      JSON.stringify(
        {
          stage,
          sessionId: id,
          url: page.url(),
          visibleMessages: await page.locator('#messages').innerText(),
          previewCount: await page.locator('.artifactPreview--html').count(),
          demonstration: 'Controlled synthetic ACP response, not a model-generated response',
          external,
          error: error === undefined ? undefined : String(error),
        },
        null,
        2,
      ),
    );
  };
  const frames = async (directory: string) =>
    (await readAntigravityPeerJournal(directory))
      .filter((row) => row.event === 'frame_received')
      .map((row) => row.frame as Frame);
  const assertPreview = async () => {
    expect(new URL(page.url()).searchParams.get('sessionId')).toBe(id);
    const card = page.locator('.artifactPreview--html');
    await browserExpect(card).toBeVisible();
    const iframe = card.locator('iframe');
    await browserExpect(iframe).toHaveAttribute('sandbox', 'allow-scripts');
    const content = iframe.contentFrame();
    await browserExpect(content.locator('h1')).toHaveText('Workspace click counter');
    await browserExpect(content.locator('body')).toHaveAttribute('data-storage', 'blocked');
    await browserExpect(content.locator('body')).toHaveAttribute('data-parent', 'blocked');
    await card.locator('.artifactPreviewShield').click();
    await content.getByRole('button', { name: 'Add one' }).click();
    await browserExpect(content.locator('#count')).toHaveText('1');
    await browserExpect(page.locator('#messages .message.user')).toHaveCount(1);
    await browserExpect(page.locator('#messages .message.user .body')).toHaveText(userText);
    await browserExpect(page.locator('#messages')).not.toContainText('# pi-web UI context');
    await browserExpect(page.locator('#messages')).not.toContainText('systemPrompt');
  };
  const env = {
    PI_WEB_ANTIGRAVITY_ARGS: JSON.stringify([
      antigravityPeerPath,
      `--control-dir=${app.peers}`,
      '--list',
      '--replay',
      '--mode=controlHold',
      '--guidance=vendor',
    ]),
  };
  try {
    app = await app.restart(env);
    const initial = (await app.request('/api/state')).body.sessionId;
    const created = await app.request('/api/sessions/new', {
      sessionId: initial,
      harnessId: 'antigravity',
      cwd: app.cwd,
      deferred: true,
    });
    expect(created.status).toBe(200);
    id = created.body.sessionId;
    await page.goto(`${app.origin}/?sessionId=${id}`);
    await browserExpect(page.locator('#prompt')).toBeEditable();
    await page.locator('#prompt').fill(userText);
    await page.locator('#primaryButton').click();
    const peer = await waitAntigravityPeerReady(app.peers);
    await waitAntigravityPeerJournal(peer.directory, (row) => row.event === 'prompt_received');
    const before = await frames(peer.directory);
    expect(before.map((frame) => frame.method)).toEqual(['initialize', 'session/new', 'session/prompt']);
    expect(before[2].params?.prompt).toEqual([{ type: 'text', text: userText }]);
    expect(before[1].params?._meta?.antigravity?.systemPrompt?.append).toBe(webGuidance);
    expect(
      before.filter((frame) => frame.params?._meta?.antigravity?.systemPrompt?.append !== undefined),
    ).toHaveLength(1);
    const nativeId = before[2].params?.sessionId;
    expect(nativeId).toBeTruthy();
    // Never manufacture a successful artifact response before observing the guidance.
    const artifactDirectory = join(app.cwd, '.pi', 'web', 'artifacts');
    await mkdir(artifactDirectory, { recursive: true });
    await writeFile(join(artifactDirectory, 'counter.html'), html);
    const artifactPath = `/api/session-artifacts/${encodeURIComponent(id)}/counter.html`;
    // Attach rejection handling immediately, even if emitting the peer response fails.
    const served = page
      .waitForResponse((response) => new URL(response.url()).pathname === artifactPath)
      .then(
        (response) => ({ response }),
        (error) => ({ error }),
      );
    await commandAntigravityPeer(peer.directory, {
      action: 'emitUpdate',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: reply },
      },
    });
    await commandAntigravityPeer(peer.directory, {
      action: 'respondPrompt',
      stopReason: 'end_turn',
    });
    const received = await served;
    if ('error' in received) throw received.error;
    const { response } = received;
    expect(response.status()).toBe(200);
    expect(response.headers()['content-security-policy']).toContain('sandbox');
    expect(response.headers()['content-security-policy']).not.toContain('allow-same-origin');
    expect(await response.text()).toBe(html);
    const unauthenticated = await fetch(app.origin + artifactPath, {
      redirect: 'manual',
    });
    expect([401, 403]).toContain(unauthenticated.status);
    await assertPreview();
    const standalone = await page.context().newPage();
    await standalone.goto(app.origin + artifactPath);
    await browserExpect(standalone.locator('body')).toHaveAttribute('data-storage', 'blocked');
    await standalone.getByRole('button', { name: 'Add one' }).click();
    await browserExpect(standalone.locator('#count')).toHaveText('1');
    await standalone.close();
    await capture('new-conversation');
    stage = 'cold-load';
    app = await app.restart(env);
    await page.goto(`${app.origin}/?sessionId=${id}`);
    await browserExpect(page.locator('#prompt')).toBeEditable();
    const cold = await waitAntigravityPeerReady(app.peers, {
      excludePids: [peer.pid],
    });
    await waitAntigravityPeerJournal(cold.directory, (row) => row.event === 'session_load');
    const loaded = await frames(cold.directory);
    expect(loaded.map((frame) => frame.method)).toEqual(['initialize', 'session/load']);
    // Completed sessions load directly; listing is reserved for interruption recovery.
    // The vendor channel may persist creation guidance. Never stack another copy.
    expect(loaded[1].params?.sessionId).toBe(nativeId);
    expect(
      loaded.filter((frame) => frame.params?._meta?.antigravity?.systemPrompt?.append !== undefined),
    ).toHaveLength(0);
    await assertPreview();
    expect((await frames(peer.directory)).filter((frame) => frame.method === 'session/prompt')).toHaveLength(
      1,
    );
    expect((await frames(cold.directory)).filter((frame) => frame.method === 'session/prompt')).toHaveLength(
      0,
    );
    expect(external).toEqual([]);
    await capture('cold-reopened-conversation');
  } catch (error) {
    await capture('failure', error);
    throw error;
  } finally {
    await browser.close();
    await app.stop();
  }
}, 60_000);
