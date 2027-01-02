import type {
  AdapterCreateInput,
  AdapterOpenInput,
  AdapterPromptInput,
  ModelOperations,
  SessionHandle,
} from '@ashwin-pc/pi-web/harnesses';
import {
  type InteractionResponseDto,
  type InterruptReceiptDto,
  type JsonValue,
  type MessageDto,
  type NativeSessionRefDto,
  type PromptReceiptDto,
  type SessionServiceEvent,
  type SessionSnapshotDto,
} from '@ashwin-pc/pi-web/harnesses';
import { jsonRoundTrip } from '../_shared/jsonRoundTrip.js';
import { type CodexAdmission } from './admission.js';
import { CodexNotifications } from './notifications.js';
import { CodexSessionState } from './session-state.js';
import { CodexTransport, diagnostic, type CodexLaunchOptions } from './transport.js';
import { CodexTurns } from './turns.js';

import { requiredString } from './protocol.js';

import { CodexControls } from './controls.js';
import type { CodexLifecycleContext } from './lifecycle-context.js';
import { CodexModels } from './models.js';
import { CodexReducer } from './reducer.js';
import { CodexThread } from './thread.js';
import { nextTranscriptRevision } from './transcript-revision.js';

export { capabilities } from './session-state.js';
export interface CodexAdapterOptions extends Omit<CodexLaunchOptions, 'cwd'> {
  /** Trusted host guidance, appended only to new native threads when config is unambiguous. */
  guidance?: string;
  interactionTimeoutMs?: number;
  questionTimeoutMs?: number;
  /** Metadata observation deadline; expiration quarantines, never admits another mutation. */
  modelNotificationTimeoutMs?: number;
  /** Trusted host registration identity; never changes native auth/config/policy. */
  registrationId?: string;
}
/** Composes transport lifetime, admission, controls, and event publication.
 * Every component shares one session state, including all mutation guards.
 */
export class CodexHandle implements SessionHandle {
  private readonly session: CodexSessionState;
  setApprovalMode(mode: string): Promise<void> {
    return this.models.setApprovalMode(mode);
  }
  get modelOperations(): ModelOperations {
    return this.models.modelOperations;
  }

  private readonly controlLifecycle: CodexControls;
  private readonly models: CodexModels;
  private readonly thread: CodexThread;
  private readonly reducer: CodexReducer;
  private readonly notifications: CodexNotifications;
  private readonly turnLifecycle: CodexTurns;

  private componentContext(): CodexLifecycleContext {
    return Object.assign(this.session, {
      cancelControl: (...args: Parameters<CodexLifecycleContext['cancelControl']>) =>
        this.controlLifecycle.cancelControl(...args),
      commandOutputDelta: (...args: Parameters<CodexLifecycleContext['commandOutputDelta']>) =>
        this.reducer.commandOutputDelta(...args),
      completeTurn: (...args: Parameters<CodexLifecycleContext['completeTurn']>) =>
        this.reducer.completeTurn(...args),
      textDelta: (...args: Parameters<CodexLifecycleContext['textDelta']>) => this.reducer.textDelta(...args),
      usage: (...args: Parameters<CodexLifecycleContext['usage']>) => this.reducer.usage(...args),

      emit: (...args: Parameters<CodexLifecycleContext['emit']>) => this.emit(...args),
      emitState: (...args: Parameters<CodexLifecycleContext['emitState']>) => this.emitState(...args),
      interrupt: (...args: Parameters<CodexLifecycleContext['interrupt']>) => this.interrupt(...args),
      live: (...args: Parameters<CodexLifecycleContext['live']>) => this.live(...args),
      nativeId: (...args: Parameters<CodexLifecycleContext['nativeId']>) => this.nativeId(...args),
      observe: (...args: Parameters<CodexLifecycleContext['observe']>) => this.observe(...args),
      observeOutput: (...args: Parameters<CodexLifecycleContext['observeOutput']>) =>
        this.notifications.observeOutput(...args),
      reconcile: (...args: Parameters<CodexLifecycleContext['reconcile']>) =>
        this.notifications.reconcile(...args),
      removeControl: (...args: Parameters<CodexLifecycleContext['removeControl']>) =>
        this.controlLifecycle.removeControl(...args),
      state: (...args: Parameters<CodexLifecycleContext['state']>) => this.state(...args),
      turnStatus: (...args: Parameters<CodexLifecycleContext['turnStatus']>) =>
        this.notifications.turnStatus(...args),
      countMessages: (...args: Parameters<CodexLifecycleContext['countMessages']>) =>
        this.reducer.countMessages(...args),
      interruptedTurn: (...args: Parameters<CodexLifecycleContext['interruptedTurn']>) =>
        this.reducer.interruptedTurn(...args),
      notification: (...args: Parameters<CodexLifecycleContext['notification']>) =>
        this.notifications.notification(...args),
      requiredControl: (...args: Parameters<CodexLifecycleContext['requiredControl']>) =>
        this.controlLifecycle.requiredControl(...args),
      turnFailure: (...args: Parameters<CodexLifecycleContext['turnFailure']>) =>
        this.reducer.turnFailure(...args),
      unavailable: (...args: Parameters<CodexLifecycleContext['unavailable']>) =>
        this.reducer.unavailable(...args),
      updateItem: (...args: Parameters<CodexLifecycleContext['updateItem']>) =>
        this.reducer.updateItem(...args),
      clearBootstrap: (...args: Parameters<CodexLifecycleContext['clearBootstrap']>) =>
        this.thread.clearBootstrap(...args),
      models: () => this.models.modelOperations,
    });
  }

  constructor(
    cwd: string,
    sessionId: string,
    nativeSession: NativeSessionRefDto,
    options: CodexAdapterOptions,
  ) {
    this.session = new CodexSessionState(cwd, sessionId, nativeSession, options);
    const context = this.componentContext();
    this.controlLifecycle = new CodexControls(context);
    this.models = new CodexModels(context);
    this.thread = new CodexThread(context);
    this.reducer = new CodexReducer(context);
    this.notifications = new CodexNotifications(context);
    this.turnLifecycle = new CodexTurns(context);
  }

  get harnessId(): string {
    return this.session.harnessId;
  }
  get sessionId(): string {
    return this.session.sessionId;
  }

  async start(input: AdapterCreateInput | AdapterOpenInput): Promise<this> {
    await this.thread.start(input);
    return this;
  }
  findAdmission(clientMessageId: string): Promise<CodexAdmission | undefined> {
    return this.turnLifecycle.findAdmission(clientMessageId);
  }

  state(): SessionSnapshotDto {
    this.session.snapshot.capabilities.operationSupport = {
      ...this.session.snapshot.capabilities.operationSupport,
      edit: {
        status:
          this.session.paginatedHistory &&
          !this.session.rewinding &&
          !this.session.historyOmitted &&
          !this.session.disposing &&
          this.session.snapshot.phase === 'idle' &&
          !this.session.activeTurnId &&
          !this.session.submitting &&
          !this.session.controls.size &&
          this.session.modelMutation === 'idle'
            ? 'supported'
            : 'unsupported',
        reason: 'Native rewind requires idle, complete paginated Codex public-profile history',
      },
    };
    return jsonRoundTrip({
      ...this.session.snapshot,
      modelMutation:
        this.session.modelMutation === 'idle'
          ? null
          : {
              status: this.session.modelMutation,
              reason:
                this.session.modelMutation === 'pending'
                  ? 'Native model update is pending; conflicting mutations are blocked'
                  : 'Native model update is uncertain; explicitly reopen to reconcile before mutating',
            },
      pendingInteractions: [...this.session.controls.values()].map((control) => control.request),
    });
  }
  async messages(): Promise<MessageDto[]> {
    return jsonRoundTrip([...this.session.transcript.values()].map((row) => this.thread.editTarget(row)));
  }

  rewind(messageId: string): Promise<void> {
    return this.thread.rewind(messageId);
  }
  subscribe(listener: (event: SessionServiceEvent) => void): () => void {
    this.session.listeners.add(listener);
    return () => {
      this.session.listeners.delete(listener);
    };
  }

  prompt(input: AdapterPromptInput): Promise<PromptReceiptDto> {
    return this.turnLifecycle.prompt(input);
  }

  interrupt(expectedExecutionId: string): Promise<InterruptReceiptDto> {
    return this.turnLifecycle.interrupt(expectedExecutionId);
  }

  respondInteraction(response: InteractionResponseDto): boolean {
    return this.controlLifecycle.respondInteraction(response);
  }
  cancelInteractions(reason: 'timeout' | 'disconnect' | 'disposed'): void {
    return this.controlLifecycle.cancelInteractions(reason);
  }
  async dispose(): Promise<void> {
    if (this.session.disposing) return this.session.rpc?.dispose();
    this.session.disposing = true;
    this.thread.clearBootstrap();
    this.cancelInteractions('disposed');
    await this.session.rpc?.dispose();
    this.session.listeners.clear();
  }

  private live(): CodexTransport {
    if (
      this.session.disposing ||
      !this.session.rpc ||
      this.session.rpc.closed ||
      this.session.snapshot.phase === 'unavailable'
    )
      throw new Error(this.session.snapshot.error ?? 'Codex is unavailable');
    return this.session.rpc;
  }
  private nativeId(): string {
    return requiredString(this.session.snapshot.nativeSession.sessionId, 'thread ID');
  }
  private emit(event: SessionServiceEvent): void {
    if (
      event.type === 'message_start' ||
      event.type === 'message_replace' ||
      event.type === 'message_part' ||
      event.type === 'message_delta'
    ) {
      const id = 'message' in event ? event.message.id : event.messageId;
      const revision = nextTranscriptRevision();
      const message = this.session.transcript.get(id);
      if (message) message.hostRevision = revision;
      if ('message' in event) {
        event.message = this.thread.editTarget(event.message);
        event.message.hostRevision = revision;
      }
      event.hostRevision = revision;
    }
    const wire = jsonRoundTrip(event);
    for (const listener of this.session.listeners) {
      try {
        listener(wire);
      } catch {
        /* Serving listeners are isolated. */
      }
    }
  }
  private emitState(): void {
    this.emit({ type: 'state', state: this.state() });
  }

  private observe(method: string, value?: unknown, bytes?: number): void {
    if (this.session.observations.length >= 32) return;
    const observation: JsonValue = {
      type: 'harness_observation',
      harnessId: this.harnessId,
      sessionId: this.sessionId,
      method: /^[\w/.: -]{1,96}$/.test(method) ? diagnostic(method) : '[unrecognized method]',
      bytes: bytes ?? Buffer.byteLength(JSON.stringify(value ?? null)),
      payloadOmitted: true,
    };
    this.session.observations.push(observation);
    this.emit({ type: 'wire', value: observation });
  }
}
