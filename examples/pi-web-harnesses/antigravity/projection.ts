import { randomUUID } from 'node:crypto';
import type { JsonValue, TranscriptMessageDto, MessagePartDto, ToolCallPartDto, TextPartDto, ThinkingPartDto } from '@ashwin-pc/pi-web/harnesses';
import { AcpError, bounded, object, text, type Row } from './protocol.js';

const messageBytes = 1024 * 1024;
// Inside, not in addition to, the 1MiB ceiling. A 256-byte reason could take
// 1536 JSON bytes if every byte needed a six-byte escape; 512 more cover fixed
// field names/error/status/revision growth. Accepted reasons are stricter enums.
// Exact metadata delta AND the final candidate are checked before commit.
const terminalReserve = 2048;
const terminalReasons = new Set(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled', 'transport_failure']);
type ToolChange = { id: string; value: ToolCallPartDto };
type Commit = { previous?: TranscriptMessageDto; active: boolean; terminal: boolean; resetTools?: boolean; tool?: ToolChange };

/** Own native JSON fields without retaining mutable peer/caller objects. Only
 * changed raw fields are copied; unchanged canonical parts remain shared. */
function ownedJson(value: unknown): JsonValue {
  bounded(value);
  const copy = (input: unknown): JsonValue => {
    if (input === null || typeof input === 'string' || typeof input === 'boolean') return input;
    if (typeof input === 'number' && Number.isFinite(input)) return input;
    if (Array.isArray(input)) return input.map(copy);
    const row = object(input);
    if (row && (Object.getPrototypeOf(row) === Object.prototype || Object.getPrototypeOf(row) === null)) {
      return Object.fromEntries(Object.entries(row).map(([key, child]) => [key, copy(child)]));
    }
    throw new AcpError('Invalid ACP tool JSON');
  };
  return copy(value);
}

/** Local rendering keys are NOT native anchors. ACP1 attribution assumes all
 * updates precede the correlated prompt terminal (untagged late A during B is
 * indistinguishable from B). No paths or remote resources are read here. */
export class Projection {
  readonly messages: TranscriptMessageDto[] = [];
  private tools = new Map<string, ToolCallPartDto>();
  private current?: TranscriptMessageDto;
  private scope = randomUUID();
  private sequence = 0;

  validateAdmission(): void {
    if (this.messages.length >= 512 || Buffer.byteLength(JSON.stringify(this.messages)) > 2 * messageBytes) {
      throw new AcpError('ACP live transcript limit reached');
    }
  }

  /** The single authority point for text, tools, initial messages and terminals.
   * All candidate data and revisions are staged; no canonical mutation precedes
   * the complete serialized-byte check. No whole-message deep clone is needed. */
  private commit(candidate: TranscriptMessageDto, change: Commit): TranscriptMessageDto {
    const sequence = this.sequence + 1;
    if (!Number.isSafeInteger(sequence)) throw new AcpError('ACP local revision limit reached');
    const staged = { ...candidate, hostRevision: { scope: this.scope, sequence } };
    if (change.terminal && change.previous) {
      const header = (message: TranscriptMessageDto) => ({ status: message.status, stopped: message.stopped, stopReason: message.stopReason, errorMessage: message.errorMessage, hostRevision: message.hostRevision });
      let delta = Buffer.byteLength(JSON.stringify(header(staged))) - Buffer.byteLength(JSON.stringify(header(change.previous)));
      // Produced streaming text/thought statuses have equal encoded lengths;
      // account exactly anyway, including a missing status if ever encountered.
      for (let i = 0; i < staged.parts.length; i++) {
        const part = staged.parts[i]; const before = change.previous.parts[i];
        if ((part?.type === 'text' || part?.type === 'thinking') && (before?.type === 'text' || before?.type === 'thinking')) {
          delta += Buffer.byteLength(JSON.stringify({ status: part.status })) - Buffer.byteLength(JSON.stringify({ status: before.status }));
        }
      }
      if (delta > terminalReserve) throw new AcpError('ACP terminal metadata limit exceeded');
    }
    const limit = change.terminal ? messageBytes : messageBytes - terminalReserve;
    if (Buffer.byteLength(JSON.stringify(staged)) > limit) throw new AcpError('ACP message limit exceeded');
    const index = change.previous ? this.messages.indexOf(change.previous) : -1;
    if (change.previous && index < 0) throw new AcpError('Detached ACP message');

    // Everything below is synchronous assignment of already-owned validated data.
    if (index < 0) this.messages.push(staged); else this.messages[index] = staged;
    if (change.resetTools) this.tools.clear();
    if (change.tool) this.tools.set(change.tool.id, change.tool.value);
    this.current = change.active ? staged : undefined;
    this.sequence = sequence;
    return staged;
  }

  begin(executionId: string, prompt: string, clientMessageId?: string): TranscriptMessageDto {
    this.validateAdmission();
    const candidate: TranscriptMessageDto = {
      role: 'user', id: `local:${this.scope}:${this.sequence + 1}`, executionId,
      text: prompt, parts: [{ type: 'text', id: 'text', text: prompt }],
      status: 'completed', clientMessageId,
    };
    return this.commit(candidate, { active: false, terminal: true, resetTools: true });
  }

  update(update: Row, executionId: string): TranscriptMessageDto | undefined {
    const kind = text(update.sessionUpdate, 'update kind', 128);
    if (['available_commands_update', 'usage_update', 'session_info_update', 'current_mode_update', 'config_option_update'].includes(kind)) return;
    const previous = this.current;
    const candidate: TranscriptMessageDto = previous ? { ...previous, parts: [...previous.parts] } : {
      role: 'assistant', isError: false, id: `local:${this.scope}:${this.sequence + 1}`,
      executionId, parts: [], text: '', status: 'streaming',
    };
    let tool: ToolChange | undefined;
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const content = object(update.content);
      if (!content || content.type !== 'text' || typeof content.text !== 'string') throw new AcpError('Unsupported ACP message content');
      const type = kind === 'agent_thought_chunk' ? 'thinking' : 'text';
      const oldPart = candidate.parts.at(-1);
      let append = false;
      let part: TextPartDto | ThinkingPartDto;
      if (oldPart && (oldPart.type === 'text' || oldPart.type === 'thinking') && oldPart.type === type) {
        part = { ...oldPart }; append = true;
      } else part = { id: `local-part:${candidate.parts.length}`, type, text: '', status: 'streaming' };
      if (update.messageId !== undefined) part.nativeItemId = text(update.messageId, 'message id', 512);
      part.text += content.text;
      if (append) candidate.parts[candidate.parts.length - 1] = part; else candidate.parts.push(part);
      if (type === 'text') candidate.text = (candidate.text ?? '') + content.text;
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      tool = this.stageTool(update, kind, candidate);
    } else throw new AcpError('Unsupported ACP execution update');
    return this.commit(candidate, { previous, active: true, terminal: false, tool });
  }

  private stageTool(update: Row, kind: string, candidate: TranscriptMessageDto): ToolChange {
    const id = text(update.toolCallId, 'tool id', 512);
    const previous = this.tools.get(id);
    // Only the modified tool shell/result flag is copied. Its args, existing
    // content and presentation are immutable owned values until replaced.
    let tool: ToolCallPartDto | undefined = previous ? {
      ...previous, ...(previous.result ? { result: { ...previous.result } } : {}),
    } : undefined;
    if (kind === 'tool_call') {
      if (tool || this.tools.size >= 128) throw new AcpError('Duplicate or excess ACP tool');
      tool = { type: 'toolCall', id: `local-tool:${this.tools.size}`, nativeItemId: id,
        toolCallId: id, toolName: text(update.name ?? update.title, 'tool name', 4096), args: {}, status: 'pending' };
    }
    if (!tool) throw new AcpError('ACP tool update before creation');
    if (update.name !== undefined || update.title !== undefined) tool.toolName = text(update.name ?? update.title, 'tool name', 4096);
    if (update.args !== undefined && update.rawInput !== undefined && JSON.stringify(update.args) !== JSON.stringify(update.rawInput)) throw new AcpError('Conflicting ACP tool arguments');
    if (update.rawInput !== undefined || update.args !== undefined) tool.args = ownedJson(update.rawInput !== undefined ? update.rawInput : update.args);
    if (update.rawOutput !== undefined) tool.result = { parts: tool.result?.parts ?? [], isError: tool.status === 'error', details: ownedJson(update.rawOutput) };
    if (update.status !== undefined) {
      switch (update.status) {
        case 'pending': tool.status = 'pending'; break;
        case 'in_progress': tool.status = 'running'; break;
        case 'completed': tool.status = 'completed'; break;
        case 'failed': tool.status = 'error'; break;
        default: throw new AcpError('Invalid ACP tool status');
      }
    }
    if (update.content !== undefined) {
      if (!Array.isArray(update.content) || update.content.length > 64) throw new AcpError('Invalid ACP tool content');
      const parts: Array<Extract<MessagePartDto, { type: 'text' | 'image' }>> = [];
      const diffs: Array<{ path: string; oldText: string | null; newText: string }> = [];
      for (const [i, value] of update.content.entries()) {
        const content = object(value);
        if (content?.type === 'content') {
          const block = object(content.content);
          if (block?.type === 'text' && typeof block.text === 'string') parts.push({ id: `result:${i}`, type: 'text', text: block.text });
          else if (block?.type === 'image' && typeof block.data === 'string' && block.data.length > 0 && block.data.length <= 131072 && block.data.length % 4 === 0 && ['image/png', 'image/jpeg', 'image/webp'].includes(String(block.mimeType)) && /^[A-Za-z0-9+/]*={0,2}$/.test(block.data)) {
            parts.push({ id: `result:${i}`, type: 'image', data: block.data, mediaType: String(block.mimeType) });
          } else throw new AcpError('Unsupported ACP tool block');
        } else if (content?.type === 'diff' && typeof content.path === 'string' && (content.oldText === null || typeof content.oldText === 'string') && typeof content.newText === 'string') {
          parts.push({ id: `result:${i}`, type: 'text', text: `${content.path}\n---\n${content.oldText ?? ''}\n+++\n${content.newText}` });
          diffs.push({ path: content.path, oldText: content.oldText, newText: content.newText });
        } else throw new AcpError('Unsupported ACP tool content');
      }
      tool.presentation = diffs.length === 1 ? { kind: 'edit-diff', result: diffs[0]! } : undefined;
      tool.result = { parts, isError: tool.status === 'error', ...(tool.result?.details !== undefined ? { details: tool.result.details } : {}) };
    }
    if (tool.result) tool.result.isError = tool.status === 'error';
    if (previous) {
      const index = candidate.parts.indexOf(previous);
      if (index < 0) throw new AcpError('Detached ACP tool');
      candidate.parts[index] = tool;
    } else candidate.parts.push(tool);
    return { id, value: tool };
  }

  finish(reason: string): TranscriptMessageDto | undefined {
    if (typeof reason !== 'string' || Buffer.byteLength(reason) > 256 || !terminalReasons.has(reason)) throw new AcpError('Invalid ACP terminal metadata');
    return this.finalize(reason);
  }

  /** The end of an ACP replay segment is not evidence of end_turn. */
  finishReplay() {
    if (this.hasUnfinishedTools()) throw new AcpError('Incomplete ACP replay tool');
    return this.finalize();
  }

  private finalize(reason?: string): TranscriptMessageDto | undefined {
    const previous = this.current;
    if (!previous && reason !== 'cancelled') return;
    const truncated = this.hasUnfinishedTools();
    const candidate: TranscriptMessageDto = {
      ...(previous ?? { role: 'assistant' as const, isError: false, id: `local:${this.scope}:${this.sequence + 1}`, parts: [], text: '', executionId: this.messages.at(-1)?.executionId }), stopReason: reason,
      ...(reason === 'cancelled' ? { stopped: true } : {}),
      status: reason === undefined ? undefined : reason === 'cancelled' ? 'interrupted' : reason === 'end_turn' && !truncated ? 'completed' : 'error',
      ...(truncated && reason !== 'cancelled' ? { errorMessage: 'Native turn ended with unfinished tools' } : {}),
      parts: (previous?.parts ?? []).map(part => part.type === 'text' || part.type === 'thinking'
        ? { ...part, status: 'completed' as const }
        : part.type === 'toolCall' && reason === 'cancelled' && (part.status === 'pending' || part.status === 'running')
          ? { ...part, status: 'cancelled' as const } : part),
    };
    return this.commit(candidate, { previous, active: false, terminal: true });
  }

  hasUnfinishedTools(): boolean {
    return [...this.tools.values()].some(tool => tool.status === 'pending' || tool.status === 'running');
  }
}
