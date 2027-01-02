import { expect, it } from 'vitest';
import { realCodexFixture } from './real-codex-fixture.js';

const command = process.env.PI_WEB_REAL_CODEX_COMMAND;
// This experimental tool is not enabled by the adapter. Only the isolated
// test profile enables it; model traffic goes to the local scripted endpoint.
it.skipIf(process.env.PI_WEB_TEST_REAL_CODEX !== '1' || !command)(
  'real Codex 0.166 answers request_user_input on the same native turn',
  async () => {
    const fixture = await realCodexFixture(command!, { approvalPolicy: 'on-request', scriptedQuestion: true });
    let handle: Awaited<ReturnType<typeof fixture.adapter.create>> | undefined;
    try {
      handle = await fixture.adapter.create({ cwd: fixture.work });
      await handle.prompt({
        executionId: 'local-question',
        mode: 'prompt',
        message: 'Help me draw a map.',
        attachments: [],
      });
      await expect.poll(() => handle!.state().pendingInteractions.length, { timeout: 15000 }).toBe(1);
      const [request] = handle.state().pendingInteractions;
      expect(request).toMatchObject({ kind: 'question', source: 'clarify' });
      expect(fixture.requests).toHaveLength(1);
      const [question] = request!.questions!;
      expect(question!.options!.map((o) => o.label)).toEqual(['Minimal', 'Topographic']);
      const answer = {
        id: request!.id,
        sessionId: request!.sessionId,
        answers: { [question!.id]: question!.options![1]!.id },
      };
      expect(handle.respondInteraction(answer)).toBe(true);
      expect(handle.respondInteraction(answer)).toBe(false);
      await expect.poll(() => handle!.state().phase, { timeout: 15000 }).toBe('idle');
      expect(handle.state().pendingInteractions).toEqual([]);
      expect(fixture.requests).toHaveLength(2);
      expect(
        fixture.requests.every((request) => request.path === '/v1/responses' && request.authorization === undefined),
      ).toBe(true);
      const result = fixture.requests[1]!.body.input!.find((item) => item.type === 'function_call_output');
      expect(result?.call_id).toBe('call_fixture');
      expect(JSON.parse(String(result?.output))).toEqual({ answers: { map: { answers: ['Topographic'] } } });
      expect((await handle.messages()).filter((m) => m.role === 'user')).toHaveLength(1);
    } finally {
      await handle?.dispose();
      await fixture.dispose();
    }
  },
  45000,
);
