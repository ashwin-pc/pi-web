import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { realCodexFixture } from './real-codex-fixture.js';

const command = process.env.PI_WEB_REAL_CODEX_COMMAND ?? join(homedir(), '.local/bin/codex');
const enabled = process.env.PI_WEB_TEST_REAL_CODEX === '1';
it.skipIf(!enabled)('real Codex 0.166 harness executes a deterministic model tool call through the production adapter', async () => {
  expect(existsSync(command)).toBe(true);
  expect(execFileSync(command, ['--version'], { encoding: 'utf8' }).trim()).toBe('codex-cli 0.166.0');
  const fixture = await realCodexFixture(command, { holdFinal: true, finalText: 'Shared live prefix REAL_CODEX_TOOL_COMPLETE', livePrefix: 'Shared live prefix' });
  let handle: Awaited<ReturnType<typeof fixture.adapter.create>> | undefined;
  try {
    handle = await fixture.adapter.create({ cwd: fixture.work });
    const catalog = await handle.modelOperations!.list();
    const model = catalog.models.find(row => row.thinkingLevels?.some(level => level !== row.defaultThinkingLevel && level === 'high'));
    expect(model).toBeDefined();
    await handle.modelOperations!.select({ kind: 'native', model: model!.id, thinkingLevel: 'high' });
    await handle.prompt({ message: 'Run the fixture tool.', mode: 'prompt', attachments: [], executionId: 'real-fixture', clientMessageId: 'real-fixture' });
    await expect.poll(() => fixture.requests.length, { timeout: 30000 }).toBe(2);
    await expect.poll(async () => JSON.stringify(await handle!.messages())).toContain('Shared live prefix');
    expect(JSON.stringify(await handle.messages())).not.toContain('REAL_CODEX_TOOL_COMPLETE');
    fixture.releaseFinal();
    await expect.poll(async () => JSON.stringify(await handle!.messages()), { timeout: 30000 }).toContain('REAL_CODEX_TOOL_COMPLETE');
    expect(fixture.requests).toHaveLength(2);
    expect(fixture.requests.every(request => request.path === '/v1/responses' && request.authorization === undefined)).toBe(true);
    for (const request of fixture.requests) expect(request.body).toMatchObject({ model: model!.id, reasoning: { effort: 'high' } });
    const second = fixture.requests[1]!.body;
    expect(JSON.stringify(second.input)).toContain('REAL_CODEX_TOOL_OUTPUT');
    expect(second.input?.some(item => item.type === 'function_call_output' && item.call_id === 'call_fixture')).toBe(true);
    expect(JSON.stringify(await handle.messages())).toContain('REAL_CODEX_TOOL_OUTPUT');
  } finally { await handle?.dispose(); await fixture.dispose(); }
}, 45000);
