import { type MessagePartDto, type TranscriptMessageDto } from '@ashwin-pc/pi-web/harnesses';
import { itemMessageId, projectItem } from './projection.js';
import { CodexRpcError, diagnostic, object, type NativeObject } from './transport.js';

import { requiredString } from './protocol.js';

import type { CodexLifecycleContext, Item } from './lifecycle-context.js';
import { nextTranscriptRevision } from './transcript-revision.js';

/** Canonical native item reduction and terminal transcript evidence. */
export class CodexReducer {
  constructor(private readonly host: CodexLifecycleContext) {}

  updateItem(
    turnId: string,
    native: NativeObject | undefined,
    completed: boolean,
    timestamp?: string,
    publish = true,
  ): void {
    if (!native || typeof native.id !== 'string')
      throw new CodexRpcError('Codex item has no identity', 'protocol');
    const key = itemMessageId(turnId, native.id);
    const previous = this.host.items.get(key);
    if (previous?.completed) {
      this.host.observe('duplicate-item', { threadId: this.host.nativeId(), turnId });
      return;
    }
    const observedAt = previous?.timestamp ?? timestamp ?? (publish ? new Date().toISOString() : undefined);
    const item: Item = {
      native: { ...previous?.native, ...native },
      completed,
      ...(observedAt ? { timestamp: observedAt } : {}),
    };
    if (!completed && previous)
      for (const field of ['text', 'aggregatedOutput', 'summary', 'content']) {
        if (
          native[field] == null ||
          native[field] === '' ||
          (Array.isArray(native[field]) && !native[field].length)
        )
          item.native[field] = previous.native[field];
      }
    const mapped = projectItem(
      item.native,
      turnId,
      this.host.turns.get(turnId)?.executionId,
      item.timestamp,
      completed,
    );
    if (!mapped) {
      if (publish) this.host.observe(`item:${String(item.native.type)}`, item.native);
      else this.host.historyOmitted = true;
      return;
    }
    // Unknown native variants are observed in bounded/redacted form, never retained as raw items.
    this.host.items.set(key, item);
    if (publish && (completed || native.type === 'agentMessage' || native.type === 'reasoning'))
      this.host.observeOutput(key, !completed);
    this.publishItem(turnId, item, completed, publish, mapped);
    if (
      native.type === 'userMessage' &&
      completed &&
      this.host.snapshot.nativeSession.persistence === 'persistent'
    ) {
      this.host.snapshot.nativeSession.status = 'resumable';
      if (publish) this.host.emitState();
    }
  }

  publishItem(
    turnId: string,
    item: Item,
    final: boolean,
    publish = true,
    mapped?: TranscriptMessageDto,
  ): void {
    const message =
      mapped ??
      projectItem(item.native, turnId, this.host.turns.get(turnId)?.executionId, item.timestamp, final);
    if (!message) {
      if (publish) this.host.observe(`item:${String(item.native.type)}`, item.native);
      return;
    }
    if (item.native.status === 'declined' && this.host.cancelledItems.has(message.id)) {
      message.status = 'interrupted';
      for (const part of message.parts) if (part.type === 'toolCall') part.status = 'cancelled';
    }
    const previous = this.host.transcript.get(message.id);
    message.hostRevision = nextTranscriptRevision();
    this.host.transcript.set(message.id, message);
    if (message.role === 'assistant') this.host.lastAssistantByTurn.set(turnId, message.id);
    if (!publish) return; // Bulk hydration counts once after the canonical reduction.
    this.countMessages();
    const correlation = {
      sessionId: this.host.sessionId,
      executionId: message.executionId,
      nativeExecutionId: turnId,
      nativeItemId: message.nativeItemId,
      ...(typeof item.native.clientId === 'string' ? { clientMessageId: item.native.clientId } : {}),
      ...(this.host.submitting?.sourceClientId
        ? { sourceClientId: this.host.submitting.sourceClientId }
        : {}),
    };
    if (!previous) this.host.emit({ ...correlation, type: 'message_start', message });
    if (final || previous) this.host.emit({ ...correlation, type: 'message_replace', message, final });
  }

  commandOutputDelta(turnId: string, itemId: string, item: Item, delta: string): void {
    const messageId = itemMessageId(turnId, itemId);
    const message = this.host.transcript.get(messageId);
    const index = message?.parts.findIndex((part) => part.type === 'toolCall') ?? -1;
    const tool = message?.parts[index];
    if (!message || tool?.type !== 'toolCall')
      throw new CodexRpcError('Codex command output has no tool part', 'protocol');
    if (!tool.result) {
      tool.result = {
        parts: [
          {
            type: 'text',
            id: `${messageId}:result`,
            text: '',
            nativeItemId: itemId,
            nativeExecutionId: turnId,
          },
        ],
        isError: false,
      };
      this.host.emit({ type: 'message_part', sessionId: this.host.sessionId, messageId, index, part: tool });
    }
    const text = tool.result.parts.find((part) => part.type === 'text');
    if (!text || text.type !== 'text')
      throw new CodexRpcError('Codex command output changed result kind', 'protocol');
    this.host.observeOutput(messageId, true);
    text.text += delta;
    item.native.aggregatedOutput = text.text;
    // The same stable message/part delta reaches nested tool-result text. Only the
    // final item sends its authoritative aggregate; each chunk is not a prefix resend.
    this.host.emit({
      type: 'message_delta',
      sessionId: this.host.sessionId,
      executionId: message.executionId,
      nativeExecutionId: turnId,
      nativeItemId: itemId,
      messageId,
      partId: text.id,
      delta,
    });
  }

  textDelta(method: string, params: NativeObject, turnId: string): void {
    const itemId = requiredString(params.itemId, 'item ID');
    if (typeof params.delta !== 'string') throw new CodexRpcError('Invalid Codex text delta', 'protocol');
    const reasoning = method !== 'item/agentMessage/delta';
    const index = reasoning
      ? method === 'item/reasoning/textDelta'
        ? params.contentIndex
        : params.summaryIndex
      : 0;
    if (reasoning && (!Number.isSafeInteger(index) || Number(index) < 0 || Number(index) > 100))
      throw new CodexRpcError('Invalid Codex reasoning part index', 'protocol');
    const key = itemMessageId(turnId, itemId);
    let item = this.host.items.get(key);
    if (!item) {
      this.updateItem(
        turnId,
        { type: reasoning ? 'reasoning' : 'agentMessage', id: itemId, text: '', summary: [], content: [] },
        false,
      );
      item = this.host.items.get(key)!;
    }
    if (item.completed) {
      this.host.observe('late-text-delta', params);
      return;
    }
    const message = this.host.transcript.get(key);
    this.host.observeOutput(key, true);
    if (!message) {
      this.host.observe('unmapped-text-delta', params);
      return;
    }
    const field = !reasoning ? 'text' : method === 'item/reasoning/textDelta' ? 'content' : 'summary';
    const partId = `${key}:${reasoning ? `${field}:${index}` : 'text'}`;
    let part: MessagePartDto | undefined = message.parts.find((entry) => entry.id === partId);
    if (!part) {
      const created: MessagePartDto = {
        type: reasoning ? 'thinking' : 'text',
        id: partId,
        text: '',
        nativeItemId: itemId,
        nativeExecutionId: turnId,
      };
      message.parts.push(created);
      this.host.emit({
        type: 'message_part',
        sessionId: this.host.sessionId,
        messageId: key,
        index: message.parts.length - 1,
        part: created,
      });
      part = created;
    }
    if (!part || (part.type !== 'text' && part.type !== 'thinking'))
      throw new CodexRpcError('Codex delta changed item kind', 'protocol');
    part.text += params.delta;
    if (!reasoning) {
      item.native.text = part.text;
      message.text = part.text;
    } else {
      const values = Array.isArray(item.native[field]) ? (item.native[field] as string[]) : [];
      while (values.length <= Number(index)) values.push('');
      values[Number(index)] = part.text;
      item.native[field] = values;
    }
    this.host.emit({
      type: 'message_delta',
      sessionId: this.host.sessionId,
      executionId: message.executionId,
      nativeExecutionId: turnId,
      nativeItemId: itemId,
      messageId: key,
      partId,
      delta: params.delta,
    });
  }

  completeTurn(native: NativeObject | undefined): void {
    const id = requiredString(native?.id, 'completed turn ID');
    const turn = this.host.turns.get(id);
    if (!turn || turn.status !== 'inProgress') {
      this.host.observe('late-turn-completion', native);
      return;
    }
    if (Array.isArray(native?.items))
      for (const item of native.items) this.updateItem(id, object(item), true);
    for (const key of [...this.host.outputItems])
      if (key.startsWith(`codex:${id}:`)) this.host.observeOutput(key, false);
    turn.status = this.host.turnStatus(native?.status);
    if (turn.status === 'inProgress')
      throw new CodexRpcError('Codex completed a nonterminal turn', 'protocol');
    for (const [key, item] of this.host.items)
      if (key.startsWith(`codex:${id}:`) && !item.completed) {
        const message = this.host.transcript.get(key);
        if (!message) continue;
        item.completed = true;
        const incompleteTool = message.parts.some(
          (part) => part.type === 'toolCall' && part.status === 'running',
        );
        message.status =
          turn.status === 'interrupted'
            ? 'interrupted'
            : turn.status === 'failed' || incompleteTool
              ? 'error'
              : 'completed';
        if (incompleteTool && turn.status !== 'interrupted')
          message.errorMessage = "Codex ended the turn before this tool's final result";
        for (const part of message.parts)
          if (part.type === 'toolCall' && part.status === 'running') {
            part.status = turn.status === 'interrupted' ? 'cancelled' : 'error';
            if (part.result) part.result.isError = true;
          }
        this.host.emit({ type: 'message_replace', sessionId: this.host.sessionId, message, final: true });
      }
    if (turn.status === 'failed') this.turnFailure(id, native?.error, true);
    if (turn.status === 'interrupted') this.interruptedTurn(id, true);
    for (const [webId, control] of this.host.controls)
      if (control.turnId === id) this.host.removeControl(webId, 'native');
    if (id === this.host.activeTurnId) {
      this.host.activeTurnId = undefined;
      this.host.snapshot.isRetrying = false;
      delete this.host.snapshot.executionControl;
      if (turn.status === 'failed') this.host.snapshot.error = diagnostic(object(native?.error)?.message);
      else if (turn.status === 'completed') delete this.host.snapshot.error;
    }
    this.host.reconcile();
    if (turn.executionId)
      this.host.emit({
        type: 'execution_terminal',
        terminal: {
          sessionId: this.host.sessionId,
          executionId: turn.executionId,
          nativeExecutionId: id,
          outcome:
            turn.status === 'completed'
              ? 'succeeded'
              : turn.status === 'interrupted'
                ? 'interrupted'
                : 'failed',
          observedAt: new Date().toISOString(),
        },
      });
  }

  /** Native terminal evidence owns this marker, including when history is rehydrated. */
  interruptedTurn(turnId: string, publish: boolean): void {
    const key = this.host.lastAssistantByTurn.get(turnId);
    const previous = key ? this.host.transcript.get(key) : undefined;
    // Keep genuine failures intact; an empty assistant can carry the neutral terminal.
    const message: TranscriptMessageDto =
      previous && previous.status !== 'error' && !previous.errorMessage
        ? { ...previous, status: 'interrupted', stopped: true }
        : {
            role: 'assistant',
            isError: false,
            id: `codex-turn-stopped:${turnId}`,
            nativeExecutionId: turnId,
            parts: [],
            text: '',
            status: 'interrupted',
            stopped: true,
          };
    this.host.transcript.set(message.id, message);
    if (publish) {
      this.countMessages();
      this.host.emit({ type: 'message_replace', sessionId: this.host.sessionId, message, final: true });
    }
  }

  /** A turn error is native transcript content even when no error item exists. */
  turnFailure(turnId: string, error: unknown, publish: boolean): void {
    const id = `codex-turn-error:${turnId}`;
    const message: TranscriptMessageDto = {
      id,
      role: 'system',
      isError: true,
      status: 'error',
      nativeExecutionId: turnId,
      executionId: this.host.turns.get(turnId)?.executionId,
      parts: [{ id: `${id}:text`, type: 'text', text: 'Codex turn failed' }],
      errorMessage: diagnostic(object(error)?.message),
      hostRevision: nextTranscriptRevision(),
    };
    this.host.transcript.set(id, message);
    if (publish) {
      this.countMessages();
      this.host.emit({ type: 'message_replace', sessionId: this.host.sessionId, message, final: true });
    }
  }

  countMessages(): void {
    const messages = [...this.host.transcript.values()];
    this.host.snapshot.stats.userMessages = messages.filter((message) => message.role === 'user').length;
    this.host.snapshot.stats.assistantMessages = messages.filter(
      (message) => message.role === 'assistant',
    ).length;
    this.host.snapshot.stats.toolResults = messages.reduce(
      (count, message) =>
        count + message.parts.filter((part) => part.type === 'toolCall' && part.result).length,
      0,
    );
    this.host.snapshot.stats.totalMessages = messages.length;
  }
  usage(usage: NativeObject | undefined): void {
    const total = object(usage?.total);
    if (!total) return;
    const number = (name: string): number | undefined =>
      typeof total[name] === 'number' && Number.isFinite(total[name]) && total[name] >= 0
        ? total[name]
        : undefined;
    const input = number('inputTokens'),
      output = number('outputTokens'),
      cacheRead = number('cachedInputTokens'),
      reportedTotal = number('totalTokens');
    // Only this field has an explicit zero default in the pinned native schema.
    const cacheWrite = total.cacheWriteInputTokens === undefined ? 0 : number('cacheWriteInputTokens');
    if (
      input === undefined ||
      output === undefined ||
      cacheRead === undefined ||
      cacheWrite === undefined ||
      reportedTotal === undefined
    )
      return;
    this.host.snapshot.stats.tokens = { input, output, cacheRead, cacheWrite, total: reportedTotal };
    const contextWindow = usage?.modelContextWindow;
    if (typeof contextWindow === 'number' && contextWindow > 0 && this.host.snapshot.model)
      this.host.snapshot.model.contextWindow = contextWindow;
    // Native token usage is not measured context occupancy. Do not invent a context percentage.
    this.host.emitState();
  }

  unavailable(error: string): void {
    this.host.clearBootstrap();
    if (this.host.snapshot.phase === 'unavailable') return;
    const execution = this.host.snapshot.activeExecution;
    for (const message of this.host.transcript.values())
      if (message.status === 'streaming') {
        message.status = 'error';
        message.errorMessage = 'The native Codex connection was lost before this item completed.';
        for (const part of message.parts)
          if (part.type === 'toolCall' && part.status === 'running') {
            part.status = 'error';
            if (part.result) part.result.isError = true;
          }
        this.host.emit({ type: 'message_replace', sessionId: this.host.sessionId, message, final: true });
      }
    this.host.snapshot.phase = 'unavailable';
    this.host.snapshot.activity = 'idle';
    this.host.snapshot.isStreaming = false;
    this.host.snapshot.isRetrying = false;
    this.host.snapshot.isCompacting = false;
    this.host.outputItems.clear();
    this.host.snapshot.outputStreaming = false;
    this.host.snapshot.error = diagnostic(error);
    delete this.host.snapshot.activeExecution;
    this.host.activeTurnId = undefined;
    if (this.host.snapshot.nativeSession.persistence === 'ephemeral')
      this.host.snapshot.nativeSession.status = 'unavailable';
    for (const id of [...this.host.controls.keys()]) this.host.removeControl(id, 'disposed');
    this.host.emitState();
    if (execution)
      this.host.emit({
        type: 'execution_terminal',
        terminal: {
          sessionId: this.host.sessionId,
          executionId: execution.id,
          ...(execution.nativeExecutionId ? { nativeExecutionId: execution.nativeExecutionId } : {}),
          outcome: this.host.disposing ? 'unknown' : 'lost',
          observedAt: new Date().toISOString(),
        },
      });
    if (!this.host.disposing)
      this.host.emit({ type: 'error', sessionId: this.host.sessionId, error: this.host.snapshot.error });
  }
}
