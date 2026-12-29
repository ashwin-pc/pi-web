import { describe, expect, it } from 'vitest';
import { validQuestionResponse } from '../server/harnesses/index.js';
import type { InteractionRequestDto, InteractionResponseDto } from '../server/session/native/dto.js';

const request: InteractionRequestDto = {
  sessionId: 'session',
  id: 'request',
  source: 'clarify',
  kind: 'question',
  payload: {},
  timeout: 1000,
  questions: [
    {
      id: 'q1',
      label: 'Choose one',
      options: [
        { id: '1', label: 'Red' },
        { id: '2', label: 'Blue' },
      ],
      allowFreeText: true,
    },
    {
      id: 'q2',
      label: 'Choose several',
      multiple: true,
      minSelections: 1,
      maxSelections: 2,
      options: ['a', 'b', 'c'].map((id) => ({ id, label: id })),
    },
    { id: 'q3', label: 'Notes', required: false, maxLength: 5 },
  ],
};
const identity = { id: 'request', sessionId: 'session' };
const response = { ...identity, answers: { q1: '2', q2: ['b', 'a'] } };
describe('structured interaction answers', () => {
  it('keeps explicit free text separate from opaque option IDs', () => {
    expect(validQuestionResponse(request, response)).toBe(true);
    expect(validQuestionResponse(request, { ...identity, answers: { q2: ['b'], q3: '' }, textAnswers: { q1: '2' } })).toBe(
      true,
    );
    expect(validQuestionResponse(request, { ...identity, cancelled: true })).toBe(true);
  });
  it.each([
    { sessionId: 'foreign' },
    { id: 'stale' },
    { choiceID: 'allow' },
    { confirmed: true },
    { cancelled: true },
    { answers: { q2: ['a'] } },
    { answers: { q1: 'Blue', q2: ['a'] } },
    { answers: { q1: ['1'], q2: ['b'] } },
    { answers: { q1: '1', q2: ['b', 'b'] } },
    { answers: { q1: '1', q2: ['a', 'b', 'c'] } },
    { answers: { q1: '1', q2: [] } },
    { answers: { q1: '1', q2: 'a' } },
    { answers: { ...response.answers, q3: 'abcdef' } },
    { answers: { ...response.answers, q4: 'other' } },
    { textAnswers: { q1: 'also blue' } },
    { textAnswers: { q2: 'not offered' } },
    { textAnswers: { q3: 'x' } },
    { textAnswers: { q4: 'unexpected' } },
    { answers: JSON.parse('{"q1":"1","q2":["a"],"__proto__":"bad"}') },
    { answers: null },
    { answers: [] },
  ])('rejects malformed, stale, or mixed answer %j', (invalid) => {
    expect(validQuestionResponse(request, { ...response, ...invalid } as InteractionResponseDto)).toBe(false);
  });
  it('does not accept an answer for an approval, expired form, or ambiguous form', () => {
    expect(validQuestionResponse({ ...request, source: 'approval' }, response)).toBe(false);
    expect(validQuestionResponse({ ...request, expiresAt: '2000-01-01T00:00:00Z' }, response)).toBe(false);
    expect(validQuestionResponse({ ...request, questions: [...request.questions!, request.questions![0]!] }, response)).toBe(
      false,
    );
  });
});
