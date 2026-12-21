import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { InteractionRequestDto } from '../../server/session/native/dto.js';
import { realCodexFixture } from './real-codex-fixture.js';

// Official rules format: https://learn.chatgpt.com/docs/agent-configuration/rules
// The model never asks for escalation or additional permissions. A throwaway
// user-layer rule forces one-off review of this exact inert command instead.
for (const decision of ['accept', 'cancel'] as const) it.skipIf(process.env.PI_WEB_TEST_REAL_CODEX !== '1')(`real Codex 0.166 native command approval: ${decision}`, async () => {
  const command = process.env.PI_WEB_REAL_CODEX_COMMAND ?? join(homedir(), '.local/bin/codex');
  const fixture = await realCodexFixture(command, { approvalPolicy: 'on-request' });
  let handle: Awaited<ReturnType<typeof fixture.adapter.create>> | undefined;
  try {
    expect(execFileSync(command, ['--version'], { env: fixture.env, encoding: 'utf8' }).trim()).toBe('codex-cli 0.166.0');
    const rules = join(fixture.env.CODEX_HOME, 'rules', 'default.rules');
    await mkdir(join(fixture.env.CODEX_HOME, 'rules'));
    await writeFile(rules, 'prefix_rule(pattern=["printf", "REAL_CODEX_TOOL_OUTPUT"], decision="prompt")\n');
    const check = JSON.parse(execFileSync(command, ['execpolicy', 'check', '--rules', rules, '--', 'printf', 'REAL_CODEX_TOOL_OUTPUT'], { env: fixture.env, encoding: 'utf8' }));
    expect(check.decision).toBe('prompt');
    handle = await fixture.adapter.create({ cwd: fixture.work });
    const interactions: InteractionRequestDto[] = [];
    handle.subscribe(event => { if (event.type === 'interaction') interactions.push(event.request); });
    await handle.prompt({ message: 'Run only the harmless fixed fixture printf in the existing sandbox. Do not request additional permissions or wider access.',
      mode: 'prompt', attachments: [], executionId: `native-approval-${decision}`, clientMessageId: `native-approval-${decision}` });
    await expect.poll(() => interactions.length, { timeout: 10000 }).toBe(1);
    const request = interactions[0]!;
    // These are the actual native choices for this rule, not fabricated decline
    // or session-wide grants. Cancel means aborting the native turn.
    expect(request.choices?.map(choice => choice.id).sort()).toEqual(['accept', 'cancel']);
    expect(request.body).toContain('printf REAL_CODEX_TOOL_OUTPUT');
    expect(fixture.requests).toHaveLength(1);
    expect(handle.respondInteraction({ sessionId: request.sessionId, id: request.id,
      choiceID: decision, confirmation: { choiceID: decision } })).toBe(true);
    if (decision === 'accept') {
      await expect.poll(() => fixture.requests.length, { timeout: 15000 }).toBe(2);
      const outputs = fixture.requests[1]!.body.input?.filter(item => item.type === 'function_call_output');
      expect(JSON.stringify(outputs)).toContain('REAL_CODEX_TOOL_OUTPUT');
      await expect.poll(async () => JSON.stringify(await handle!.messages()), { timeout: 15000 }).toContain('REAL_CODEX_TOOL_COMPLETE');
    } else {
      await expect.poll(async () => (await handle!.messages()).some(message => message.stopped === true), { timeout: 15000 }).toBe(true);
      const results = (await handle.messages()).flatMap(message => (message.parts ?? []).flatMap(part => part.type === 'toolCall' ? part.result?.parts ?? [] : []));
      expect(results.length).toBeGreaterThan(0);
      expect(JSON.stringify(results)).toContain('Command declined');
      expect(JSON.stringify(results)).not.toContain('REAL_CODEX_TOOL_OUTPUT');
      expect(fixture.requests).toHaveLength(1);
    }
    expect(interactions).toHaveLength(1);
    expect(fixture.requests.every(request => request.path === '/v1/responses' && request.authorization === undefined)).toBe(true);
  } finally { await handle?.dispose(); await fixture.dispose(); }
}, 45000);
