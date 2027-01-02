import { BindingLedger, loadBindings, type Binding } from './bindingLedger.js';
import { isReservedDraftId } from './draftBindings.js';
import { randomUUID } from 'node:crypto';
import { assertDirectory } from '../shared/fsList.js';
import { SessionServiceError } from './errors.js';
import { sessionTitle } from './title.js';
import type { SessionAdapter } from './native/adapter.js';
import type { SessionSnapshotDto } from './native/dto.js';
import type {
  BaseSessionStateDto,
  InteractionResponseDto,
  JsonValue,
  MessageDto,
  SessionInfoDto,
  SessionServiceEvent,
} from './dto.js';
import { nativeRuntime, projectNativeMessages, projectNativeState } from './nativeProjection.js';
import { NativeDrafts } from './nativeDrafts.js';
import { NativeSettings } from './nativeSettings.js';
import { NativeLiveSessions } from './nativeLiveSessions.js';
import { NativePromptAdmission } from './nativePromptAdmission.js';
import { FollowUpQueue } from './followUpQueue.js';
import type { NativeBindingPort, NativeEventPort, NativeInput } from './nativeRegistryPorts.js';

export interface SessionIdentity {
  sessionId: string;
  sessionFile: string;
  cwd: string;
}

/** Binding authority and public routing. Policy owners never receive this object. */
export class HarnessRegistry {
  private bindings = new Map<string, Binding>();
  private closing = false;
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly ledger: BindingLedger;
  private readonly listeners = new Set<(event: SessionServiceEvent) => void>();
  private loaded?: Promise<void>;
  private readonly sessions: NativeLiveSessions;
  private readonly settings: NativeSettings;
  private readonly drafts: NativeDrafts;
  private readonly admission: NativePromptAdmission;
  private readonly followUps: FollowUpQueue;
  get landingId() {
    return this.drafts.landingId;
  }
  constructor(
    readonly adapters: readonly SessionAdapter[],
    private readonly file: string,
    limits: { preparedDraftIdleMs?: number; maxPreparedDrafts?: number } = {},
  ) {
    this.ledger = new BindingLedger(file);
    const bindings: NativeBindingPort = {
      binding: (id) => this.binding(id),
      adapter: (id) => this.adapter(id),
      persist: (change) => this.persist(change),
      serial: (id, action) => this.serial(id, action),
    };
    const events: NativeEventPort = { closing: () => this.closing, emit: (event) => this.emit(event) };
    this.sessions = new NativeLiveSessions({
      ...bindings,
      ...events,
      owns: (id) => this.owns(id),
      projectState: (state) => this.projectState(state),
      pendingCount: (id) => this.followUps.count(id),
      hasFollowUps: (id) => this.followUps.has(id),
      cancelFollowUps: (id) => this.followUps.cancelFollowUps(id),
      observeAdmission: (handle, event) => this.admission.observe(handle, event),
      observeQueue: (handle, event) => this.followUps.observe(handle, event),
      invalidateSelection: (id) => {
        this.settings.invalidSelections.add(id);
      },
      forgetPolicy: (id) => this.settings.policies.forget(id),
    });
    this.settings = new NativeSettings(
      {
        ...bindings,
        accepted: (handle, expected) => this.sessions.accepted(handle, expected),
        expected: (binding) => this.sessions.expected(binding),
        get: (id) => this.sessions.get(id),
        currentHandle: (id) => this.sessions.current(id),
        isQuarantined: (id) => this.sessions.isQuarantined(id),
        quarantine: (id) => this.sessions.quarantine(id),
        hasFollowUps: (id) => this.followUps.has(id),
        isStopping: (id) => this.sessions.isStopping(id),
        projectState: (state) => this.projectState(state),
        publish: (handle) => this.sessions.publish(handle),
      },
      limits,
    );
    this.drafts = new NativeDrafts({ ...bindings, bindings: () => this.bindings.values() }, this.settings);
    this.admission = new NativePromptAdmission(
      {
        ...bindings,
        ...events,
        currentHandle: (id) => this.sessions.current(id),
        hasHandle: (id) => this.sessions.has(id),
        isQuarantined: (id) => this.sessions.isQuarantined(id),
        quarantine: (id) => this.sessions.quarantine(id),
        hasFollowUps: (id) => this.followUps.has(id),
        isStopping: (id) => this.sessions.isStopping(id),
        expected: (binding) => this.sessions.expected(binding),
        accepted: (handle, expected) => this.sessions.accepted(handle, expected),
        get: (id) => this.sessions.get(id),
        attach: (handle) => this.sessions.attach(handle),
        publish: (handle) => this.sessions.publish(handle),
      },
      this.settings,
    );
    this.followUps = new FollowUpQueue({
      serial: bindings.serial,
      binding: bindings.binding,
      ...events,
      currentHandle: (id) => this.sessions.current(id),
      isQuarantined: (id) => this.sessions.isQuarantined(id),
      quarantine: (id) => this.sessions.quarantine(id),
      isStopping: (id) => this.sessions.isStopping(id),
      isSelectionInvalid: (id) => this.settings.invalidSelections.has(id),
      publish: (handle) => this.sessions.publish(handle),
      admit: (id, input, execution) => this.admission.admit(id, input, execution),
    });
  }
  initialize() {
    this.closing = false;
    return (this.loaded ??= this.load());
  }
  private async load() {
    this.bindings = await loadBindings(this.file);
  }
  owns(id: string) {
    return isReservedDraftId(id) || this.bindings.has(id);
  }
  owner(id: string) {
    const binding = this.bindings.get(id);
    return binding?.retired ? undefined : binding?.harnessId;
  }
  identity(id: string): SessionIdentity {
    const b = this.binding(id);
    return { sessionId: id, sessionFile: `native:${id}`, cwd: b.cwd };
  }
  private binding(id: string) {
    const b = this.bindings.get(id);
    if (!b || b.retired) throw new SessionServiceError('Session is retired or unavailable', 404);
    return b;
  }
  isDraft(id: string) {
    const b = this.bindings.get(id);
    return !!b?.draft && !b.retired;
  }
  isCurrentDraftState(value: {
    sessionId?: unknown;
    creationRevision?: unknown;
    harnessId?: unknown;
    cwd?: unknown;
  }) {
    const b = typeof value.sessionId === 'string' ? this.bindings.get(value.sessionId) : undefined;
    return (
      !!b?.draft &&
      !b.retired &&
      b.revision === value.creationRevision &&
      b.harnessId === value.harnessId &&
      b.cwd === value.cwd
    );
  }
  private adapter(id: string) {
    const a = this.adapters.find((a) => a.harness.id === id && a.harness.enabled && a.harness.available);
    if (!a) throw new SessionServiceError('Session harness is unavailable; no fallback was attempted', 409);
    return a;
  }
  subscribe(listener: (event: SessionServiceEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(event: SessionServiceEvent) {
    for (const f of this.listeners) {
      try {
        f(event);
      } catch {
        /* observers do not own execution */
      }
    }
  }
  private persist(change: (rows: Map<string, Binding>) => void) {
    return this.ledger.commit(
      () => this.bindings,
      change,
      (rows) => {
        this.bindings = rows;
      },
    );
  }
  private serial<T>(id: string, action: () => Promise<T>): Promise<T> {
    const work = (this.queues.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(() => {
        if (this.closing) throw new SessionServiceError('Session service is closing', 503);
        return action();
      });
    this.queues.set(id, work);
    void work
      .finally(() => {
        if (this.queues.get(id) === work) this.queues.delete(id);
      })
      .catch(() => {});
    return work;
  }
  private projectState(state: SessionSnapshotDto): BaseSessionStateDto {
    const b = this.binding(state.sessionId);
    return projectNativeState(state, b, {
      approvalMode: this.settings.policies.view(
        b.id,
        this.sessions.current(b.id),
        state.phase === 'unavailable' ? undefined : state.approvalMode,
      ),
      followUps: this.followUps.messages(state.sessionId),
      invalidSelection: this.settings.invalidSelections.has(state.sessionId),
    });
  }
  async state(id: string) {
    if (this.isDraft(id)) return this.settings.draftState(this.binding(id));
    return this.serial(id, async () => this.projectState((await this.sessions.get(id)).state()));
  }
  // A saved URL bootstraps over HTTP and WebSocket in parallel. Both must
  // resolve the same cold binding; subsequent snapshots remain observational.
  async view(id: string) {
    return !this.sessions.has(id) && !this.isDraft(id) ? this.open(id) : this.state(id);
  }
  runtime(id: string) {
    const h = this.sessions.current(id);
    return h
      ? nativeRuntime(h.state(), this.followUps.count(id))
      : {
          loaded: false,
          isRunning: false,
          isStreaming: false,
          isRetrying: false,
          isCompacting: false,
          pendingMessageCount: 0,
        };
  }
  /** Status is observational: do not resume a cold native session to answer it. */
  settlementRuntime(id: string) {
    const b = this.bindings.get(id);
    if (!b || b.retired || this.closing) return undefined;
    const h = this.sessions.current(id),
      state = h?.state();
    if (state?.phase === 'unavailable') return undefined;
    const pendingMessageCount = this.followUps.count(id);
    if (state && (nativeRuntime(state).isRunning || pendingMessageCount))
      return { sessionId: id, isRunning: true, pendingMessageCount };
    const uncertain = b.materializing || Object.values(b.admissions || {}).includes('pending');
    if (uncertain || (!state && !b.draft)) return undefined;
    return { sessionId: id, isRunning: false, pendingMessageCount: 0 };
  }
  async create(harnessId: string, cwd: string) {
    cwd = await assertDirectory(cwd);
    if (this.closing) throw new SessionServiceError('Session service is closing', 503);
    const sessionId = randomUUID();
    const handle = await this.sessions.accepted(await this.adapter(harnessId).create({ sessionId, cwd }), {
      sessionId,
      harnessId,
      cwd,
    });
    const state = handle.state(),
      now = new Date().toISOString();
    try {
      if (this.closing) throw new SessionServiceError('Session service is closing', 503);
      await this.persist((rows) =>
        rows.set(handle.sessionId, {
          id: handle.sessionId,
          harnessId,
          cwd,
          nativeSession: structuredClone(state.nativeSession),
          created: now,
          modified: now,
        }),
      );
      if (this.closing) throw new SessionServiceError('Session service is closing', 503);
      this.sessions.attach(handle);
      return this.projectState(state);
    } catch (error) {
      await handle.dispose();
      throw error;
    }
  }
  // The binding owns the pi-web display name. No provider-side rename or prompt.
  async rename(id: string, name: string) {
    return this.serial(id, async () => {
      const b = this.binding(id);
      const handle = b.draft ? undefined : await this.sessions.get(id);
      await this.persist((rows) => {
        const row = rows.get(id)!;
        row.name = name.trim() || undefined;
        row.modified = new Date().toISOString();
      });
      const state = handle ? this.projectState(handle.state()) : this.settings.draftState(this.binding(id));
      this.emit({ type: 'wire', value: { type: 'state_changed', ...state } as unknown as JsonValue });
      return state;
    });
  }
  list(): SessionInfoDto[] {
    return [...this.bindings.values()]
      .filter((b) => !b.retired)
      .map((b) => ({
        id: b.id,
        path: `native:${b.id}`,
        harnessId: b.harnessId,
        cwd: b.cwd,
        title: sessionTitle(b.name, b.firstMessage),
        created: b.created,
        modified: b.modified,
        isCurrent: false,
        ...(b.name ? { name: b.name } : {}),
        ...(b.firstMessage ? { firstMessage: b.firstMessage } : {}),
        ...(this.sessions.has(b.id)
          ? { messageCount: this.sessions.current(b.id)!.state().stats.totalMessages }
          : {}),
      }));
  }
  async messages(id: string, liveOnly = false): Promise<MessageDto[]> {
    return this.serial(id, async () => {
      if (this.isDraft(id) || (liveOnly && !this.sessions.has(id))) return [];
      const handle = await this.sessions.get(id),
        rows = await handle.messages();
      return projectNativeMessages(rows);
    });
  }
  initialDraft(harnessId: string, cwd: string) {
    return this.drafts.initialDraft(harnessId, cwd);
  }
  createDraft(harnessId: string, cwd: string, origin?: string, landing = false) {
    return this.drafts.createDraft(harnessId, cwd, origin, landing);
  }
  configureDraft(id: string, harnessId: string, cwd: string, revision?: number) {
    return this.drafts.configureDraft(id, harnessId, cwd, revision);
  }
  discardDraft(id: string) {
    return this.drafts.discardDraft(id);
  }
  replaceDraft(id: string, revision: number | undefined, create: () => Promise<BaseSessionStateDto>) {
    return this.drafts.replaceDraft(id, revision, create);
  }
  prepareModels(id: string, revision: number) {
    return this.settings.prepareModels(id, revision);
  }
  cancelPreparation(id: string, revision: number) {
    return this.settings.cancelPreparation(id, revision);
  }
  models(id: string) {
    return this.settings.models(id);
  }
  setApprovalMode(id: string, revision: string, mode: string) {
    return this.settings.setApprovalMode(id, revision, mode);
  }
  setModel(id: string, provider: string, model: string, thinkingLevel?: string, revision?: number) {
    return this.settings.setModel(id, provider, model, thinkingLevel, revision);
  }
  prompt(id: string, input: NativeInput) {
    return this.followUps.prompt(id, input);
  }
  stop(id: string, expectedExecutionId?: string) {
    return this.sessions.stop(id, expectedExecutionId);
  }
  interactions(id: string) {
    return this.sessions.interactions(id);
  }
  respond(response: InteractionResponseDto) {
    return this.sessions.respond(response);
  }
  async open(id: string) {
    return this.serial(id, async () => {
      if (this.isDraft(id)) return this.settings.draftState(this.binding(id));
      const handle = await this.sessions.reopen(id);
      await this.admission.reconcilePending(this.binding(id), handle);
      await this.sessions.publish(handle);
      this.sessions.clearQuarantine(id);
      return this.projectState(handle.state());
    });
  }
  async dispose() {
    this.closing = true;
    this.followUps.clear();
    const prepared = this.settings.prepared.dispose();
    this.sessions.detachAll();
    await Promise.allSettled([...this.queues.values()]);
    await this.sessions.dispose();
    this.settings.policies.clear();
    await prepared;
    await this.ledger.settled();
  }
}
export { projectNativeCapabilities } from './nativeCapabilities.js';
export { nativeRuntime } from './nativeProjection.js';
