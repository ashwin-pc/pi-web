import { randomUUID } from 'node:crypto';
import type { InteractionQuestionDto, InteractionResponseDto } from '@ashwin-pc/pi-web/harnesses';
import { object, type NativeObject, type NativeRequest } from './transport.js';

export interface CodexQuestionForm {
  blocking: boolean;
  questions: InteractionQuestionDto[];
  encode(response: InteractionResponseDto): NativeObject;
}
const keys = (value: NativeObject, allowed: string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 16_384;

/** Translate only the pinned 0.166 request_user_input form. Native IDs and labels
 * remain server-side; the browser cannot manufacture an option or permission. */
export function codexQuestions(request: NativeRequest): CodexQuestionForm | undefined {
  if (request.method !== 'item/tool/requestUserInput') return;
  const params = object(request.params);
  if (
    !params ||
    !keys(params, ['threadId', 'turnId', 'itemId', 'isBlocking', 'questions', 'autoResolutionMs']) ||
    !text(params.threadId) ||
    !text(params.turnId) ||
    !text(params.itemId) ||
    typeof params.isBlocking !== 'boolean' ||
    (params.autoResolutionMs != null &&
      (!Number.isSafeInteger(params.autoResolutionMs) || Number(params.autoResolutionMs) < 0)) ||
    !Array.isArray(params.questions) ||
    !params.questions.length ||
    params.questions.length > 100
  )
    return;
  const questions: InteractionQuestionDto[] = [];
  const mappings: { localId: string; nativeId: string; options: Map<string, string> }[] = [];
  const nativeIds = new Set<string>();
  for (const entry of params.questions) {
    const q = object(entry);
    if (
      !q ||
      !keys(q, ['id', 'header', 'question', 'isOther', 'isSecret', 'options']) ||
      !text(q.id) ||
      !text(q.header) ||
      !text(q.question) ||
      nativeIds.has(q.id) ||
      (q.isSecret !== undefined && q.isSecret !== false) ||
      (q.isOther !== undefined && typeof q.isOther !== 'boolean')
    )
      return;
    nativeIds.add(q.id);
    if (q.options != null && (!Array.isArray(q.options) || !q.options.length || q.options.length > 100))
      return;
    const options: { id: string; label: string; description: string }[] = [];
    const labels = new Set<string>();
    for (const entry of (q.options ?? []) as unknown[]) {
      const option = object(entry);
      if (
        !option ||
        !keys(option, ['label', 'description']) ||
        !text(option.label) ||
        typeof option.description !== 'string' ||
        option.description.length > 16_384 ||
        labels.has(option.label)
      )
        return;
      labels.add(option.label);
      options.push({ id: randomUUID(), label: option.label, description: option.description });
    }
    const id = randomUUID();
    questions.push({
      id,
      label: q.header,
      description: q.question,
      required: true,
      ...(options.length
        ? { options, multiple: false, allowFreeText: q.isOther === true }
        : { allowFreeText: true }),
    });
    mappings.push({
      localId: id,
      nativeId: q.id,
      options: new Map(options.map((option) => [option.id, option.label])),
    });
  }
  return {
    questions,
    blocking: params.isBlocking,
    encode(response) {
      const answers = response.answers!;
      return {
        answers: Object.fromEntries(
          mappings.map((mapping) => {
            const value = answers[mapping.localId];
            const selected = Array.isArray(value) ? value[0] : value;
            const answer =
              response.textAnswers?.[mapping.localId] ??
              (mapping.options.size ? mapping.options.get(selected!)! : selected!);
            return [mapping.nativeId, { answers: [answer] }];
          }),
        ),
      };
    },
  };
}
