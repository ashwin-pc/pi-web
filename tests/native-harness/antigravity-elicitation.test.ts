import { expect, it } from 'vitest';
import { elicitation, elicitationAnswer } from '../../examples/pi-web-harnesses/antigravity/elicitation.js';
const schema = {
  type: 'object',
  properties: {
    q1: {
      type: 'string',
      title: 'Which fruit?',
      oneOf: [
        { const: '1', title: 'Apple' },
        { const: '2', title: 'Plum' },
      ],
    },
    q1_other: { type: 'string', title: 'Other', description: 'Optional free-form answer to: Which fruit?' },
    q2: {
      type: 'array',
      title: 'Colors',
      items: {
        anyOf: [
          { const: 'r', title: 'Red' },
          { const: 'b', title: 'Blue' },
        ],
      },
      minItems: 1,
      maxItems: 2,
    },
  },
  required: ['q1', 'q2'],
};
function form(requestedSchema: unknown = schema, message = 'Questions') {
  return elicitation(
    { sessionId: 'native', toolCallId: 'tool', mode: 'form', message, requestedSchema },
    'rpc',
    'web',
    'native',
    'execution',
  );
}
it('omits redundant agent headings but retains the actual question context', () => {
  for (const message of ['The agent has a question.', 'A question from the agent', 'The agent has 2 questions.']) {
    expect(form(schema, message).request.title).toBeUndefined();
  }
  const context = 'The agent has 2 questions. Pick a route before setting out.';
  expect(form(schema, context).request.title).toBe(context);
});
it('maps real qN/qN_other labels and order to opaque local IDs and returns native values on the same RPC', () => {
  const c = form(),
    [fruit, color] = c.request.questions!;
  expect(c.rpcId).toBe('rpc');
  expect(c.request).toMatchObject({ source: 'clarify', kind: 'question', sessionId: 'web', timeout: 600000 });
  expect(Date.parse(c.request.expiresAt!)).toBeGreaterThan(Date.now() + 590000);
  expect(c.request.questions!.map((q) => q.label)).toEqual(['Which fruit?', 'Colors']);
  expect(fruit!.id).not.toBe('q1');
  expect(fruit!.options!.map((o) => o.label)).toEqual(['Apple', 'Plum']);
  expect(fruit!.allowFreeText).toBe(true);
  expect(
    elicitationAnswer(
      c,
      {
        id: c.request.id,
        sessionId: 'web',
        answers: { [fruit!.id]: fruit!.options![1]!.id, [color!.id]: color!.options!.map((o) => o.id) },
      },
      'execution',
    ),
  ).toEqual({ action: 'accept', content: { q1: '2', q2: ['r', 'b'] } });
});
it('puts custom text only in companion and preserves ordered multi-select values', () => {
  const c = form(),
    [fruit, color] = c.request.questions!;
  expect(
    elicitationAnswer(
      c,
      {
        id: c.request.id,
        sessionId: 'web',
        answers: { [color!.id]: [color!.options![1]!.id] },
        textAnswers: { [fruit!.id]: 'Pear' },
      },
      'execution',
    ),
  ).toEqual({ action: 'accept', content: { q1_other: 'Pear', q2: ['b'] } });
});
it('folds multi-select companions and supports text alongside selections', () => {
  const c = form({
    type: 'object',
    properties: {
      q1: { type: 'array', title: 'Colors', items: { type: 'string', enum: ['r', 'b'] } },
      q1_other: { type: 'string', title: 'Other' },
    },
  });
  const q = c.request.questions![0]!;
  expect(
    elicitationAnswer(
      c,
      { id: c.request.id, sessionId: 'web', answers: { [q.id]: [q.options![0]!.id] }, textAnswers: { [q.id]: 'green' } },
      'execution',
    ),
  ).toEqual({ action: 'accept', content: { q1: ['r'], q1_other: 'green' } });
});
it.each([
  'foreign-session',
  'foreign-request',
  'foreign-option',
  'unknown-field',
  'stale-execution',
  'missing-required',
  'too-many',
  'single-custom-and-choice',
])('rejects %s without converting it', (kind) => {
  const c = form(),
    [fruit, color] = c.request.questions!;
  const response = {
    id: c.request.id,
    sessionId: 'web',
    answers: { [fruit!.id]: fruit!.options![0]!.id, [color!.id]: [color!.options![0]!.id] },
    textAnswers: {} as Record<string, string>,
  };
  if (kind === 'foreign-session') response.sessionId = 'other';
  if (kind === 'foreign-request') response.id = 'other';
  if (kind === 'foreign-option') response.answers[fruit!.id] = '2';
  if (kind === 'unknown-field') response.answers.extra = 'x';
  if (kind === 'missing-required') delete response.answers[fruit!.id];
  if (kind === 'too-many') response.answers[color!.id] = ['x', 'y', 'z'];
  if (kind === 'single-custom-and-choice') response.textAnswers[fruit!.id] = 'Pear';
  expect(elicitationAnswer(c, response, kind === 'stale-execution' ? 'other' : 'execution')).toBe(false);
});
it('cancels explicitly and treats optional empty forms as schema allows', () => {
  const c = form();
  expect(elicitationAnswer(c, { id: c.request.id, sessionId: 'web', cancelled: true }, 'execution')).toEqual({
    action: 'cancel',
  });
});
it.each([
  { type: 'object', properties: { x: { type: 'object' } } },
  { type: 'object', properties: { x: { type: 'string', pattern: '.*' } } },
  { type: 'object', properties: { x: { type: 'string', default: 'automatic' } } },
  { type: 'object', properties: { x: { type: 'string', minItems: 2 } } },
  { type: 'object', properties: { x: { type: 'array', items: { type: 'string', enum: ['x'] }, minLength: 2 } } },
  { type: 'object', properties: { x: { type: 'array', items: { type: 'string', enum: ['x'] }, minItems: 2 } } },
  { type: 'object', properties: { x: { type: 'string', enum: ['x', 'x'] } } },
  { type: 'object', properties: { x: { type: 'string' } }, required: ['foreign'] },
  { type: 'object', properties: { x: { type: 'string' } }, additionalProperties: true },
  { type: 'object', properties: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [i, { type: 'string' }])) },
])('fails closed for unsupported or unbounded schema %#', (s) => expect(() => form(s)).toThrow());
it.each([
  { type: 'string', enum: ['a', 'long'], minLength: 2 },
  { type: 'string', oneOf: [{ const: 'long', title: 'L' }], maxLength: 2 },
  { type: 'string', oneOf: ['a', 'b'] },
  { type: 'array', items: { enum: [{ const: 'a', title: 'A' }] } },
])('refuses options that cannot satisfy native schema constraints %#', (x) => {
  expect(() => form({ type: 'object', properties: { x } })).toThrow();
});
it('supports bounded plain text and boolean without exposing native keys', () => {
  const c = form({
    type: 'object',
    properties: { text: { type: 'string', minLength: 2, maxLength: 4 }, ok: { type: 'boolean' } },
    required: ['text', 'ok'],
  });
  const [t, b] = c.request.questions!;
  expect(
    elicitationAnswer(
      c,
      { id: c.request.id, sessionId: 'web', answers: { [t!.id]: 'yes', [b!.id]: b!.options![1]!.id } },
      'execution',
    ),
  ).toEqual({ action: 'accept', content: { text: 'yes', ok: false } });
  expect(
    elicitationAnswer(
      c,
      { id: c.request.id, sessionId: 'web', answers: { [t!.id]: 'longer', [b!.id]: b!.options![1]!.id } },
      'execution',
    ),
  ).toBe(false);
});
