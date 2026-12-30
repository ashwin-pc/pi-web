import {
  DEFAULT_APPROVAL_TIMEOUT_MS,
  type SessionSnapshotDto,
  type SessionServiceEvent,
  type InteractionResponseDto,
} from '@ashwin-pc/pi-web/harnesses';
import type { AntigravityOptions } from './launch.js';
import type { AcpTransport } from './transport.js';
import { AcpError, type Envelope } from './protocol.js';
import { permission, selection, type Permission } from './permissions.js';
import { elicitation, elicitationAnswer, type Elicitation } from './elicitation.js';

interface InteractionHost {
  readonly rpc: AcpTransport | undefined;
  readonly snapshot: SessionSnapshotDto;
  readonly sessionId: string;
  readonly options: AntigravityOptions;
  readonly retiring: boolean;
  readonly controlPending: boolean;
  emit(event: SessionServiceEvent): void;
  stateEvent(): void;
  invalidateWitness(permanent?: boolean): void;
}
/** Owns only pending interactions. Transport, execution and retirement authority
 * remain with the live handle and are read again for every response. */
export class AntigravityInteractions {
  constructor(private readonly host: InteractionHost) {}
  private controls = new Map<string, Permission>();
  private questions = new Map<string, Elicitation>();
  cancelledExecution?: string;
  get controlCount(): number {
    return this.controls.size;
  }
  get questionCount(): number {
    return this.questions.size;
  }
  get pending() {
    return [...this.controls.values(), ...this.questions.values()].map((c) => c.request);
  }
  ingress(frame: Envelope): boolean {
    if (frame.method === 'session/request_permission' && frame.id !== undefined) {
      this.host.invalidateWitness();
      const execution = this.host.snapshot.activeExecution?.id;
      if (!execution) throw new AcpError('ACP permission outside active prompt');
      if (execution === this.cancelledExecution) {
        void this.host
          .rpc!.respond(frame.id, {
            outcome: { outcome: 'cancelled' },
          })
          .catch(() => {});
        return true;
      }
      const c = permission(
        frame.params,
        frame.id,
        this.host.sessionId,
        this.host.snapshot.nativeSession.sessionId!,
        execution,
        this.host.options.interactionTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS,
      );
      if (this.controls.size >= 16) throw new AcpError('Too many ACP permissions');
      c.timer = setTimeout(() => this.resolveControl(c, undefined, 'expired'), c.request.timeout);
      this.controls.set(c.request.id, c);
      this.host.emit({ type: 'interaction', request: c.request });
      this.host.stateEvent();
      return true;
    }
    if (frame.method === 'elicitation/create' && frame.id !== undefined) {
      const execution = this.host.snapshot.activeExecution?.id;
      if (execution && execution === this.cancelledExecution) {
        void this.host.rpc!.respond(frame.id, { action: 'cancel' }).catch(() => {});
        return true;
      }
      if (!execution || this.host.controlPending || this.questions.size >= 16) {
        void this.host
          .rpc!.respond(frame.id, undefined, {
            code: -32602,
            message: 'No active elicitation context',
          })
          .catch(() => {});
        return true;
      }
      try {
        const c = elicitation(
          frame.params,
          frame.id,
          this.host.sessionId,
          this.host.snapshot.nativeSession.sessionId!,
          execution,
          this.host.options.questionTimeoutMs ?? 600000,
        );
        // A form and its reply need not have a matching tool row in session/load.
        // A later text-only projection cannot corroborate that missing context.
        this.host.invalidateWitness(true);
        this.questions.set(c.request.id, c);
        c.timer = setTimeout(
          () => this.resolveQuestion(c, { action: 'cancel' }, 'expired'),
          c.request.timeout,
        );
        this.host.emit({ type: 'interaction', request: c.request });
        this.host.stateEvent();
      } catch {
        void this.host
          .rpc!.respond(frame.id, undefined, {
            code: -32602,
            message: 'Unsupported elicitation form',
          })
          .catch(() => {});
      }
      return true;
    }
    return false;
  }
  respondInteraction(response: InteractionResponseDto): boolean {
    const question = this.questions.get(response.id);
    if (question) {
      if (this.host.retiring || !this.host.rpc?.accepting) return false;
      const result = elicitationAnswer(question, response, this.host.snapshot.activeExecution?.id);
      // Leave room for the envelope. An oversized user reply must not destroy
      // the transport (and the rest of a still-running native conversation).
      if (result === false || Buffer.byteLength(JSON.stringify(result)) > 240 * 1024) return false;
      this.resolveQuestion(question, result, 'responded');
      return true;
    }
    const c = this.controls.get(response.id);
    if (!c || this.host.retiring || !this.host.rpc?.accepting) return false;
    // After sleep the deadline can pass before the timer callback runs.
    if (!(Date.parse(c.request.expiresAt!) > Date.now())) {
      this.resolveControl(c, undefined, 'expired');
      return false;
    }
    const chosen = selection(c, response, this.host.sessionId, this.host.snapshot.activeExecution?.id);
    if (chosen === false) return false;
    this.resolveControl(c, chosen, 'responded');
    return true;
  }
  private resolveControl(
    c: Permission,
    chosen: string | undefined,
    reason: 'responded' | 'expired' | 'cancelled' | 'disposed',
  ): void {
    if (!this.controls.delete(c.request.id)) return;
    if (
      !chosen ||
      !c.request.choices?.some(
        (choice) =>
          c.choices.get(choice.id) === chosen &&
          choice.meaning === 'accept' &&
          choice.persistence === 'request',
      )
    )
      this.host.invalidateWitness(true);
    clearTimeout(c.timer);
    if (this.host.rpc && !this.host.rpc.closed)
      void this.host.rpc
        .respond(c.rpcId, {
          outcome:
            chosen === undefined ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: chosen },
        })
        .catch(() => {});
    this.host.emit({
      type: 'interaction_resolved',
      sessionId: this.host.sessionId,
      id: c.request.id,
      reason,
    });
    this.host.stateEvent();
  }
  private resolveQuestion(
    c: Elicitation,
    result:
      | { action: 'cancel' }
      | {
          action: 'accept';
          content: Record<string, string | string[] | boolean>;
        },
    reason: 'responded' | 'expired' | 'cancelled' | 'disposed',
  ): void {
    if (!this.questions.delete(c.request.id)) return;
    clearTimeout(c.timer);
    if (this.host.rpc && !this.host.rpc.closed) void this.host.rpc.respond(c.rpcId, result).catch(() => {});
    this.host.emit({
      type: 'interaction_resolved',
      sessionId: this.host.sessionId,
      id: c.request.id,
      reason,
    });
    this.host.stateEvent();
  }
  cancelInteractions(reason: 'timeout' | 'disconnect' | 'disposed'): void {
    for (const q of [...this.questions.values()])
      this.resolveQuestion(
        q,
        { action: 'cancel' },
        reason === 'timeout' ? 'expired' : reason === 'disposed' ? 'disposed' : 'cancelled',
      );
    for (const c of [...this.controls.values()])
      this.resolveControl(
        c,
        undefined,
        reason === 'timeout' ? 'expired' : reason === 'disposed' ? 'disposed' : 'cancelled',
      );
  }
}
