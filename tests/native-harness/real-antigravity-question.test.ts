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
// The fixture uses env -i, a fresh isolated profile and a network sandbox with
// a synthetic loopback provider only. Never opt in with a personal profile.
const combinations = [
  { name: 'single choice', multiple: false, multiOtherOnly: false },
  { name: 'multiple questions with multi-select and custom text', multiple: true, multiOtherOnly: false },
  { name: 'multiple questions with text-only multi-select alternative', multiple: true, multiOtherOnly: true },
];
it.skipIf(process.env.PI_WEB_TEST_REAL_ANTIGRAVITY_QUESTION !== '1').each(combinations)('real agy completes $name on the same prompt', async scenario => {
  const args = { questions: [
    { question: 'Which fruit?', options: ['Apple', 'Plum'], is_multi_select: false },
    ...(scenario.multiple ? [
      { question: 'Which colors?', options: ['Red', 'Blue', 'Yellow'], is_multi_select: true },
      { question: 'Which animal?', options: ['Cat', 'Dog'], is_multi_select: false },
    ] : []),
  ] };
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
    const interactions = async () => (await app!.request(`/api/interactions?sessionId=${sessionId}`)).body.interactions;
    await expect.poll(async () => (await interactions()).length, { timeout: 25000 }).toBe(1);
    const question = (await interactions())[0];
    expect(question).toMatchObject({ source: 'clarify', kind: 'question', timeout: 600000 });
    expect(question.questions).toHaveLength(args.questions.length);
    const field = question.questions[0];
    expect(field.label).toBe('Which fruit?');
    expect(field.options.map((option: { label: string }) => option.label)).toEqual(['Apple', 'Plum']);
    expect(requests).toHaveLength(1);
    const active = (await app.request(`/api/state?sessionId=${sessionId}`)).body.activeExecution;
    expect(active).toBeDefined();
    const answers: Record<string, string | string[]> = { [field.id]: field.options[1].id };
    const textAnswers: Record<string, string> = {};
    if (scenario.multiple) {
      const [, colors, animal] = question.questions;
      expect(colors).toMatchObject({ label: 'Which colors?', multiple: true, allowFreeText: true });
      expect(colors.options.map((option: { label: string }) => option.label)).toEqual(['Red', 'Blue', 'Yellow']);
      expect(animal).toMatchObject({ label: 'Which animal?', allowFreeText: true });
      if (!scenario.multiOtherOnly) answers[colors.id] = [colors.options[1].id, colors.options[0].id];
      textAnswers[colors.id] = 'Green';
      textAnswers[animal.id] = 'Otter';
    }
    expect((await app.request('/api/interactions/respond', { sessionId, id: question.id, answers, ...(scenario.multiple ? { textAnswers } : {}) })).status).toBe(200);
    const after = await settled(reply);
    // Leaving the session and returning after an answer must not retire the
    // live connection or turn the question into a second session/prompt.
    const reopened = await app.request('/api/sessions/open', { sessionId });
    expect(reopened.status).toBe(200);
    expect(reopened.body.sessionId).toBe(sessionId);
    expect((await settled(reply)).history.map(m => m.entryId)).toEqual(after.history.map(m => m.entryId));
    expect(after.history.filter(m => m.role === 'user').map(m => m.text)).toEqual(['SYNTHETIC_QUESTION_REQUEST']);
    expect(after.call).toMatchObject({ toolName: 'ask_question', status: 'completed' });
    expect(requests).toHaveLength(2);
    const calls = requests[1]!.flatMap(p => p.functionCall ?? []);
    const responses = requests[1]!.flatMap(p => p.functionResponse ?? []);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ name: 'ask_question', args });
    expect(calls[0]!.id).toBeTruthy();
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({ id: calls[0]!.id, name: 'ask_question' });
    // Assert the actual next provider request, not just ACP schema or UI labels.
    // Native timestamps vary; the complete answer body and its ordering must not.
    const providerResponse = responses[0]!.response as { output: string };
    expect(providerResponse).toEqual({ output: expect.any(String) });
    const [created, completed, ...answerLines] = providerResponse.output.split('\n');
    expect(created).toMatch(/^Created At: \d{4}-\d{2}-\d{2}T/);
    expect(completed).toMatch(/^Completed At: \d{4}-\d{2}-\d{2}T/);
    expect(answerLines).toEqual(scenario.multiple
      ? ['A1: Plum', scenario.multiOtherOnly ? 'A2: Green' : 'A2: Blue, Red, Green', 'A3: Otter']
      : ['A1: Plum']);
    console.info('SYNTHETIC_PROVIDER_QUESTION_RESPONSE', scenario.name, JSON.stringify(answerLines));
  } finally {
    let retired = !app;
    try { await app?.stop(); retired = true; }
    finally { await fixture.dispose({ retainRoot: !retired }); }
  }
}, 90000);
