import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { realCodexFixture } from './real-codex-fixture.js';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';

for (const only of [false, true]) it.skipIf(process.env.PI_WEB_TEST_REAL_CODEX !== '1')(`real Codex 0.166 resumes nonempty history after an application restart without replay (${only ? 'Codex alone' : 'mixed'})`, async () => {
  const command = process.env.PI_WEB_REAL_CODEX_COMMAND ?? join(homedir(), '.local/bin/codex');
  const fixture = await realCodexFixture(command, { holdFinal: true,
    livePrefix: 'Restart prefix', finalText: 'Restart prefix REAL_CODEX_TOOL_COMPLETE' });
  let app: Awaited<ReturnType<typeof startAntigravityHostApp>> | undefined;
  try {
    expect(execFileSync(command, ['--version'], { env: fixture.env, encoding: 'utf8' }).trim()).toBe('codex-cli 0.166.0');
    app = await startAntigravityHostApp({ ...fixture.env, PI_WEB_CODEX_COMMAND: command,
      PI_WEB_CODEX_ARGS: JSON.stringify(['app-server']), PI_WEB_HARNESSES: only ? '["codex"]' : '["pi","codex"]',
      ...(only ? { PI_WEB_CWD: fixture.work, PI_WEB_MOCK: '0' } : {}) });
    const initial = await app.request('/api/state');
    const created = only ? initial : await app.request('/api/sessions/new', { sessionId: initial.body.sessionId, cwd: fixture.work, harnessId: 'codex' });
    expect(created.status).toBe(200);
    const id = created.body.sessionId;
    if (only) {
      expect(initial.body).toMatchObject({ harnessId: 'codex', isCreationDraft: true });
      expect((await app.request('/api/harnesses')).body.harnesses).toMatchObject([{ id: 'codex' }]);
      expect((await app.request('/api/sessions')).body.sessions).toMatchObject([{ id, harnessId: 'codex' }]);
      expect(fixture.requests).toHaveLength(0);
    }
    const binding = async () => JSON.parse(await readFile(join(app!.root, 'bindings.json'), 'utf8')).bindings.find((row: { id: string }) => row.id === id);
    const messages = async () => (await app!.request(`/api/messages?sessionId=${id}`)).body.messages;
    const state = async () => (await app!.request(`/api/state?sessionId=${id}`)).body;
    const firstPrompt = 'RESTART_ORIGINAL_CONTEXT: retain the synthetic violet token. Run the fixture tool.';
    expect((await app.request('/api/prompt', { sessionId: id, message: firstPrompt, ...(only ? { clientMessageId: 'codex-alone-first', creationRevision: created.body.creationRevision } : {}) })).status).toBe(200);
    await expect.poll(async () => JSON.stringify(await messages()), { timeout: 30000 }).toContain('Restart prefix');
    expect(JSON.stringify(await messages())).not.toContain('REAL_CODEX_TOOL_COMPLETE');
    fixture.releaseFinal();
    await expect.poll(async () => (await state()).isStreaming, { timeout: 30000 }).toBe(false);
    const before = await messages();
    expect(JSON.stringify(before)).toContain('REAL_CODEX_TOOL_COMPLETE');
    expect(JSON.stringify(before)).toContain('REAL_CODEX_TOOL_OUTPUT');
    const native = (await binding()).nativeSession;
    expect(native.sessionId).toBeTruthy();
    expect(fixture.requests).toHaveLength(2);

    app = await app.restart();
    expect((await state()).sessionId).toBe(id);
    expect((await binding()).nativeSession).toEqual(native);
    const reopened = await messages();
    expect(reopened).toEqual(before);
    // Reading restored history must not submit old prompts to the model.
    expect(fixture.requests).toHaveLength(2);
    const followup = 'RESTART_FOLLOWUP: continue using the earlier violet token.';
    expect((await app.request('/api/prompt', { sessionId: id, message: followup, ...(only ? { clientMessageId: 'codex-alone-next' } : {}) })).status).toBe(200);
    await expect.poll(() => fixture.requests.length, { timeout: 30000 }).toBe(3);
    await expect.poll(async () => (await state()).isStreaming, { timeout: 30000 }).toBe(false);
    expect((await state()).sessionId).toBe(id);
    expect((await binding()).nativeSession).toEqual(native);
    const after = await messages();
    expect(after.slice(0, before.length)).toEqual(before);
    expect(JSON.stringify(after.slice(before.length))).toContain(followup);
    expect(JSON.stringify(after.slice(before.length))).toContain('REAL_CODEX_TOOL_COMPLETE');
    const context = JSON.stringify(fixture.requests[2]!.body.input);
    for (const text of [firstPrompt, followup, 'REAL_CODEX_TOOL_OUTPUT', 'Restart prefix REAL_CODEX_TOOL_COMPLETE']) expect(context).toContain(text);
    expect(context.split(firstPrompt)).toHaveLength(2);
    expect(context.split(followup)).toHaveLength(2);
    expect(fixture.requests).toHaveLength(3);
    expect(fixture.requests.every(request => request.path === '/v1/responses' && request.authorization === undefined)).toBe(true);
  } finally { try { await app?.stop(); } finally { await fixture.dispose(); } }
}, 120000);
