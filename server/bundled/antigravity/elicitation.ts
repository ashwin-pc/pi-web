import { randomUUID } from 'node:crypto';
import {
  validQuestionResponse,
  type InteractionRequestDto,
  type InteractionQuestionDto,
  type InteractionResponseDto,
} from '@ashwin-pc/pi-web/harnesses';
import { AcpError, object, text, type RpcId } from './protocol.js';
interface Field {
  key: string;
  question: InteractionQuestionDto;
  values: Map<string, string>;
  other?: string;
  type: string;
}
export interface Elicitation {
  rpcId: RpcId;
  executionId: string;
  request: InteractionRequestDto;
  fields: Field[];
  timer?: ReturnType<typeof setTimeout>;
}
function fail(): never {
  throw new AcpError('Unsupported ACP elicitation form', -32602);
}
function keys(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) fail();
}
function bound(value: unknown, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || Number(value) < 0 || Number(value) > max) fail();
  return Number(value);
}
/** Deliberately bounded form subset; never infer executable actions from a question. */
export function elicitation(
  params: unknown,
  rpcId: RpcId,
  sessionId: string,
  nativeId: string,
  executionId: string,
  timeout = 600000,
): Elicitation {
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2147483647) fail();
  const p = object(params);
  if (!p || p.sessionId !== nativeId || p.mode !== 'form') fail();
  keys(p, ['sessionId', 'toolCallId', 'mode', 'message', 'requestedSchema', '_meta']);
  if (p.toolCallId !== undefined) text(p.toolCallId, 'elicitation tool id', 512);
  const schema = object(p.requestedSchema);
  if (!schema || schema.type !== 'object') fail();
  keys(schema, ['type', 'properties', 'required', 'additionalProperties', '$schema', 'title', 'description']);
  if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) fail();
  const props = object(schema.properties);
  if (
    !props ||
    Object.keys(props).length === 0 ||
    Object.keys(props).length > 64 ||
    JSON.stringify(schema).length > 65536
  )
    fail();
  const required = schema.required ?? [];
  if (
    !Array.isArray(required) ||
    required.some((key) => typeof key !== 'string' || !Object.hasOwn(props, key)) ||
    new Set(required).size !== required.length
  )
    fail();
  const folded = new Set<string>();
  for (const [key, value] of Object.entries(props)) {
    const prop = object(value),
      other = object(props[`${key}_other`]);
    if (
      /^q\d+$/.test(key) &&
      prop &&
      (prop.oneOf !== undefined || prop.enum !== undefined || prop.type === 'array') &&
      other?.type === 'string' &&
      other.title === 'Other'
    )
      folded.add(`${key}_other`);
  }
  const fields: Field[] = [];
  for (const [key, value] of Object.entries(props)) {
    if (folded.has(key)) continue;
    const prop = object(value);
    if (!prop) fail();
    keys(prop, [
      'type',
      'title',
      'description',
      ...(prop.type === 'array'
        ? ['items', 'minItems', 'maxItems']
        : prop.type === 'string'
          ? ['enum', 'oneOf', 'minLength', 'maxLength']
          : []),
    ]);
    if (prop.enum !== undefined && prop.oneOf !== undefined) fail();
    const question: InteractionQuestionDto = {
      id: randomUUID(),
      label: text(prop.title ?? key, 'question label', 4096),
      required: required.includes(key),
    };
    if (prop.description !== undefined)
      question.description = text(prop.description, 'question description', 8192);
    const field: Field = { key, question, values: new Map(), type: String(prop.type) };
    const minLength = bound(prop.minLength, 65536),
      maxLength = bound(prop.maxLength, 65536);
    if ((minLength ?? 0) > (maxLength ?? 65536)) fail();
    let simpleEnum = prop.enum !== undefined;
    let options: unknown = prop.oneOf !== undefined ? prop.oneOf : prop.enum;
    if (prop.type === 'array') {
      const items = object(prop.items);
      if (!items) fail();
      keys(items, ['type', 'enum', 'anyOf']);
      if (
        (items.type !== undefined && items.type !== 'string') ||
        (items.enum !== undefined && items.anyOf !== undefined)
      )
        fail();
      simpleEnum = items.enum !== undefined;
      options = simpleEnum ? items.enum : items.anyOf;
      question.multiple = true;
      question.minSelections = bound(prop.minItems, 64) ?? 0;
      question.maxSelections = bound(prop.maxItems, 64);
      if (question.maxSelections === 0 || (question.minSelections ?? 0) > (question.maxSelections ?? 64))
        fail();
    } else if (prop.type !== 'string' && prop.type !== 'boolean') fail();
    if (prop.type === 'boolean')
      options = [
        { const: 'true', title: 'Yes' },
        { const: 'false', title: 'No' },
      ];
    if (options !== undefined) {
      if (!Array.isArray(options) || options.length === 0 || options.length > 64) fail();
      question.options = [];
      const seen = new Set<string>();
      for (const option of options) {
        const entry = object(option);
        if (simpleEnum ? typeof option !== 'string' : !entry) fail();
        if (entry) keys(entry, ['const', 'title', 'description']);
        const native = typeof option === 'string' ? option : entry?.const;
        if (typeof native !== 'string' || native.length > 8192 || seen.has(native)) fail();
        // Constraints apply to the native string, not the opaque browser ID
        // or the display label. Don't advertise an invalid alternative.
        const length = Array.from(native).length;
        if (length < (minLength ?? 0) || length > (maxLength ?? 65536)) fail();
        seen.add(native);
        const id = randomUUID();
        field.values.set(id, native);
        question.options.push({
          id,
          label: text(entry?.title ?? native, 'option label', 4096),
          ...(entry?.description === undefined
            ? {}
            : { description: text(entry.description, 'option description', 8192) }),
        });
      }
      if ((question.minSelections ?? 0) > question.options.length) fail();
    } else if (prop.type === 'array') fail();
    if (!question.options) {
      question.minLength = minLength;
      question.maxLength = maxLength;
    }
    if (folded.has(`${key}_other`)) {
      const other = object(props[`${key}_other`])!;
      keys(other, ['type', 'title', 'description', 'minLength', 'maxLength']);
      // A required companion cannot be represented as an optional alternative.
      if (required.includes(`${key}_other`)) fail();
      field.other = `${key}_other`;
      question.allowFreeText = true;
      question.minLength = bound(other.minLength, 65536);
      question.maxLength = bound(other.maxLength, 65536);
      if ((question.minLength ?? 0) > (question.maxLength ?? 65536)) fail();
    }
    fields.push(field);
  }
  if (fields.length === 0 || fields.length > 32) fail();
  return {
    rpcId,
    executionId,
    fields,
    request: {
      id: randomUUID(),
      sessionId,
      source: 'clarify',
      kind: 'question',
      // The panel already supplies a heading; retain actual agent context only.
      title:
        p.message === undefined ||
        p.message === 'The agent has a question.' ||
        p.message === 'A question from the agent' ||
        p.message === `The agent has ${fields.length} questions.`
          ? undefined
          : text(p.message, 'elicitation message', 8192),
      payload: {},
      questions: fields.map((f) => f.question),
      timeout,
      expiresAt: new Date(Date.now() + timeout).toISOString(),
    },
  };
}
export function elicitationAnswer(
  control: Elicitation,
  response: InteractionResponseDto,
  executionId?: string,
): { action: 'accept'; content: Record<string, string | string[] | boolean> } | { action: 'cancel' } | false {
  if (executionId !== control.executionId || !validQuestionResponse(control.request, response)) return false;
  if (response.cancelled) return { action: 'cancel' };
  const content: Record<string, string | string[] | boolean> = Object.create(null);
  for (const field of control.fields) {
    const answer = response.answers?.[field.question.id],
      custom = response.textAnswers?.[field.question.id];
    if (custom !== undefined) {
      if (!field.other) return false;
      content[field.other] = custom;
    }
    if (answer === undefined) continue;
    if (field.values.size) {
      const selected = Array.isArray(answer) ? answer : [answer];
      const values = selected.map((id) => field.values.get(id));
      if (values.some((value) => value === undefined)) return false;
      content[field.key] =
        field.type === 'boolean'
          ? values[0] === 'true'
          : field.question.multiple
            ? (values as string[])
            : values[0]!;
    } else if (typeof answer === 'string') content[field.key] = answer;
    else return false;
  }
  return { action: 'accept', content };
}
