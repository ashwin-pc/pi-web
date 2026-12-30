import {
  DEFAULT_APPROVAL_TIMEOUT_MS,
  validQuestionResponse,
  type InteractionRequestDto,
  type InteractionResponseDto,
} from '@ashwin-pc/pi-web/harnesses';
import { randomUUID } from 'node:crypto';
import { codexApproval, unsupportedControlResponse } from './approvals.js';
import { itemMessageId } from './projection.js';
import { codexQuestions } from './questions.js';
import { CodexRpcError, object, type NativeRequest, type RpcId } from './transport.js';

import type { CodexLifecycleContext, PendingControl } from './lifecycle-context.js';

const requestKey = (id: RpcId): string => `${typeof id}:${id}`;

/** Approval/question validation, exact-turn cancellation, and interaction deadlines. */
export class CodexControls {
  constructor(private readonly host: CodexLifecycleContext) {}

  respondInteraction(response: InteractionResponseDto): boolean {
    const pending = this.host.controls.get(response.id);
    if (pending?.question) {
      if (!validQuestionResponse(pending.request, response)) return false;
      if (
        !this.host.rpc ||
        this.host.rpc.closed ||
        this.host.activeTurnId !== pending.turnId ||
        this.host.turns.get(pending.turnId)?.status !== 'inProgress'
      )
        return false;
      if (response.cancelled === true) {
        this.cancelControl(response.id, 'cancelled');
        return true;
      }
      try {
        this.host.rpc.respond(pending.native.id, pending.question.encode(response));
      } catch {
        return false;
      }
      this.removeControl(response.id, 'responded');
      return true;
    }
    if (
      !pending?.approval ||
      response.sessionId !== this.host.sessionId ||
      typeof response.choiceID !== 'string' ||
      Object.keys(response).some((key) => !['id', 'sessionId', 'choiceID', 'confirmation'].includes(key))
    )
      return false;
    if (Date.parse(pending.request.expiresAt!) <= Date.now()) {
      this.cancelControl(response.id, 'expired');
      return false;
    }
    if (
      !this.host.rpc ||
      this.host.rpc.closed ||
      this.host.activeTurnId !== pending.turnId ||
      this.host.turns.get(pending.turnId)?.status !== 'inProgress'
    )
      return false;
    const result = pending.approval.responses.get(response.choiceID);
    const choice = pending.approval.choices.find((entry) => entry.id === response.choiceID);
    if (!result || !choice) return false;
    if (response.confirmation !== undefined) {
      const confirmation = object(response.confirmation);
      if (!confirmation || Object.keys(confirmation).length !== 1 || confirmation.choiceID !== choice.id)
        return false;
    }
    if (choice.confirmation && response.confirmation?.choiceID !== choice.id) return false;
    try {
      this.host.rpc?.respond(pending.native.id, result);
    } catch {
      return false;
    }
    if (result.decision === 'cancel') this.noteCancelledItem(pending);
    this.removeControl(response.id, 'responded');
    return true;
  }

  cancelInteractions(reason: 'timeout' | 'disconnect' | 'disposed'): void {
    for (const id of [...this.host.controls.keys()])
      this.cancelControl(
        id,
        reason === 'timeout' ? 'expired' : reason === 'disposed' ? 'disposed' : 'cancelled',
      );
  }

  requiredControl(native: NativeRequest): void {
    if (
      this.host.bootstrapPending ||
      !this.host.profile ||
      this.host.disposing ||
      this.host.snapshot.phase === 'unavailable'
    ) {
      this.host.rpc?.reject(
        native.id,
        'Codex bootstrap has not established an owning execution; this request was not approved',
        -32600,
      );
      return;
    }
    const params = object(native.params);
    const foreignThread =
      typeof params?.threadId === 'string' && params.threadId !== this.host.snapshot.nativeSession.sessionId;
    const staleTurn = typeof params?.turnId === 'string' && params.turnId !== this.host.activeTurnId;
    if (foreignThread || staleTurn) {
      // `cancel` means Abort in Codex, not merely deny this callback. A stale
      // callback must never abort a newer turn (or another native thread).
      this.host.observe('out-of-scope-control', native.params);
      this.host.rpc?.reject(native.id, 'This decision does not target the active Codex execution', -32600);
      const conflicting = this.host.nativeControlIds.get(requestKey(native.id));
      if (conflicting) this.removeControl(conflicting, 'native');
      return;
    }
    const duplicate = this.host.nativeControlIds.get(requestKey(native.id));
    if (duplicate) {
      if (JSON.stringify(this.host.controls.get(duplicate)?.native) !== JSON.stringify(native)) {
        this.host.observe('conflicting-control-replay', native.params);
        void this.host.rpc?.dispose();
      }
      return;
    }
    const turnId = typeof params?.turnId === 'string' ? params.turnId : undefined;
    if (turnId && turnId === this.host.stoppedTurn) {
      this.host.rpc?.reject(native.id, 'This turn is stopping; no decision was made', -32600);
      return;
    }
    const matches =
      params?.threadId === this.host.snapshot.nativeSession.sessionId &&
      turnId === this.host.activeTurnId &&
      !!turnId;
    const item =
      turnId && typeof params?.itemId === 'string'
        ? this.host.items.get(itemMessageId(turnId, params.itemId))
        : undefined;
    const question = matches && this.host.profile.version === '0.166.0' ? codexQuestions(native) : undefined;
    if (question && turnId) {
      const id = randomUUID();
      const timeout = this.host.options.questionTimeoutMs ?? 600_000;
      if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2147483647) {
        this.rejectControl(native, true);
        return;
      }
      const request: InteractionRequestDto = {
        id,
        sessionId: this.host.sessionId,
        source: 'clarify',
        kind: 'question',
        title: 'Codex needs your input',
        questions: question.questions,
        payload: { harness: this.host.harnessId },
        timeout,
        expiresAt: new Date(Date.now() + timeout).toISOString(),
      };
      const timer = setTimeout(() => this.cancelControl(id, 'expired'), timeout);
      timer.unref?.();
      this.host.controls.set(id, { native, turnId, question, request, timer });
      this.host.nativeControlIds.set(requestKey(native.id), id);
      this.host.emit({ type: 'interaction', request });
      this.host.reconcile();
      return;
    }
    const approval = matches ? codexApproval(native, item?.native, this.host.profile?.version) : undefined;
    if (!matches || !approval) {
      this.rejectControl(native, matches);
      return;
    }
    const id = randomUUID();
    const timeout = this.host.options.interactionTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
    const request: InteractionRequestDto = {
      id,
      sessionId: this.host.sessionId,
      source: 'approval',
      kind: 'approval',
      title: approval.title,
      body: approval.description,
      presentation: approval.presentation,
      payload: {
        harness: this.host.harnessId,
        ...(item && turnId ? { messageId: itemMessageId(turnId, String(item.native.id)) } : {}),
      },
      choices: approval.choices,
      timeout,
      expiresAt: new Date(Date.now() + timeout).toISOString(),
    };
    const timer = setTimeout(() => this.cancelControl(id, 'expired'), timeout);
    timer.unref?.();
    this.host.controls.set(id, { native, turnId, approval, request, timer });
    this.host.nativeControlIds.set(requestKey(native.id), id);
    this.host.emit({ type: 'interaction', request });
    this.host.reconcile();
  }

  rejectControl(native: NativeRequest, activeMatch: boolean): void {
    this.host.observe(`required:${native.method}`, native.params);
    try {
      const params = object(native.params);
      const standaloneMcp =
        native.method === 'mcpServer/elicitation/request' &&
        params?.threadId === this.host.snapshot.nativeSession.sessionId &&
        params?.turnId == null;
      const result = activeMatch || standaloneMcp ? unsupportedControlResponse(native) : undefined;
      if (result) this.host.rpc?.respond(native.id, result);
      else this.host.rpc?.reject(native.id);
      const turnId = this.host.activeTurnId;
      if (activeMatch && turnId)
        void this.host.rpc
          ?.request('turn/interrupt', { threadId: this.host.nativeId(), turnId })
          .catch((error: unknown) => {
            // A native cancel may have already ended this exact turn. Never dispose a
            // newer execution because its predecessor's interrupt acknowledgement raced.
            if (
              this.host.activeTurnId !== turnId ||
              (error instanceof CodexRpcError && error.code === -32600)
            )
              return;
            return this.host.rpc?.dispose();
          });
      else if (!result && !unsupportedControlResponse(native) && typeof params?.turnId !== 'string')
        void this.host.rpc?.dispose();
    } catch {
      void this.host.rpc?.dispose();
    }
    this.host.snapshot.error = 'A required Codex decision could not be reviewed safely; it was not approved.';
    this.host.emit({ type: 'error', sessionId: this.host.sessionId, error: this.host.snapshot.error });
    this.host.emitState();
  }

  cancelControl(id: string, reason: 'expired' | 'cancelled' | 'disposed'): void {
    const pending = this.host.controls.get(id);
    if (!pending) return;
    try {
      if (!this.host.rpc?.closed) {
        if (pending.question) {
          this.host.rpc?.reject(pending.native.id, 'User input was cancelled; no answer supplied', -32600);
          const execution = this.host.snapshot.activeExecution;
          if (
            execution &&
            pending.question.blocking &&
            reason !== 'disposed' &&
            this.host.stoppedTurn !== pending.turnId &&
            this.host.activeTurnId === pending.turnId &&
            this.host.turns.get(pending.turnId)?.status === 'inProgress'
          ) {
            this.removeControl(id, reason);
            void this.host.interrupt(execution.id).catch(() => {
              if (this.host.activeTurnId === pending.turnId)
                this.host.emit({
                  type: 'error',
                  sessionId: this.host.sessionId,
                  error: 'Could not confirm cancellation. Check this turn before continuing.',
                });
            });
            return;
          }
        } else if (pending.approval) this.host.rpc?.respond(pending.native.id, pending.approval.dismiss);
      }
    } catch {
      /* Process loss still clears UI state. */
    }
    if (pending.approval?.dismiss.decision === 'cancel') this.noteCancelledItem(pending);
    this.removeControl(id, reason);
  }
  noteCancelledItem(pending: PendingControl): void {
    const itemId = object(pending.native.params)?.itemId;
    if (typeof itemId === 'string') this.host.cancelledItems.add(itemMessageId(pending.turnId, itemId));
  }
  removeControl(id: string, reason: 'responded' | 'expired' | 'cancelled' | 'native' | 'disposed'): void {
    const pending = this.host.controls.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.host.controls.delete(id);
    this.host.nativeControlIds.delete(requestKey(pending.native.id));
    this.host.emit({ type: 'interaction_resolved', sessionId: this.host.sessionId, id, reason });
    this.host.reconcile();
  }
}
