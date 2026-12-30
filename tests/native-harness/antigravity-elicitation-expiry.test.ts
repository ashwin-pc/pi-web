import { expect, it } from 'vitest';
import { elicitation, elicitationAnswer } from '../../examples/pi-web-harnesses/antigravity/elicitation.js';
// Expiry must be authoritative even before the timer callback gets a turn.
it('rejects an answer after expiresAt even when its pending entry still exists', () => {
  const c = elicitation(
    { sessionId: 'native', mode: 'form', requestedSchema: { type: 'object', properties: { answer: { type: 'string' } } } },
    1,
    'web',
    'native',
    'run',
  );
  c.request.expiresAt = new Date(Date.now() - 1).toISOString();
  expect(
    elicitationAnswer(c, { id: c.request.id, sessionId: 'web', answers: { [c.request.questions![0]!.id]: 'late' } }, 'run'),
  ).toBe(false);
});
