import { type TranscriptMessageDto } from '@ashwin-pc/pi-web/harnesses';
import { randomUUID } from 'node:crypto';
import { approvalMode } from './approval-mode.js';
import { itemMessageId } from './projection.js';
import { CodexRpcError, diagnostic, object, type RpcId } from './transport.js';

import { requiredString } from './protocol.js';

import type { CodexLifecycleContext, Turn } from './lifecycle-context.js';

const requestKey = (id: RpcId): string => `${typeof id}:${id}`;

/** Native notification routing, execution phase, and output observation. */
export class CodexNotifications {
  constructor(private readonly host: CodexLifecycleContext) {}

  observeOutput(key: string, streaming: boolean) {
    if (streaming) this.host.outputItems.add(key);
    else this.host.outputItems.delete(key);
    const outputStreaming = this.host.outputItems.size > 0;
    if (this.host.snapshot.outputStreaming !== outputStreaming) {
      this.host.snapshot.outputStreaming = outputStreaming;
      this.host.emit({ type: 'runtime_observed', state: this.host.state() });
    }
  }

  turnStatus(value: unknown): Turn['status'] {
    if (value === 'inProgress' || value === 'completed' || value === 'interrupted' || value === 'failed')
      return value;
    throw new CodexRpcError('Unknown required Codex turn status', 'protocol');
  }

  reconcile(): void {
    if (this.host.snapshot.phase === 'unavailable') return;
    const active = this.host.activeTurnId ? this.host.turns.get(this.host.activeTurnId) : undefined;
    if (active?.status === 'inProgress') {
      this.host.snapshot.activeExecution = {
        id: active.executionId!,
        owner: 'host',
        nativeExecutionId: this.host.activeTurnId,
      };
      this.host.snapshot.phase = this.host.threadStatus === 'idle' ? 'settling' : 'running';
    } else {
      delete this.host.snapshot.activeExecution;
      this.host.snapshot.phase =
        this.host.threadStatus === 'active'
          ? 'settling'
          : this.host.threadStatus === 'systemError'
            ? 'error'
            : 'idle';
    }
    this.host.snapshot.isStreaming = this.host.snapshot.phase === 'running';
    this.host.snapshot.activity =
      [...this.host.controls.values()].some((control) => !!control.approval) ||
      this.host.activeFlags.includes('waitingOnApproval')
        ? 'waiting-approval'
        : [...this.host.controls.values()].some((control) => !!control.question) ||
            this.host.activeFlags.includes('waitingOnUserInput')
          ? 'waiting-input'
          : this.host.snapshot.isRetrying
            ? 'retrying'
            : this.host.snapshot.phase === 'idle' || this.host.snapshot.phase === 'error'
              ? 'idle'
              : 'working';
    this.host.emitState();
  }

  notification(method: string, value: unknown): void {
    const params = object(value);
    if (method === 'thread/started') return; // Start/resume response is the initial identity authority.
    if (!params || params.threadId !== this.host.snapshot.nativeSession.sessionId) {
      this.host.observe(method, value);
      return;
    }
    if (method === 'thread/settings/updated') {
      const settings = object(params.threadSettings);
      if (!settings) throw new CodexRpcError('Invalid Codex thread settings notification', 'protocol');
      const model = requiredString(settings.model, 'effective model');
      const provider = requiredString(settings.modelProvider, 'effective model provider');
      const effort = typeof settings.effort === 'string' ? settings.effort : undefined;
      if (this.host.profile?.version === '0.166.0')
        this.host.snapshot.approvalMode = approvalMode(settings, this.host.nextTurnApproval);
      this.host.snapshot.nativeSettings = {
        model,
        modelProvider: provider,
        ...(effort ? { reasoningEffort: effort } : {}),
        ...(typeof settings.approvalPolicy === 'string'
          ? {
              permissionMode: `${settings.approvalPolicy}${typeof settings.approvalsReviewer === 'string' ? ` (${settings.approvalsReviewer})` : ''}`,
            }
          : {}),
        ...(typeof object(settings.sandboxPolicy)?.type === 'string'
          ? { sandboxMode: String(object(settings.sandboxPolicy)!.type) }
          : {}),
      };
      const observed = this.host.snapshot.model;
      this.host.snapshot.model = {
        id: model,
        provider: this.host.harnessId,
        name: observed?.id === model ? observed.name : model,
        reasoning: Boolean(effort),
      };
      this.host.emitState();
      for (const observed of this.host.settingsObservers) observed();
      return;
    }
    if (method === 'thread/status/changed') {
      const status = object(params.status);
      if (!status || !['idle', 'active', 'notLoaded', 'systemError'].includes(String(status.type)))
        throw new CodexRpcError('Unknown required Codex thread state', 'protocol');
      // Native revert unloads and reloads this same thread before its response.
      // Keep the mutation quarantined until independent prefix verification.
      if (status.type === 'notLoaded' && this.host.nativeRevertPending) return;
      this.host.threadStatus = String(status.type);
      this.host.activeFlags = Array.isArray(status.activeFlags)
        ? status.activeFlags.filter((flag): flag is string => typeof flag === 'string')
        : [];
      if (this.host.threadStatus === 'notLoaded') {
        this.host.unavailable('Codex unloaded this native thread');
        void this.host.rpc?.dispose();
      } else this.reconcile();
      return;
    }
    if (method === 'serverRequest/resolved') {
      const id =
        typeof params.requestId === 'string' || typeof params.requestId === 'number'
          ? this.host.nativeControlIds.get(requestKey(params.requestId))
          : undefined;
      if (id) this.host.removeControl(id, 'native');
      return;
    }
    if (method === 'thread/closed') {
      this.host.unavailable('Codex closed this native thread');
      void this.host.rpc?.dispose();
      return;
    }
    if (method === 'thread/tokenUsage/updated') {
      this.host.usage(object(params.tokenUsage));
      return;
    }
    if (method === 'turn/started') {
      const turn = object(params.turn);
      const id = requiredString(turn?.id, 'turn ID');
      if (this.host.turns.get(id)?.status && this.host.turns.get(id)?.status !== 'inProgress') {
        this.host.observe('late-turn-start', params);
        return;
      }
      this.host.turns.set(id, {
        status: 'inProgress',
        executionId:
          this.host.turns.get(id)?.executionId ?? this.host.submitting?.executionId ?? randomUUID(),
      });
      this.host.activeTurnId = id;
      this.host.threadStatus = 'active';
      this.host.snapshot.isRetrying = false;
      this.reconcile();
      return;
    }
    if (method === 'turn/completed') {
      this.host.completeTurn(object(params.turn));
      return;
    }
    const turnId = typeof params.turnId === 'string' ? params.turnId : undefined;
    if (method === 'error') {
      if (turnId && turnId !== this.host.activeTurnId) {
        this.host.observe('late-native-error', params);
        return;
      }
      this.host.snapshot.error = diagnostic(object(params.error)?.message);
      if (turnId === this.host.activeTurnId && params.willRetry === true)
        this.host.snapshot.isRetrying = true;
      this.host.emit({ type: 'error', sessionId: this.host.sessionId, error: this.host.snapshot.error });
      this.reconcile();
      return;
    }
    if (!turnId || !this.host.turns.has(turnId) || this.host.turns.get(turnId)!.status !== 'inProgress') {
      this.host.observe(`late-or-unbound:${method}`, params);
      return;
    }
    if (method === 'item/started' || method === 'item/completed') {
      this.host.updateItem(
        turnId,
        object(params.item),
        method === 'item/completed',
        typeof params.startedAtMs === 'number' ? new Date(params.startedAtMs).toISOString() : undefined,
      );
      return;
    }
    if (
      method === 'item/agentMessage/delta' ||
      method === 'item/reasoning/summaryTextDelta' ||
      method === 'item/reasoning/textDelta'
    ) {
      this.host.textDelta(method, params, turnId);
      return;
    }
    if (method === 'item/reasoning/summaryPartAdded') return; // A text delta supplies the actual native content.
    if (method === 'item/commandExecution/outputDelta') {
      const itemId = requiredString(params.itemId, 'item ID');
      const item = this.host.items.get(itemMessageId(turnId, itemId));
      if (!item || item.completed || typeof params.delta !== 'string') {
        this.host.observe(method, params);
        return;
      }
      this.host.commandOutputDelta(turnId, itemId, item, params.delta);
      return;
    }
    if (method === 'turn/plan/updated' || method === 'turn/diff/updated') {
      const text =
        method === 'turn/diff/updated'
          ? `Changes\n\`\`\`diff\n${typeof params.diff === 'string' ? params.diff : ''}\n\`\`\``
          : `Plan\n${
              Array.isArray(params.plan)
                ? params.plan
                    .map((step) => {
                      const value = object(step);
                      return `${String(value?.status ?? 'pending')}: ${String(value?.step ?? '')}`;
                    })
                    .join('\n')
                : ''
            }`;
      const id = `codex:${turnId}:${method}`;
      const message: TranscriptMessageDto = {
        role: 'system',
        id,
        nativeExecutionId: turnId,
        status: 'completed',
        parts: [{ type: 'text', id: `${id}:text`, text }],
        text,
      };
      this.host.transcript.set(id, message);
      this.host.countMessages();
      this.host.emit({ type: 'message_replace', sessionId: this.host.sessionId, message, final: true });
      return;
    }
    this.host.observe(method, params);
  }
}
