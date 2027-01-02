import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { chromium, expect as browserExpect } from '@playwright/test';
import { expect, it } from 'vitest';
import { ScriptedHost, rows } from '../../tests/fixtures/scriptedHost.js';
import { text, tool } from '../../tests/fixtures/scriptedModel.js';
import { expectComposerReady } from '../../tests/native-harness/fixtures/composerReady.js';

// No replacement extension, mocked API, or live model. Install the shipped example
// through ordinary global Pi settings, then exercise its model-facing tool.
it('Pi SDK spawns a real worker and persists exactly one completion across reload', async () => {
  const host = await ScriptedHost.start();
  const browser = await chromium.launch();
  try {
    const settingsPath = join(host.root, 'agent/settings.json');
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    settings.extensions.push(resolve('examples/pi-web-extensions/session-orchestrator.ts'));
    writeFileSync(settingsPath, JSON.stringify(settings));
    const parent = await host.initial({ tools: ['sessions'], turns: [
      [tool('sessions', { action: 'spawn', name: 'SDK acceptance worker', task: 'Report the workspace check result.' }, 'spawn-acceptance')],
      [text('Parent waiting for worker.')],
      [text('Parent received the worker report.')],
      [text('Follow-up retains WORKER_ACCEPTANCE_OK.')],
    ] });
    // The worker prompt starts with its real dispatch watermark; select by that
    // prefix rather than inventing or intercepting the child session identity.
    host.inputs({ '[pi-web-dispatch:': { tools: [], turns: [[text('WORKER_ACCEPTANCE_OK')]] } });
    await host.request('/api/command', { sessionId: parent, command: '/reload' });
    const viewport = { width: Number(process.env.PI_WEB_PROBE_WIDTH ?? 390), height: Number(process.env.PI_WEB_PROBE_HEIGHT ?? 844) };
    const page = await browser.newPage({ viewport, isMobile: true, hasTouch: true, extraHTTPHeaders: host.browserHeaders, serviceWorkers: 'block' });
    const evidenceRoot = process.env.PI_WEB_ORCHESTRATION_EVIDENCE_DIR;
    const visit = async (session: string) => {
      await page.goto(`${host.origin}/?sessionId=${session}`);
      await expectComposerReady(page);
    };
    const send = async (input: string) => {
      await page.locator('#prompt').fill(input);
      await page.locator('#primaryButton').tap();
      await browserExpect(page.locator('#prompt')).toHaveValue('');
    };
    await visit(parent);
    await send('Spawn the acceptance worker.');
    await host.until(() => host.log('session_start').some(row => row.sessionId !== parent));
    const child = host.log('session_start').find(row => row.sessionId !== parent)!.sessionId;
    host.sessions.add(child);
    await host.until(async () => rows((await host.messages(parent)).messages).some(row => row.customType === 'session-orchestrator'), 20000);
    await host.idle(parent);
    // Read authoritative JSONL, not only rendered API output.
    const parentFile = String(host.log('session_start', parent)[0].sessionFile);
    const childFile = String(host.log('session_start', child)[0].sessionFile);
    const entries = (path: string): Record<string, unknown>[] => readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const receipts = () => entries(parentFile).filter(row => row.type === 'custom_message' && row.customType === 'session-orchestrator');
    expect(entries(parentFile).filter(row => row.customType === 'orchestrator-watch')).toHaveLength(1);
    expect(entries(parentFile).filter(row => row.customType === 'orchestrator-watch-resolved')).toHaveLength(1);
    expect(receipts()).toHaveLength(1);
    expect(receipts()[0]).toMatchObject({ content: expect.stringContaining('WORKER_ACCEPTANCE_OK'), details: { kind: 'wakeup', workers: [expect.objectContaining({ sessionId: child, status: 'idle' })] } });
    expect(host.requests(parent)[1].messages.some(message => JSON.stringify(message).includes('WORKER_ACCEPTANCE_OK'))).toBe(false);
    expect(JSON.stringify(entries(childFile))).toContain('WORKER_ACCEPTANCE_OK');
    expect(JSON.stringify(entries(childFile))).toContain('[pi-web-dispatch:');
    expect(JSON.stringify(receipts())).toContain(child);
    await host.request('/api/command', { sessionId: parent, command: '/reload' });
    await page.reload();
    const transcript = page.locator('#messages');
    await browserExpect(transcript).toContainText('Parent received the worker report.');
    await browserExpect(transcript).toContainText('SDK acceptance worker');
    if (evidenceRoot) await page.screenshot({path: join(evidenceRoot, `parent-${viewport.width}.png`)});
    await visit(child);
    await browserExpect(transcript.locator('.message.assistant')).toContainText('WORKER_ACCEPTANCE_OK');
    if (evidenceRoot) await page.screenshot({path: join(evidenceRoot, `child-${viewport.width}.png`)});
    await visit(parent);
    await send('What did the worker return?');
    await browserExpect(transcript).toContainText('Follow-up retains WORKER_ACCEPTANCE_OK.');
    await host.idle(parent);
    if (evidenceRoot) await page.screenshot({path: join(evidenceRoot, `followup-${viewport.width}.png`)});
    expect(receipts()).toHaveLength(1);
    for (const request of host.requests(parent).slice(2)) {
      const wakeups = request.messages.filter(message => message.role === 'user' && JSON.stringify(message).includes('WORKER_ACCEPTANCE_OK'));
      expect(wakeups).toHaveLength(1);
      expect(JSON.stringify(wakeups)).toContain(child);
    }
    expect(host.requests(parent)).toHaveLength(4);
    expect(host.requests(child)).toHaveLength(1);
    const uiStateFile = join(host.root, 'web/pi-web-session-ui-state.json');
    const persistedUiState = JSON.parse(readFileSync(uiStateFile, 'utf8'));
    expect(persistedUiState.sessionOrigins).toEqual(expect.arrayContaining([expect.objectContaining({ sessionId: child, originSessionId: parent, kind: 'spawn' })]));
    const evidence = { parent, child, parentFile, childFile, uiStateFile, persistedUiState, completionReceiptCount: receipts().length, completionReceipts: receipts(), parentRequests: host.requests(parent), childRequests: host.requests(child), parentEntries: entries(parentFile), childEntries: entries(childFile) };
    // Optional synthetic-only evidence, outside tracked fixtures; paths in the
    // receipt identify disposable files which cleanup intentionally removes.
    if (process.env.PI_WEB_ORCHESTRATION_EVIDENCE) writeFileSync(process.env.PI_WEB_ORCHESTRATION_EVIDENCE, JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify({ parent, child, completionReceiptCount: receipts().length, parentRequests: host.requests(parent).length, childRequests: host.requests(child).length }));
  } catch (error) {
    console.error(host.diagnostics());
    throw error;
  } finally { await browser.close(); await host.close(); }
}, 55000);
