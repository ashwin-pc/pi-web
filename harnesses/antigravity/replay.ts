import { createHash } from 'node:crypto';
import type { TranscriptMessageDto } from '@ashwin-pc/pi-web/harnesses';
import { AcpError, bounded, object, type Row } from './protocol.js';
import { Projection } from './projection.js';

/** Text schema shared by live eligibility and replay. Images, annotations and
 * unknown content are not verified; chunk boundaries alone are irrelevant. */
export function replayText(update: Row): boolean {
  if (
    !['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk'].includes(
      String(update.sessionUpdate),
    )
  )
    return false;
  if (Object.keys(update).some((key) => !['sessionUpdate', 'content', 'messageId'].includes(key)))
    return false;
  if (
    update.messageId !== undefined &&
    (typeof update.messageId !== 'string' || !update.messageId || update.messageId.length > 512)
  )
    return false;
  const content = object(update.content);
  return (
    !!content &&
    Object.keys(content).every((key) => ['type', 'text'].includes(key)) &&
    content.type === 'text' &&
    typeof content.text === 'string'
  );
}
/** Eligibility is a schema check, not approval or execution authority. */
export function replayableUpdate(update: Row): boolean {
  try {
    bounded(update);
    if (Buffer.byteLength(JSON.stringify(update)) > 1024 * 1024) return false;
    if (replayText(update)) return true;
    if (!['tool_call', 'tool_call_update'].includes(String(update.sessionUpdate))) return false;
    if (
      Object.keys(update).some(
        (k) =>
          ![
            'sessionUpdate',
            'toolCallId',
            'name',
            'args',
            'status',
            'kind',
            'title',
            'locations',
            'rawInput',
            'rawOutput',
            'content',
          ].includes(k),
      )
    )
      return false;
    if (typeof update.toolCallId !== 'string' || !update.toolCallId || update.toolCallId.length > 512)
      return false;
    if (!['read_file', 'run_command'].includes(String(update.name))) return false;
    if (update.kind !== (update.name === 'read_file' ? 'read' : 'execute')) return false;
    if (typeof update.title !== 'string' || !update.title || update.title.length > 4096) return false;
    if (!['pending', 'in_progress', 'completed', 'failed'].includes(String(update.status))) return false;
    if (
      !object(update.rawInput) ||
      !object(update.args) ||
      JSON.stringify(update.args) !== JSON.stringify(update.rawInput)
    )
      return false;
    if (
      update.locations !== undefined &&
      (!Array.isArray(update.locations) ||
        update.locations.length > 128 ||
        update.locations.some((v) => {
          const p = object(v);
          return (
            !p ||
            Object.keys(p).some((k) => k !== 'path') ||
            typeof p.path !== 'string' ||
            p.path.length > 4096
          );
        }))
    )
      return false;
    if (
      update.content !== undefined &&
      (!Array.isArray(update.content) ||
        update.content.length > 64 ||
        update.content.some((v) => {
          const p = object(v),
            c = object(p?.content);
          return (
            !p ||
            Object.keys(p).some((k) => !['type', 'content'].includes(k)) ||
            p.type !== 'content' ||
            !c ||
            Object.keys(c).some((k) => !['type', 'text'].includes(k)) ||
            c.type !== 'text' ||
            typeof c.text !== 'string'
          );
        }))
    )
      return false;
    // Projection validates JSON ownership, scalar types and terminal payload size.
    const p = new Projection();
    p.begin('validation', 'validation');
    p.update({ ...update, sessionUpdate: 'tool_call' }, 'validation');
    return true;
  } catch {
    return false;
  }
}
/** Only verified complete turn boundaries are eligible persisted prefixes. */
export function matchesReplayPrefix(
  messages: readonly TranscriptMessageDto[],
  identity: { harnessId: string; sessionId: string; cwd: string },
  priorWitness: string,
): boolean {
  priorWitness = priorWitness.replace(/^observed:/, '');
  if (!/^v[12]:[0-9a-f]{64}$/.test(priorWitness) || !replayWitness(messages, identity)) return false;
  let work = 0;
  for (let end = messages.length; end >= 2; end -= 2) {
    const prefix = messages.slice(0, end);
    work += Buffer.byteLength(JSON.stringify(prefix));
    if (work > 32 * 1024 * 1024) return false;
    if (replayWitness(prefix, identity) === priorWitness) return true;
  }
  return false;
}
export function replayWitness(
  messages: readonly TranscriptMessageDto[],
  identity: { harnessId: string; sessionId: string; cwd: string },
): string | undefined {
  if (!messages.length || messages.length > 512 || messages.length % 2) return;
  try {
    bounded(messages);
  } catch {
    return;
  }
  if (Buffer.byteLength(JSON.stringify(messages)) > 2 * 1024 * 1024) return;
  let structured = false;
  const ids = new Set<string>();
  const canonical = [];
  for (const [i, message] of messages.entries()) {
    const role = i % 2 === 0 ? 'user' : 'assistant';
    if (message.role !== role || message.isError || message.stopped || message.errorMessage) return;
    // ACP load carries no native terminal. Compare displays independently of
    // whether a successful live terminal was previously witnessed by the host.
    const observed = role === 'assistant' && message.status === undefined && message.stopReason === undefined;
    if (
      !observed &&
      (message.status !== 'completed' || (role === 'assistant' && message.stopReason !== 'end_turn'))
    )
      return;
    const parts: Array<Record<string, unknown>> = [];
    for (const part of message.parts) {
      if (part.type === 'toolCall') {
        if (
          role !== 'assistant' ||
          part.status !== 'completed' ||
          !['read_file', 'run_command'].includes(part.toolName) ||
          !part.toolCallId ||
          part.nativeItemId !== part.toolCallId ||
          ids.has(part.toolCallId) ||
          part.result?.isError
        )
          return;
        if (part.toolCallId.length > 512) return;
        // Captured completed commands expose both raw result details and text
        // output. Do not certify a truncated command as a successful effect.
        if (
          part.toolName === 'run_command' &&
          (!part.result || part.result.details === undefined || !part.result.parts.length)
        )
          return;
        ids.add(part.toolCallId);
        structured = true;
        if (part.result?.parts.some((p) => p.type !== 'text')) return;
        parts.push({
          type: 'toolCall',
          toolCallId: part.toolCallId,
          name: part.toolName,
          args: part.args,
          status: part.status,
          ...(part.result
            ? {
                result: {
                  parts: part.result.parts.map((p) => ({
                    type: p.type,
                    ...('text' in p ? { text: p.text } : {}),
                  })),
                  isError: false,
                  ...(part.result.details !== undefined ? { details: part.result.details } : {}),
                },
              }
            : {}),
        });
        continue;
      }
      if (
        (part.type !== 'text' && part.type !== 'thinking') ||
        typeof part.text !== 'string' ||
        (role === 'user' && part.type !== 'text')
      )
        return;
      const last = parts.at(-1);
      if (last?.type === part.type) last.text = String(last.text) + part.text;
      else parts.push({ type: part.type, text: part.text });
    }
    if (
      !parts.length ||
      !parts.some((p) => p.type === 'toolCall' || (typeof p.text === 'string' && p.text.length))
    )
      return;
    canonical.push({ role, parts });
  }
  const version = structured ? 2 : 1;
  const serialized = JSON.stringify({ version, ...identity, messages: canonical });
  if (Buffer.byteLength(serialized) > 2 * 1024 * 1024) return;
  return `v${version}:` + createHash('sha256').update(serialized).digest('hex');
}
/** Shared assembly only: Projection remains the authority for all content and
 * tool transitions. Each consumer supplies its own, separate admission proof. */
class ReplayStream {
  readonly projection = new Projection();
  private user: string | undefined;
  private assistant = false;
  private turns = 0;
  constructor(
    private eligible: (update: Row) => boolean,
    private terminal: (projection: Projection) => void,
  ) {}
  update(update: Row): void {
    if (!this.eligible(update)) throw new AcpError('Unverified ACP replay content');
    const content = object(update.content);
    if (update.sessionUpdate === 'user_message_chunk') {
      if (this.assistant) {
        this.complete();
        this.assistant = false;
      }
      this.user = (this.user ?? '') + String(content!.text);
      if (this.user.length > 65536) throw new AcpError('ACP replay user limit exceeded');
      return;
    }
    if (!this.assistant) {
      if (!this.user || ++this.turns > 256) throw new AcpError('Incomplete ACP replay order');
      this.projection.begin(`replay:${this.turns}`, this.user);
      this.user = undefined;
      this.assistant = true;
    }
    this.projection.update(update, `replay:${this.turns}`);
  }
  finish(userOnly = false): Projection {
    if (userOnly && this.user) {
      this.projection.begin(`replay:${++this.turns}`, this.user);
      this.user = undefined;
      return this.projection;
    }
    if (this.user !== undefined || !this.assistant) throw new AcpError('Empty or incomplete ACP replay');
    this.complete();
    return this.projection;
  }
  private complete(): void {
    this.projection.finishReplay();
    this.terminal(this.projection);
  }
}
/** Private staging only. Nothing is exposed until load ACK and exact digest
 * comparison. The independent observable probe below cannot satisfy this proof. */
export class ReplayProjection {
  private readonly stream = new ReplayStream(replayableUpdate, (projection) => {
    if (
      !replayWitness(projection.messages.slice(-2), { harnessId: 'replay', sessionId: 'staging', cwd: '/' })
    )
      throw new AcpError('Incomplete or unverified ACP replay turn');
  });
  readonly projection = this.stream.projection;
  update(update: Row): void {
    this.stream.update(update);
  }
  finish(): Projection {
    const projection = this.stream.finish();
    if (!replayWitness(projection.messages, { harnessId: 'replay', sessionId: 'staging', cwd: '/' }))
      throw new AcpError('Incomplete or unverified ACP replay');
    return projection;
  }
}
