import { expect, it } from 'vitest';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { realAntigravityLoopback } from './fixtures/realAntigravityLoopback.js';

type Part = {
  functionCall?: { id?: string; name?: string; args?: unknown };
  functionResponse?: { id?: string; name?: string; response?: unknown };
};
type Message = {
  entryId: string; role: string; text?: string; isError?: boolean;
  content: Array<{ type: string; id?: string; toolName?: string; status?: string }>;
};

// Real adapter and installed CLI; only the model output is scripted.
it.skipIf(process.env.PI_WEB_TEST_REAL_ANTIGRAVITY_QUESTION !== '1')('real agy completes the original pending question once after a deliberate answer', async () => {
  const args = { questions: [{ question: 'Which fruit?', options: ['Apple', 'Plum'], is_multi_select: false }] };
  const reply = 'SYNTHETIC_ANSWER_RECEIVED';
  const requests: Part[][] = [];
  const fixture = await realAntigravityLoopback(process.env.PI_WEB_REAL_ANTIGRAVITY_COMMAND, body => {
    if (!Array.isArray(body.tools) || !body.tools.length) return [{ text: 'SYNTHETIC_WARMUP' }];
    const contents = (body.contents ?? []) as Array<{ parts?: Part[] }>;
    requests.push(contents.flatMap(c => c.parts ?? []));
    return requests.length === 1 ? [{ functionCall: { name: 'ask_question', args } }] : [{ text: reply }];
  });
  let app: Awaited<ReturnType<typeof startAntigravityHostApp>> | undefined;
  try {
    expect(fixture.version()).toBe('1.5.14');
    app = await startAntigravityHostApp(fixture.env);
    const { sessionId, creationRevision } = (await app.request('/api/state')).body;
    const settled = async (expected: string) => {
      const state = async () => (await app!.request(`/api/state?sessionId=${sessionId}`)).body;
      const rows = async () => (await app!.request(`/api/messages?sessionId=${sessionId}`)).body.messages as Message[];
      await expect.poll(async () => (await rows()).at(-1)?.text, { timeout: 25000 }).toContain(expected);
      await expect.poll(async () => (await state()).isStreaming, { timeout: 25000 }).toBe(false);
      expect((await state()).activeExecution).toBeUndefined();
      expect((await app!.request(`/api/interactions?sessionId=${sessionId}`)).body.interactions).toEqual([]);
      const history = await rows();
      expect(history.filter(m => m.isError)).toEqual([]);
      const tools = history.flatMap(m => m.content ?? []).filter(p => p.type === 'toolCall');
      expect(tools).toHaveLength(1);
      return { history, call: tools[0]! };
    };
    expect((await app.request('/api/prompt', { sessionId, message: 'SYNTHETIC_QUESTION_REQUEST', clientMessageId: 'real-question', creationRevision })).status).toBe(200);
    const before = await settled('Which fruit?');
    expect(before.call).toMatchObject({ toolName: 'ask_question', status: 'pending' });
    expect(before.call.id).toBeTruthy();
    const question = before.history.at(-1)!;
    expect(question.entryId).toBeTruthy();
    expect(question.text).toBe('\nWhich fruit?\n- [1] Apple\n- [2] Plum\n');
    expect(requests).toHaveLength(1);
    expect((await app.request('/api/prompt', { sessionId, message: 'Plum', clientMessageId: 'real-answer' })).status).toBe(200);
    const after = await settled(reply);
    expect(after.history.map(m => m.text)).toEqual(['SYNTHETIC_QUESTION_REQUEST', question.text, 'Plum', reply]);
    expect(after.history[1]).toMatchObject({ entryId: question.entryId, content: expect.arrayContaining([expect.objectContaining({ id: before.call.id, status: 'completed' })]) });
    expect(requests).toHaveLength(2);
    const calls = requests[1]!.flatMap(p => p.functionCall ?? []);
    const responses = requests[1]!.flatMap(p => p.functionResponse ?? []);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ name: 'ask_question', args });
    expect(calls[0]!.id).toBeTruthy();
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({ id: calls[0]!.id, name: 'ask_question' });
    expect(JSON.stringify(responses[0]!.response)).toContain('A1: Plum');
  } finally {
    let retired = !app;
    try { await app?.stop(); retired = true; }
    finally { await fixture.dispose({ retainRoot: !retired }); }
  }
}, 90000);
