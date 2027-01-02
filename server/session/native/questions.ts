import type { InteractionQuestionDto, InteractionRequestDto, InteractionResponseDto } from './dto.js';

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const safeKey = (id: string) =>
  typeof id === 'string' && id.length > 0 && id.length <= 512 && !['constructor', '__proto__', 'prototype'].includes(id);

/** The same answer vocabulary is checked in the form, at dispatch, and before
 * native translation. Question text is data, never a grant or an option ID. */
export function validQuestionAnswer(q: InteractionQuestionDto, answer: unknown, other: unknown): boolean {
  const options = q.options;
  const textField = options === undefined;
  if (other !== undefined && (textField || !q.allowFreeText || typeof other !== 'string' || !other.trim())) return false;
  const text = textField ? answer : other;
  if (text !== undefined) {
    if (typeof text !== 'string' || text.length > 65536) return false;
    const length = Array.from(text).length;
    if (length < (q.minLength ?? 0) || length > (q.maxLength ?? 65536)) return false;
  }
  if (textField) return q.required === false || (typeof text === 'string' && !!text.trim());
  if (!Array.isArray(options) || !options.length) return false;
  const ids = new Set(options.map((o) => o.id));
  if (ids.size !== options.length || options.some((o) => !safeKey(o.id))) return false;
  if (answer === undefined) return other !== undefined || q.required === false;
  if (!q.multiple) return other === undefined && typeof answer === 'string' && ids.has(answer);
  if (!Array.isArray(answer) || answer.length < (q.minSelections ?? 1) || answer.length > (q.maxSelections ?? ids.size))
    return false;
  return new Set(answer).size === answer.length && answer.every((id) => typeof id === 'string' && ids.has(id));
}

export function validQuestionResponse(
  request: Pick<InteractionRequestDto, 'id' | 'sessionId' | 'source' | 'questions' | 'expiresAt'>,
  response: InteractionResponseDto,
): boolean {
  if (
    request.source !== 'clarify' ||
    !request.sessionId ||
    !request.id ||
    !record(response) ||
    response.id !== request.id ||
    response.sessionId !== request.sessionId ||
    (request.expiresAt !== undefined && !(Date.parse(request.expiresAt) > Date.now()))
  )
    return false;
  if (response.cancelled === true) return Object.keys(response).every((k) => ['id', 'sessionId', 'cancelled'].includes(k));
  if (Object.keys(response).some((k) => !['id', 'sessionId', 'answers', 'textAnswers'].includes(k))) return false;
  const { answers, textAnswers = {} } = response;
  const { questions } = request;
  if (!record(answers) || !record(textAnswers) || !questions?.length) return false;
  const ids = new Set(questions.map((q) => q.id));
  if (ids.size !== questions.length || [...Object.keys(answers), ...Object.keys(textAnswers)].some((id) => !ids.has(id)))
    return false;
  return questions.every(
    (q) =>
      safeKey(q.id) &&
      validQuestionAnswer(
        q,
        Object.hasOwn(answers, q.id) ? answers[q.id] : undefined,
        Object.hasOwn(textAnswers, q.id) ? textAnswers[q.id] : undefined,
      ),
  );
}
