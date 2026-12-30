import { randomUUID } from 'node:crypto';
import type { InteractionRequestDto, InteractionResponseDto } from '@ashwin-pc/pi-web/harnesses';
import { AcpError, object, text, type RpcId } from './protocol.js';
export interface Permission {
  rpcId: RpcId;
  executionId: string;
  request: InteractionRequestDto;
  choices: Map<string, string>;
  timer?: ReturnType<typeof setTimeout>;
}
export function permission(
  params: unknown,
  rpcId: RpcId,
  sessionId: string,
  nativeId: string,
  executionId: string,
  timeout: number,
): Permission {
  const p = object(params);
  if (
    !p ||
    p.sessionId !== nativeId ||
    !object(p.toolCall) ||
    !Array.isArray(p.options) ||
    p.options.length === 0 ||
    p.options.length > 16
  )
    throw new AcpError('Invalid ACP permission');
  const context = JSON.stringify(p.toolCall, null, 2);
  if (context.length > 65536) throw new AcpError('ACP permission context exceeds reviewed display limit');
  const choices = new Map<string, string>();
  const offered = new Set<string>();
  const request: InteractionRequestDto = {
    id: randomUUID(),
    source: 'approval',
    kind: 'native-permission',
    sessionId,
    payload: {},
    timeout,
    expiresAt: new Date(Date.now() + timeout).toISOString(),
    title: text(object(p.toolCall)!.title ?? 'Native permission', 'permission title', 4096),
    presentation: {
      operation: 'permissions',
      summary: 'Native ACP permission',
      sections: [{ label: 'Native tool request', format: 'json', text: context }],
    },
    choices: [],
  };
  for (const value of p.options) {
    const option = object(value);
    if (
      !option ||
      !['allow_once', 'allow_always', 'reject_once', 'reject_always'].includes(String(option.kind))
    )
      throw new AcpError('Invalid ACP permission option');
    const native = text(option.optionId, 'option id', 512);
    if (offered.has(native)) throw new AcpError('Duplicate ACP permission option');
    offered.add(native);
    const local = randomUUID();
    choices.set(local, native);
    request.choices!.push({
      id: local,
      label: text(option.name, 'option label', 4096),
      meaning: String(option.kind).startsWith('allow') ? 'accept' : 'decline',
      persistence: String(option.kind).endsWith('_always') ? 'durable' : 'request',
    });
  }
  return { rpcId, executionId, request, choices };
}
export function selection(
  control: Permission,
  response: InteractionResponseDto,
  sessionId: string,
  executionId?: string,
): string | false | undefined {
  if (
    response.sessionId !== sessionId ||
    response.id !== control.request.id ||
    executionId !== control.executionId
  )
    return false;
  if (response.cancelled) return undefined;
  if (typeof response.choiceID !== 'string') return false;
  return control.choices.get(response.choiceID) ?? false;
}
