import type { AdapterPromptInput } from '@ashwin-pc/pi-web/harnesses';
import {
  NativePromptRejectedError,
  type InterruptReceiptDto,
  type PromptReceiptDto,
} from '@ashwin-pc/pi-web/harnesses';
import { findReadAdmission, type CodexAdmission } from './admission.js';
import { CodexRpcError, diagnostic, object } from './transport.js';

import { isServiceRejection, requiredString } from './protocol.js';

import type { CodexLifecycleContext } from './lifecycle-context.js';

/** Prompt admission and exact-execution stop fencing. */
export class CodexTurns {
  constructor(private readonly host: CodexLifecycleContext) {}

  async findAdmission(clientMessageId: string): Promise<CodexAdmission | undefined> {
    if (
      this.host.profile?.version !== '0.166.0' ||
      this.host.bootstrapPending ||
      this.host.rewinding ||
      this.host.submitting ||
      this.host.activeTurnId ||
      this.host.snapshot.phase !== 'idle'
    )
      return;
    const rpc = this.host.live();
    const threadId = this.host.nativeId();
    const response = await rpc.request('thread/read', { threadId, includeTurns: true });
    // A disposed/replaced transport or concurrent mutation cannot publish evidence.
    if (
      this.host.rpc !== rpc ||
      rpc.closed ||
      this.host.disposing ||
      this.host.rewinding ||
      this.host.submitting ||
      this.host.activeTurnId ||
      this.host.snapshot.phase !== 'idle'
    )
      return;
    return findReadAdmission(response, threadId, clientMessageId);
  }

  async prompt(input: AdapterPromptInput): Promise<PromptReceiptDto> {
    if (this.host.rewinding) throw new Error('Codex rewind is pending; prompting is blocked');
    if (this.host.modelMutation !== 'idle')
      throw new Error('Native model mutation is pending or uncertain; explicitly reopen before prompting');
    const rpc = this.host.live();
    if (input.mode !== 'prompt') throw new Error(`Codex ${input.mode} input is not supported`);
    if (input.attachments.length) throw new Error('Codex attachments are not supported by this integration');
    if (!input.message.trim()) throw new Error('A Codex prompt must not be empty');
    if (this.host.submitting || this.host.snapshot.phase !== 'idle' || this.host.activeTurnId)
      throw new Error('Codex is already active; concurrent prompts and steering are disabled');
    if (input.expectedExecutionId)
      throw new Error('Codex steering is disabled; an expected execution cannot start a new turn');
    this.host.submitting = input;
    this.host.snapshot.activeExecution = { id: input.executionId, owner: 'host' };
    this.host.snapshot.phase = 'starting';
    this.host.snapshot.activity = 'working';
    delete this.host.snapshot.error;
    this.host.emitState();
    try {
      const result = object(
        await rpc.request('turn/start', {
          threadId: this.host.nativeId(),
          input: [{ type: 'text', text: input.message, text_elements: [] }],
          ...(this.host.nextTurnModel ? { model: this.host.nextTurnModel } : {}),
          ...(this.host.nextTurnEffort ? { effort: this.host.nextTurnEffort } : {}),
          ...(this.host.nextTurnApproval ? { approvalPolicy: this.host.nextTurnApproval } : {}),
          ...(input.clientMessageId ? { clientUserMessageId: input.clientMessageId } : {}),
        }),
      );
      const turn = object(result?.turn);
      const turnId = requiredString(turn?.id, 'accepted turn ID');
      if (this.host.nextTurnApproval && this.host.snapshot.approvalMode) {
        const { pending: _pending, ...effective } = this.host.snapshot.approvalMode;
        this.host.snapshot.approvalMode = { ...effective, current: this.host.nextTurnApproval };
        this.host.nextTurnApproval = undefined;
        this.host.emitState();
      }
      if (this.host.nextTurnModel && this.host.snapshot.pendingModel) {
        // A successful turn/start acknowledgment accepts this native override.
        this.host.snapshot.model = this.host.snapshot.pendingModel;
        this.host.snapshot.pendingModel = null;
        this.host.emitState();
      }
      const existing = this.host.turns.get(turnId);
      if (!existing) this.host.turns.set(turnId, { executionId: input.executionId, status: 'inProgress' });
      // Native events can precede this response, including a terminal event. Do not resurrect it.
      if (!existing || existing.status === 'inProgress') {
        this.host.activeTurnId = turnId;
        this.host.snapshot.activeExecution = {
          id: input.executionId,
          owner: 'host',
          nativeExecutionId: turnId,
        };
        if (this.host.threadStatus === 'idle') this.host.threadStatus = 'active';
        this.host.reconcile();
      }
      return {
        sessionId: this.host.sessionId,
        executionId: input.executionId,
        acknowledgement: 'accepted',
        nativeExecutionId: turnId,
      };
    } catch (error) {
      if (error instanceof CodexRpcError && error.ambiguous && !rpc.closed) {
        // A missing start reply must not overwrite an already observed terminal
        // (including its idle/settling status and any native failure details).
        const completed = [...this.host.turns].find(
          ([, turn]) => turn.executionId === input.executionId && turn.status !== 'inProgress',
        );
        if (completed) {
          return {
            sessionId: this.host.sessionId,
            executionId: input.executionId,
            nativeExecutionId: completed[0],
            acknowledgement: 'pending',
          };
        }
        // The request may have executed. Keep observed native state; never retry it automatically.
        if (!this.host.activeTurnId) {
          this.host.snapshot.phase = 'error';
          this.host.snapshot.activity = 'idle';
          delete this.host.snapshot.activeExecution;
        }
        this.host.snapshot.error = diagnostic(error.message);
        this.host.emitState();
        return {
          sessionId: this.host.sessionId,
          executionId: input.executionId,
          acknowledgement: 'pending',
          ...(this.host.activeTurnId ? { nativeExecutionId: this.host.activeTurnId } : {}),
        };
      }
      if (!this.host.activeTurnId && this.host.state().phase !== 'unavailable') {
        this.host.snapshot.phase = 'idle';
        this.host.snapshot.activity = 'idle';
        delete this.host.snapshot.activeExecution;
      }
      this.host.snapshot.error = diagnostic(
        error instanceof Error ? error.message : 'Codex rejected the prompt',
      );
      this.host.emitState();
      // A service refusal is conclusive only before any turn evidence for this
      // execution. A terminal event may already have cleared activeTurnId.
      if (
        isServiceRejection(error) &&
        !rpc.closed &&
        ![...this.host.turns.values()].some((turn) => turn.executionId === input.executionId)
      ) {
        throw new NativePromptRejectedError(diagnostic(error.message));
      }
      throw error;
    } finally {
      this.host.submitting = undefined;
    }
  }

  async interrupt(expectedExecutionId: string): Promise<InterruptReceiptDto> {
    const rpc = this.host.live();
    const execution = this.host.snapshot.activeExecution;
    const turnId = this.host.activeTurnId;
    if (
      !execution ||
      execution.id !== expectedExecutionId ||
      !turnId ||
      this.host.turns.get(turnId)?.status !== 'inProgress'
    ) {
      throw new Error('The Codex execution is no longer active; refresh before interrupting');
    }
    if (this.host.stoppedTurn === turnId)
      throw new Error('Stop was already requested for this Codex execution; wait for native termination');
    // Fence first: settling a blocking question must not recursively interrupt.
    // Always settle native RPCs, even if interrupt is subsequently rejected.
    // Native still owns termination; an interrupt ACK is not a terminal event.
    this.host.stoppedTurn = turnId;
    for (const [id, control] of this.host.controls) {
      if (control.turnId === turnId) this.host.cancelControl(id, 'cancelled');
    }
    try {
      await rpc.request('turn/interrupt', { threadId: this.host.nativeId(), turnId });
    } catch (error) {
      if (isServiceRejection(error)) {
        // This specific Stop did not take effect. New requests and an explicit
        // retry are valid, but previously answered controls stay settled.
        if (this.host.stoppedTurn === turnId) this.host.stoppedTurn = undefined;
      } else if (
        this.host.snapshot.activeExecution?.id === expectedExecutionId &&
        this.host.activeTurnId === turnId
      ) {
        this.host.snapshot.executionControl = {
          status: 'unconfirmed',
          operation: 'interrupt',
          executionId: expectedExecutionId,
          nativeExecutionId: turnId,
          observedAt: new Date().toISOString(),
          error: diagnostic(error instanceof Error ? error.message : 'Codex did not confirm Stop'),
        };
        this.host.emitState();
      }
      throw error;
    }
    return {
      sessionId: this.host.sessionId,
      executionId: expectedExecutionId,
      nativeExecutionId: turnId,
      acknowledged: true,
    };
  }
}
