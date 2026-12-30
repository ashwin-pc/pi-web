import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { assertDirectory } from '../shared/fsList.js';
import { validateHandle, type ExpectedIdentity } from '../harnesses/identity.js';
import { SessionServiceError } from './errors.js';
import { sessionTitle } from './title.js';
import { ApprovalModes, applyApprovalMode } from './approvalModes.js';
import { validQuestionResponse } from './native/questions.js';
import { PreparedDrafts, type PreparedDraft } from './preparedDrafts.js';
import { PromptNotSubmittedError } from './promptNotSubmitted.js';
import { editFingerprint, editTargets, planEdit } from './historyEdit.js';
import { createForAdmission, NativeAdmission, releaseRefusedAdmission } from './nativeAdmission.js';
import { NativePromptRejectedError, type SessionAdapter, type SessionHandle } from './native/adapter.js';
import type { NativeSessionRefDto, SessionSnapshotDto } from './native/dto.js';
import type { BaseSessionStateDto, InteractionResponseDto, JsonValue, MessageDto, SessionInfoDto, SessionServiceEvent } from './dto.js';

interface Binding { editReceipts?: Record<string, string>; landing?: true; draft?: boolean; retired?: boolean; revision?: number; materializing?: boolean; firstSubmissionId?: string; draftModel?: import('./dto.js').ModelDto; admissions?: Record<string, 'pending' | 'accepted'>; selectedModel?: string; selectedThinkingLevel?: string; id: string; harnessId: string; nativeSession: NativeSessionRefDto; cwd: string; name?: string; firstMessage?: string; created: string; modified: string }
type NativeInput = Omit<import('./dto.js').SessionPromptInput, 'mode'> & { mode?: string };
interface FollowUps { after: string; ready: boolean; scheduled: boolean; items: NativeInput[] }
export interface SessionIdentity { sessionId: string; sessionFile: string; cwd: string }
export class HarnessRegistry {
 private bindings = new Map<string, Binding>();
 private landing?: { id: string; harnessId: string; cwd: string };
 get landingId() { return this.landing?.id; }
 private readonly live = new Map<string, SessionHandle>();
 private readonly dispatches = new WeakMap<SessionHandle, NativeAdmission>();
 private readonly subscriptions = new Map<string, () => void>();
 private closing = false;
 private readonly queues = new Map<string, Promise<unknown>>();
 // Like Pi, pending text belongs to the live session, not the on-disk binding.
 private readonly followUps = new Map<string, FollowUps>();
 private readonly stopping = new Map<string, string>();
 private readonly quarantined = new Set<string>();
 private readonly invalidSelections = new Set<string>();
 private writing: Promise<void> = Promise.resolve();
 private readonly listeners = new Set<(event: SessionServiceEvent) => void>();
 private loaded?: Promise<void>;
 private readonly prepared: PreparedDrafts;
 private readonly policies = new ApprovalModes();
 constructor(readonly adapters: readonly SessionAdapter[], private readonly file: string, limits: { preparedDraftIdleMs?: number; maxPreparedDrafts?: number } = {}) { this.prepared = new PreparedDrafts(limits.preparedDraftIdleMs, limits.maxPreparedDrafts); }
 initialize() { this.closing = false; return this.loaded ??= this.load(); }
 private async load() {
  let value: unknown;
  try { value = JSON.parse(await readFile(this.file, 'utf8')); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
  const data = value as { version?: unknown; bindings?: unknown; drafts?: unknown };
  if (data?.version !== 1 || !Array.isArray(data.bindings) || (data.drafts !== undefined && !Array.isArray(data.drafts))) throw new Error('Invalid native harness bindings');
  for (const row of [...data.bindings, ...(Array.isArray(data.drafts) ? data.drafts : [])]) {
   if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !/^[a-f0-9-]{36}$/.test(row.id) || typeof row.harnessId !== 'string' || !row.harnessId || typeof row.cwd !== 'string' || typeof row.created !== 'string' || typeof row.modified !== 'string' || row.nativeSession?.harnessId !== row.harnessId || (!row.draft && typeof row.nativeSession.sessionId !== 'string') || this.bindings.has(row.id)) throw new Error('Invalid native harness binding');
   if (row.landing !== undefined && row.landing !== true) throw new Error('Invalid startup draft metadata');
   if ((row.draft !== undefined && typeof row.draft !== 'boolean') || (row.retired !== undefined && typeof row.retired !== 'boolean') || (row.materializing !== undefined && typeof row.materializing !== 'boolean') || (row.draft && (!Number.isSafeInteger(row.revision) || row.revision < 0 || !row.admissions))) throw new Error('Invalid deferred session metadata');
   if (row.admissions !== undefined && (!row.admissions || typeof row.admissions !== 'object' || Array.isArray(row.admissions) || Object.keys(row.admissions).length > 4096 || Object.entries(row.admissions).some(([key, status]) => !key || key.length > 128 || !['pending', 'accepted'].includes(String(status))))) throw new Error('Invalid durable session admission ledger');
   if (row.editReceipts !== undefined && (!row.editReceipts || typeof row.editReceipts !== 'object' || Array.isArray(row.editReceipts) ||
       Object.entries(row.editReceipts).some(([key, hash]) => row.admissions?.[key] !== 'accepted' || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)))) throw new Error('Invalid edit receipt');
   if (row.firstSubmissionId !== undefined && (typeof row.firstSubmissionId !== 'string' || !row.firstSubmissionId || row.firstSubmissionId.length > 128 || !Object.prototype.hasOwnProperty.call(row.admissions || {}, row.firstSubmissionId))) throw new Error('Invalid first-admission receipt');
   if (row.selectedThinkingLevel !== undefined && (!row.selectedModel || typeof row.selectedThinkingLevel !== 'string' || !row.selectedThinkingLevel || row.selectedThinkingLevel.length > 128)) throw new Error('Invalid saved reasoning level');
   this.bindings.set(row.id, structuredClone(row));
  }
 }
 owns(id: string) { return this.bindings.has(id); }
 owner(id: string) { return this.bindings.get(id)?.harnessId; }
 identity(id: string): SessionIdentity { const b = this.binding(id); return { sessionId: id, sessionFile: `native:${id}`, cwd: b.cwd }; }
 private binding(id: string) { const b = this.bindings.get(id); if (!b || b.retired) throw new SessionServiceError('Session is retired or unavailable', 404); return b; }
 isDraft(id: string) { const b = this.bindings.get(id); return !!b?.draft && !b.retired; }
 isCurrentDraftState(value: { sessionId?: unknown; creationRevision?: unknown; harnessId?: unknown; cwd?: unknown }) { const b = typeof value.sessionId === 'string' ? this.bindings.get(value.sessionId) : undefined; return !!b?.draft && !b.retired && b.revision === value.creationRevision && b.harnessId === value.harnessId && b.cwd === value.cwd; }
 private adapter(id: string) { const a = this.adapters.find(a => a.harness.id === id && a.harness.enabled && a.harness.available); if (!a) throw new SessionServiceError('Session harness is unavailable; no fallback was attempted', 409); return a; }
 subscribe(listener: (event: SessionServiceEvent) => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
 private emit(event: SessionServiceEvent) { for (const f of this.listeners) { try { f(event); } catch { /* observers do not own execution */ } } }
 private persist(change: (rows: Map<string, Binding>) => void) {
  const next = this.writing.then(async () => {
   const rows = structuredClone(this.bindings); change(rows);
   await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
   const tmp = `${this.file}.${randomUUID()}.tmp`;
   const all = [...rows.values()], drafts = all.filter(b => b.draft);
   // Older readers still see only real native identities; deferred metadata is additive.
   await writeFile(tmp, JSON.stringify({ version: 1, bindings: all.filter(b => !b.draft), ...(drafts.length ? { drafts } : {}) }), { mode: 0o600 });
   await rename(tmp, this.file); this.bindings = rows;
  }); this.writing = next.catch(() => {}); return next;
 }
 private serial<T>(id: string, action: () => Promise<T>): Promise<T> {
  const work = (this.queues.get(id) ?? Promise.resolve()).catch(() => {}).then(() => { if (this.closing) throw new SessionServiceError('Session service is closing', 503); return action(); }); this.queues.set(id, work);
  void work.finally(() => { if (this.queues.get(id) === work) this.queues.delete(id); }).catch(() => {}); return work;
 }
 private attach(handle: SessionHandle) {
  this.subscriptions.get(handle.sessionId)?.();
  this.live.set(handle.sessionId, handle);
  let pending = false, dirty = false;
  this.subscriptions.set(handle.sessionId, handle.subscribe(event => {
   if (this.closing || this.live.get(handle.sessionId) !== handle) return;
   const id = handle.sessionId, queue = this.followUps.get(id);
   const dispatch = this.dispatches.get(handle);
   if (dispatch?.observe(event)) {
    void this.serial(id, async () => {
     if (this.live.get(id) !== handle || this.dispatches.get(handle) !== dispatch || !dispatch.proven()) return;
     await this.confirmAdmission(handle, dispatch);
    }).catch(() => {
     if (!this.closing) this.emit({ type: 'error', sessionId: id, error: 'Could not save native completion. Check the conversation; do not resubmit.' });
    });
   }
   if (event.type === 'execution_terminal') {
    if (this.stopping.get(id) === event.terminal.executionId) this.stopping.delete(id);
    if (queue?.after === event.terminal.executionId) {
     if (event.terminal.outcome === 'succeeded') queue.ready = true;
     else this.cancelFollowUps(id);
    }
   }
   if (queue && this.followUps.has(id) && (queue.ready || event.type === 'state')) {
    const phase = handle.state().phase;
    if (phase === 'unavailable' || phase === 'error') this.cancelFollowUps(id);
    else if (queue.ready && phase === 'idle' && !queue.scheduled) this.scheduleNext(handle, queue);
   }
   if (event.type === 'error') this.emit({ type: 'error', sessionId: handle.sessionId, error: event.error });
   if (event.type === 'interaction' || event.type === 'interaction_resolved') this.emit({ type: 'wire', value: { type: 'interactions_changed', sessionId: handle.sessionId } });
   dirty = true; if (pending) return; pending = true;
   void (async () => {
    try { while (dirty) { dirty = false; await this.publish(handle); } }
    catch { this.quarantined.add(handle.sessionId); this.emit({ type: 'error', sessionId: handle.sessionId, error: 'Native state persistence failed. Do not resubmit; explicitly reopen this session.' }); }
    finally { pending = false; }
   })();
  }));
 }
 private expected(b: Binding): ExpectedIdentity {
  return { sessionId: b.id, harnessId: b.harnessId, cwd: b.cwd, nativeId: b.nativeSession.sessionId };
 }
 private async accepted(handle: SessionHandle, expected: ExpectedIdentity) {
  try { validateHandle(handle, expected); return handle; }
  catch (error) {
   if (this.live.get(handle.sessionId) !== handle) await handle.dispose();
   throw error;
  }
 }
 private async get(id: string, explicit = false) {
  const live = this.live.get(id); if (live) return live;
  const b = this.binding(id), adapter = this.adapter(b.harnessId);
  const coldOpen = adapter.harness.capabilities.lifecycle?.coldOpen;
  // A driver with no blanket reopen guarantee may have verified this particular
  // completed history. Never probe legacy or in-flight sessions by ID alone.
  const witness = b.nativeSession.replayWitness;
  const verifyReplay = coldOpen?.status === 'deferred' && b.nativeSession.status === 'resumable' &&
    typeof witness === 'string' && witness.length > 0 && witness.length <= 128 && !Object.values(b.admissions ?? {}).includes('pending');
  // A lost first execution predating witnesses requires independent native
  // corroboration. Only explicit open may attempt it, never state, Send or a retry.
  const recover = explicit && !!adapter.recoverInterrupted && coldOpen?.status === 'deferred' && !witness && !b.materializing &&
    b.nativeSession.status === 'unavailable' && b.nativeSession.persistence === 'persistent' && !!b.firstMessage && b.firstMessage.length < 240 &&
    !!b.firstSubmissionId && b.admissions?.[b.firstSubmissionId] === 'accepted' && Object.keys(b.admissions).length === 1 && !b.editReceipts;
  if (coldOpen && coldOpen.status !== 'supported' && !verifyReplay && !recover) throw new SessionServiceError(`This ${adapter.harness.name} session is live-only in pi-web. Its original agent connection is no longer available, so it cannot be reopened here. Choose New session from Session actions to start a separate conversation. The original session has not been replaced.`, 501);
  let h: SessionHandle | undefined;
  try {
   const input = { sessionId: id, cwd: b.cwd, nativeSession: structuredClone(b.nativeSession) };
   h = await this.accepted(await (recover ? adapter.recoverInterrupted!(input, b.firstMessage!) : adapter.open(input)), this.expected(b));
   if (verifyReplay || recover) {
    const state = h.state(), messages = await h.messages();
    if (state.phase !== 'idle' || state.activeExecution || state.pendingInteractions.length || state.nativeSession.status !== 'resumable' || !state.nativeSession.replayWitness || !messages.length ||
        (recover ? messages.length !== 2 || messages[0]?.role !== 'user' || messages[0].text !== b.firstMessage || messages[1]?.role !== 'assistant' || !messages[1].interrupted : state.nativeSession.replayWitness !== witness)) throw new Error('Missing verified history');
   }
  } catch (error) {
   if (!verifyReplay && !recover) throw error;
   await h?.dispose();
   throw new SessionServiceError(`Could not verify the complete ${adapter.harness.name} history. The original session has not been replaced. Check the original agent profile or choose New session.`, 409);
  }
  try {
   if (b.selectedModel && h.state().phase === 'idle') {
    if (!h.modelOperations?.supportsSelection()) throw new Error('Saved model selection cannot be restored by this adapter');
    await h.modelOperations.select({ kind: 'native', model: b.selectedModel, thinkingLevel: b.selectedThinkingLevel });
   }
  } catch { this.invalidSelections.add(id); }
  this.attach(h); return h;
 }
 private async publish(handle: SessionHandle) {
  if (this.closing || this.live.get(handle.sessionId) !== handle) return;
  const prior = this.binding(handle.sessionId), snapshot = validateHandle(handle, this.expected(prior));
  if (JSON.stringify(snapshot.nativeSession) !== JSON.stringify(prior.nativeSession)) await this.persist(rows => { const b = rows.get(handle.sessionId)!; b.nativeSession = structuredClone(snapshot.nativeSession); b.modified = new Date().toISOString(); });
  if (this.closing || this.live.get(handle.sessionId) !== handle) return;
  this.emit({ type: 'wire', value: { type: 'state_changed', ...this.projectState(snapshot), runtime: nativeRuntime(snapshot, this.followUps.get(handle.sessionId)?.items.length), webContributions: [] } as unknown as JsonValue });
  this.emit({ type: 'wire', value: { type: 'session_transcript_changed', sessionId: handle.sessionId } });
 }
 private projectState(state: SessionSnapshotDto): BaseSessionStateDto {
  const b = this.binding(state.sessionId);
  const name = b.name || state.sessionName;
  return { cwd: state.cwd, sessionId: state.sessionId, sessionFile: `native:${state.sessionId}`, harnessId: state.harnessId,
   sessionTitle: sessionTitle(name, b.firstMessage), ...(name ? { sessionName: name } : {}),
   capabilities: projectNativeCapabilities(state.capabilities),
   approvalMode: this.policies.view(b.id, this.live.get(b.id), state.phase === 'unavailable' ? undefined : state.approvalMode),
   queue: { steering: [], followUp: this.followUps.get(state.sessionId)?.items.map(item => item.message) ?? [] },
   isStreaming: nativeRuntime(state).isRunning, isRetrying: false, isCompacting: false,
   ...(state.activeExecution ? { activeExecution: { id: state.activeExecution.id } } : {}),
   isCreationDraft: false, creationLocked: Object.values(b.admissions || {}).includes('pending'),
   ...(b.firstSubmissionId ? { creationSubmission: { id: b.firstSubmissionId, status: b.admissions?.[b.firstSubmissionId] || 'pending' } } : {}),
   pendingModel: state.pendingModel ?? null, modelSelectionInvalid: this.invalidSelections.has(state.sessionId),
   ...(state.model ? { model: state.model } : {}), thinkingLevel: state.thinkingLevel ?? state.nativeSettings?.reasoningEffort ?? '', thinkingLevels: state.thinkingLevels ?? [], stats: { ...state.stats, conversationMessages: state.stats.totalMessages },
   ...(this.invalidSelections.has(state.sessionId) ? { error: 'Saved model selection is unavailable. Choose an available model before sending another prompt; history remains accessible.' } : state.error ? { error: state.error } : {}),
  };
 }
 async state(id: string) { if (this.isDraft(id)) return this.draftState(this.binding(id)); return this.serial(id, async () => this.projectState((await this.get(id)).state())); }
 // A saved URL bootstraps over HTTP and WebSocket in parallel. Both must
 // resolve the same cold binding; subsequent snapshots remain observational.
 async view(id: string) {
  return !this.live.has(id) && !this.isDraft(id) ? this.open(id) : this.state(id);
 }
 runtime(id: string) { const h = this.live.get(id); return h ? nativeRuntime(h.state(), this.followUps.get(id)?.items.length) : { loaded: false, isRunning: false, isStreaming: false, isRetrying: false, isCompacting: false, pendingMessageCount: 0 }; }
 /** Status is observational: do not resume a cold native session to answer it. */
 settlementRuntime(id: string) {
  const b = this.bindings.get(id); if (!b || b.retired || this.closing) return undefined;
  const h = this.live.get(id), state = h?.state();
  if (state?.phase === 'unavailable') return undefined;
  const pendingMessageCount = this.followUps.get(id)?.items.length ?? 0;
  if (state && (nativeRuntime(state).isRunning || pendingMessageCount)) return { sessionId: id, isRunning: true, pendingMessageCount };
  const uncertain = b.materializing || Object.values(b.admissions || {}).includes('pending');
  if (uncertain || !state && !b.draft) return undefined;
  return { sessionId: id, isRunning: false, pendingMessageCount: 0 };
 }
 private preparedSelectionApplied(b: Binding, prepared: PreparedDraft | undefined) {
  if (!b.selectedModel || !prepared || prepared.retirementUnconfirmed || prepared.appliedModel !== b.selectedModel || this.invalidSelections.has(b.id)) return false;
  const state = prepared.handle.state();
  return state.model?.id === b.selectedModel && (!b.selectedThinkingLevel || state.thinkingLevel === b.selectedThinkingLevel);
 }
 private draftState(b: Binding): BaseSessionStateDto {
  const adapter = this.adapter(b.harnessId), prepared = this.prepared.peek(b.id), observed = prepared?.retirementUnconfirmed ? undefined : prepared?.handle.state();
  const thinkingLevels = observed?.thinkingLevels ?? b.draftModel?.thinkingLevels ?? [];
  return { sessionId: b.id, sessionFile: `native:${b.id}`, cwd: b.cwd, harnessId: b.harnessId, sessionTitle: sessionTitle(b.name, b.firstMessage), ...(b.name ? { sessionName: b.name } : {}),
   isCreationDraft: true, creationRevision: b.revision || 0, creationLocked: !!b.materializing,
   approvalMode: this.policies.view(b.id, prepared?.handle, observed?.approvalMode ?? this.policies.catalog(b.id), b.revision || 0),
   ...(b.firstSubmissionId ? { creationSubmission: { id: b.firstSubmissionId, status: b.admissions?.[b.firstSubmissionId] || 'pending' } } : {}),
   thinkingLevels, thinkingLevel: observed?.thinkingLevel ?? b.selectedThinkingLevel ?? b.draftModel?.defaultThinkingLevel ?? '',
   capabilities: { ...projectNativeCapabilities(adapter.harness.capabilities), thinkingLevel: thinkingLevels.length > 0, models: !!adapter.modelCatalog || !!adapter.prepareDraft, modelPreparation: !!adapter.prepareDraft, cwdChange: !b.materializing },
   isStreaming: false, isRetrying: false, isCompacting: false, ...(observed?.model ? { model: observed.model } : {}),
   pendingModel: this.preparedSelectionApplied(b, prepared) ? null : b.draftModel ?? null,
   modelSelectionInvalid: this.invalidSelections.has(b.id) || !!prepared?.retirementUnconfirmed,
   ...(prepared?.retirementUnconfirmed ? { error: 'Native draft retirement is unconfirmed; inspect owned setup before retrying' } : this.invalidSelections.has(b.id) ? { error: 'Saved model selection is unavailable. Choose an advertised model before sending.' } : {}),
   stats: { userMessages: 0, assistantMessages: 0, toolResults: 0, totalMessages: 0, conversationMessages: 0 },
   ...(b.materializing ? { error: 'First submission is pending or uncertain; it will never be automatically replayed.' } : {}),
  };
 }
 private async preparedFor(b: Binding, restore = true): Promise<PreparedDraft> {
  const adapter = this.adapter(b.harnessId);
  if (!adapter.prepareDraft) throw new SessionServiceError('This harness does not require retained draft setup', 400);
  const prior = this.prepared.peek(b.id);
  if (prior && (prior.handle.state().phase === 'unavailable' || prior.handle.modelOperations?.mutationState() === 'uncertain')) await this.prepared.release(b.id);
  const prepared = await this.prepared.acquire(b.id, JSON.stringify([b.harnessId, b.cwd]), async signal => this.accepted(await adapter.prepareDraft!({ sessionId: b.id, cwd: b.cwd, signal }), this.expected(b)));
  try {
   const ops = prepared.handle.modelOperations;
   if (!ops?.supportsSelection() || prepared.handle.state().phase !== 'idle') throw new SessionServiceError('Native session did not advertise an available model catalog; no prompt was sent', 409);
   if (restore && b.selectedModel) {
    const catalog = await ops.list();
    if (!catalog.models.some(model => model.id === b.selectedModel)) { this.invalidSelections.add(b.id); return prepared; }
    if (!this.preparedSelectionApplied(b, prepared)) {
     this.invalidSelections.add(b.id); await ops.select({ kind: 'native', model: b.selectedModel, thinkingLevel: b.selectedThinkingLevel }); prepared.appliedModel = b.selectedModel;
    }
    this.invalidSelections.delete(b.id);
   }
   const policy = this.policies.draft(b.id);
   if (policy) await applyApprovalMode(prepared.handle, policy);
   return prepared;
  } catch (error) { await this.prepared.release(b.id); throw error; }
 }
 async prepareModels(id: string, revision: number) { return this.serial(id, async () => {
  const b = this.binding(id);
  if (!b.draft || b.materializing || revision !== (b.revision || 0)) throw new SessionServiceError('Draft configuration changed; no setup was started', 409);
  try { await this.preparedFor(b); return this.draftState(this.binding(id)); }
  finally { this.prepared.idle(id); }
 }); }
 async cancelPreparation(id: string, revision: number) {
  const prior = this.binding(id);
  if (!prior.draft || prior.materializing || revision !== (prior.revision || 0)) throw new SessionServiceError('Draft admission prevents setup cancellation', 409);
  this.prepared.cancelPreparing(id);
  return this.serial(id, async () => { const b = this.binding(id); if (!b.draft || b.materializing || revision !== (b.revision || 0)) throw new SessionServiceError('Draft configuration changed', 409); await this.prepared.release(id); return this.draftState(b); });
 }
 // Reuse only the untouched startup draft, never select an arbitrary user's
 // draft or start/replay a native conversation because the server booted.
 async initialDraft(harnessId: string, cwd: string) {
  const draft = [...this.bindings.values()].find(b => b.landing && b.draft && b.harnessId === harnessId && b.cwd === cwd && !b.retired && !b.materializing && !b.name && !b.revision && !b.firstSubmissionId);
  const state = draft ? this.draftState(draft) : await this.createDraft(harnessId, cwd, undefined, true);
  this.landing = { id: state.sessionId, harnessId, cwd: state.cwd };
  return state;
 }
 private emptyBinding(harnessId: string, cwd: string, landing: boolean): Binding {
  const now = new Date().toISOString();
  return { id: randomUUID(), harnessId, cwd, draft: true, ...(landing ? { landing: true } : {}), revision: 0, admissions: {}, nativeSession: { harnessId, persistence: 'persistent', status: 'unmaterialized' }, created: now, modified: now };
 }
 private async retireDraft(id: string) {
  await this.prepared.release(id); this.policies.forget(id);
  // Rotate the implicit entry point in the SAME write. An explicit bookmark
  // for the retired ID must still fail, never follow another user's switch.
  const landing = this.landing?.id === id ? this.landing : undefined;
  const next = landing && this.emptyBinding(landing.harnessId, landing.cwd, true);
  await this.persist(rows => {
   rows.get(id)!.retired = true;
   if (next) rows.set(next.id, next);
  });
  if (landing && next) landing.id = next.id;
  this.invalidSelections.delete(id);
 }
 async createDraft(harnessId: string, cwd: string, origin?: string, landing = false) { return this.serial(`draft:${origin || randomUUID()}`, async () => {
  this.adapter(harnessId); cwd = await assertDirectory(cwd);
  const b = this.emptyBinding(harnessId, cwd, landing);
  await this.persist(rows => rows.set(b.id, b)); return this.draftState(b);
 }); }
 async configureDraft(id: string, harnessId: string, cwd: string, revision?: number) {
  const prior = this.binding(id); this.adapter(harnessId);
  if (prior.draft && !prior.materializing && (revision === undefined || revision === (prior.revision || 0))) this.prepared.cancelPreparing(id);
  return this.serial(id, async () => {
  const b = this.binding(id); this.adapter(harnessId);
  if (!b.draft || b.materializing || (revision !== undefined && revision !== (b.revision || 0))) throw new SessionServiceError('Session selection is no longer editable; refresh before continuing', 409);
  cwd = await assertDirectory(cwd);
  await this.prepared.release(id); this.invalidSelections.delete(id); this.policies.forget(id);
  await this.persist(rows => { const row = rows.get(id)!; if (row.harnessId !== harnessId) { delete row.selectedModel; delete row.selectedThinkingLevel; delete row.draftModel; } row.harnessId = harnessId; row.nativeSession = { harnessId, persistence: 'persistent', status: 'unmaterialized' }; row.cwd = cwd; row.revision = (row.revision || 0) + 1; });
  return this.draftState(this.binding(id));
 }); }
 async discardDraft(id: string) { const prior = this.binding(id); if (prior.draft && !prior.materializing) this.prepared.cancelPreparing(id); return this.serial(id, async () => { const b = this.binding(id); if (!b.draft || b.materializing) throw new SessionServiceError('Session admission prevents draft removal', 409); await this.retireDraft(id); return { id, disposition: 'deleted' as const }; }); }
 async replaceDraft(id: string, revision: number | undefined, create: () => Promise<BaseSessionStateDto>) { const prior = this.binding(id); if (prior.draft && !prior.materializing && (revision === undefined || revision === (prior.revision || 0))) this.prepared.cancelPreparing(id); return this.serial(id, async () => {
  const b = this.binding(id); if (!b.draft || b.materializing || (revision !== undefined && revision !== (b.revision || 0))) throw new SessionServiceError('Session is no longer an editable empty draft', 409);
  const next = await create(); await this.retireDraft(id); return next;
 }); }
 async create(harnessId: string, cwd: string) {
  cwd = await assertDirectory(cwd);
  if (this.closing) throw new SessionServiceError('Session service is closing', 503);
  const sessionId = randomUUID();
  const handle = await this.accepted(await this.adapter(harnessId).create({ sessionId, cwd }), { sessionId, harnessId, cwd });
  const state = handle.state(), now = new Date().toISOString();
  try { if (this.closing) throw new SessionServiceError('Session service is closing', 503); await this.persist(rows => rows.set(handle.sessionId, { id: handle.sessionId, harnessId, cwd, nativeSession: structuredClone(state.nativeSession), created: now, modified: now })); if (this.closing) throw new SessionServiceError('Session service is closing', 503); this.attach(handle); return this.projectState(state); }
  catch (error) { await handle.dispose(); throw error; }
 }
 // The binding owns the pi-web display name. No provider-side rename or prompt.
 async rename(id: string, name: string) { return this.serial(id, async () => {
  const b = this.binding(id);
  const handle = b.draft ? undefined : await this.get(id);
  await this.persist(rows => {
   const row = rows.get(id)!;
   row.name = name.trim() || undefined;
   row.modified = new Date().toISOString();
  });
  const state = handle ? this.projectState(handle.state()) : this.draftState(this.binding(id));
  this.emit({ type: 'wire', value: { type: 'state_changed', ...state } as unknown as JsonValue });
  return state;
 }); }
 async open(id: string) { return this.serial(id, async () => {
  if (this.isDraft(id)) return this.draftState(this.binding(id));
  const live = this.live.get(id);
  if (live && (live.state().phase === 'unavailable' || this.quarantined.has(id))) {
   if (live.state().activeExecution || live.state().pendingInteractions.length || this.followUps.has(id)) throw new SessionServiceError('This session still has pending work.', 409);
   this.subscriptions.get(id)?.(); this.subscriptions.delete(id);
   await live.dispose();
   if (live.retirementConfirmed?.() === false) throw new SessionServiceError('Could not confirm the original agent stopped.', 409);
   this.live.delete(id); this.policies.forget(id);
  }
  const handle = await this.get(id, true); await this.publish(handle); this.quarantined.delete(id); return this.projectState(handle.state());
 }); }
 list(): SessionInfoDto[] { return [...this.bindings.values()].filter(b => !b.retired).map(b => ({ id: b.id, path: `native:${b.id}`, harnessId: b.harnessId, cwd: b.cwd, title: sessionTitle(b.name, b.firstMessage), created: b.created, modified: b.modified, isCurrent: false, ...(b.name ? { name: b.name } : {}), ...(b.firstMessage ? { firstMessage: b.firstMessage } : {}), ...(this.live.has(b.id) ? { messageCount: this.live.get(b.id)!.state().stats.totalMessages } : {}) })); }
 async messages(id: string, liveOnly = false): Promise<MessageDto[]> { return this.serial(id, async () => {
  if (this.isDraft(id) || (liveOnly && !this.live.has(id))) return [];
  const handle = await this.get(id), rows = await handle.messages(); const result: MessageDto[] = [];
  const targets = editTargets(handle, rows);
  for (const row of rows) {
   const parts = row.parts ?? [], text = parts.filter(p => p.type === 'text').map(p => p.text).join('\n');
   const tools = parts.filter(p => p.type === 'toolCall');
   // Preserve native ordering and thinking rather than flattening everything into prose.
   // This is display content, not a fabricated Pi SDK message/event.
   const content = parts.map(p => p.type === 'toolCall'
    ? { type: p.type, id: p.toolCallId, toolName: p.toolName, args: p.args,
        ...(p.presentation?.kind === 'inline-question' && !p.result ? { status: p.status, presentation: p.presentation.kind }
         : p.status === 'completed' && !p.result ? { status: p.status } : {}) }
    : JSON.parse(JSON.stringify(p))) as JsonValue;
   const common = { entryId: row.id, text, content, ...(row.errorMessage ? { errorMessage: row.errorMessage } : {}) };
   if (row.role === 'user') result.push({ role: 'user', ...common, ...(targets.has(row) ? { editTarget: targets.get(row) } : {}) });
   else result.push({ role: 'assistant', ...common, isError: row.status === 'error', ...(row.stopped ? { stopped: true } : {}), ...(row.interrupted ? { interrupted: true } : {}), toolCalls: tools.map(p => ({ id: p.toolCallId, toolName: p.toolName, args: p.args })) });
   for (const tool of tools) if (tool.result) {
    const text = tool.result.parts.map(p => p.type === 'text' ? p.text : '[image]').join('\n');
    result.push({ role: 'toolResult', entryId: `${row.id}:${tool.toolCallId}:result`, toolCallId: tool.toolCallId, toolName: tool.toolName, toolArgs: tool.args, isError: tool.result.isError, text,
     ...(tool.presentation?.kind === 'unified-diff' ? { toolDiff: { format: 'unified' as const } }
      : tool.presentation?.kind === 'edit-diff' && tool.presentation.result ? { toolDiff: { format: 'edit' as const, change: tool.presentation.result } } : {}),
     content: JSON.parse(JSON.stringify(tool.result.parts)) as JsonValue, ...(tool.result.details !== undefined ? { details: tool.result.details } : {}),
     ...(tool.result.isError ? { errorMessage: text.trim() || (tool.status === 'cancelled' ? 'Tool cancelled.' : 'Tool failed without returning output.') } : {}) });
   }
  } return result;
 }); }
 private cancelFollowUps(id: string) {
  const queue = this.followUps.get(id);
  this.followUps.delete(id);
  if (queue?.items.length) this.emit({ type: 'error', sessionId: id, error: `Turn did not finish. ${queue.items.length} queued follow-up(s) were not sent.` });
 }
 private scheduleNext(handle: SessionHandle, queue: FollowUps) {
  const id = handle.sessionId;
  queue.scheduled = true;
  void this.serial(id, async () => {
   if (this.live.get(id) !== handle || this.followUps.get(id) !== queue) return;
   if (handle.state().phase !== 'idle') { this.cancelFollowUps(id); await this.publish(handle); return; }
   const next = queue.items.shift()!;
   const executionId = randomUUID();
   if (!queue.items.length) this.followUps.delete(id);
   else { queue.ready = false; queue.scheduled = false; queue.after = executionId; }
   // Re-enter normal admission, not the adapter directly. Never replay an uncertain send.
   await this.admit(id, next, executionId);
  }).catch(() => {
   if (this.closing) return;
   this.cancelFollowUps(id);
   this.emit({ type: 'error', sessionId: id, error: 'Could not confirm queued follow-up delivery. Check the conversation before resending.' });
   void this.publish(handle).catch(() => this.quarantined.add(id));
  });
 }
 async prompt(id: string, input: NativeInput): Promise<{ sessionId: string; admission?: 'confirmed' }> {
  return this.serial(id, async () => {
   if (input.editTarget?.effect === 'branch') throw new PromptNotSubmittedError('This edit cannot create a branch. Reload and choose the message again.');
   if (input.editTarget && (input.editTarget.sessionId !== id || this.isDraft(id) || !input.clientMessageId || input.attachments.length ||
       input.expectedExecutionId !== undefined || input.waitFor || input.creationRevision !== undefined || input.commandEcho || input.message.length > 64000)) {
    throw new PromptNotSubmittedError('This message cannot replace a previous turn.', 400);
   }
   if (input.expectedExecutionId !== undefined) {
    const h = this.live.get(id), state = h?.state();
    if (!h || !state?.activeExecution || state.activeExecution.id !== input.expectedExecutionId || state.phase !== 'running' || this.stopping.has(id) || this.quarantined.has(id) || this.invalidSelections.has(id)) throw new SessionServiceError('The active turn changed. Review your follow-up before sending.', 409);
    if (input.mode !== 'followUp' || !input.clientMessageId || input.attachments.length || !input.message.trim() || input.message.length > 64000 || input.creationRevision !== undefined || input.waitFor) throw new SessionServiceError('Only plain-text follow-ups can be queued', 409);
    const queue = this.followUps.get(id) ?? { after: input.expectedExecutionId, ready: false, scheduled: false, items: [] as NativeInput[] };
    if (queue.after !== input.expectedExecutionId || queue.ready) throw new SessionServiceError('The current queue is settling', 409);
    const admissions = this.binding(id).admissions;
    if (queue.items.some(item => item.clientMessageId === input.clientMessageId) || admissions?.[input.clientMessageId] === 'accepted') return { sessionId: id };
    if (admissions && (Object.values(admissions).includes('pending') || Object.keys(admissions).length + queue.items.length >= 4096)) throw new SessionServiceError('Cannot admit a follow-up in the current session state', 409);
    if (queue.items.length >= 16) throw new SessionServiceError('Follow-up queue is full', 409);
    queue.items.push({ ...input, expectedExecutionId: undefined });
    this.followUps.set(id, queue);
    await this.publish(h);
    return { sessionId: id };
   }
   if (this.followUps.has(id)) throw new SessionServiceError('A queued follow-up is pending', 409);
   return this.admit(id, input, randomUUID());
  });
 }
 private async admit(id: string, input: NativeInput, executionId: string) {
   let b = this.binding(id);
   const receiptId = input.clientMessageId;
   const fingerprint = input.editTarget ? editFingerprint(input.editTarget, input.message) : undefined;
   if (b.admissions) {
    // Legacy directly-created sessions still accept ordinary id-less sends.
    if (!receiptId && (b.draft || b.firstSubmissionId)) throw new SessionServiceError('A clientMessageId is required for deferred-session admission', 400);
    if (receiptId && b.admissions[receiptId] === 'accepted') {
     const prior = b.editReceipts && Object.hasOwn(b.editReceipts, receiptId) ? b.editReceipts[receiptId] : undefined;
     if (prior !== fingerprint) throw new PromptNotSubmittedError('That submission ID is already used for a different request. Check the conversation.');
     return { sessionId: id, admission: 'confirmed' as const };
    }
    if (Object.values(b.admissions).includes('pending') || b.materializing) throw new SessionServiceError('Previous admission is pending or uncertain; do not resubmit', 409);
    if (!b.draft && input.creationRevision !== undefined) throw new SessionServiceError('The first prompt is already admitted; refresh before submitting a new prompt', 409);
    if (Object.keys(b.admissions).length >= 4096) throw new SessionServiceError('Admission history is full; create a new session', 409);
   }
   if (b.draft) {
    if (input.creationRevision !== (b.revision || 0) || input.attachments.length || !input.message.trim() || input.message.length > 64000) throw new SessionServiceError('Creation configuration changed or input is unsupported; no native thread was created', 409);
    const policy = this.policies.draft(id);
    if (this.adapter(b.harnessId).prepareDraft && (this.prepared.peek(id) || b.selectedModel || policy)) {
     try { await this.preparedFor(b); if (this.invalidSelections.has(id)) throw new SessionServiceError('Saved model is unavailable; choose an advertised model before sending', 409); }
     catch (error) { throw new PromptNotSubmittedError(error instanceof Error ? error.message : String(error), error instanceof SessionServiceError ? error.status : 409); }
     finally { this.prepared.idle(id); }
    }
    await this.persist(rows => { const row = rows.get(id)!; row.materializing = true; row.firstSubmissionId = receiptId; row.admissions = { ...row.admissions, [receiptId!]: 'pending' }; });
    const retained = this.prepared.take(id);
    const owner = retained?.handle ?? await createForAdmission(
     this.adapter(b.harnessId), { sessionId: id, cwd: b.cwd }, async () => {
      await this.persist(rows => releaseRefusedAdmission(rows.get(id)!, receiptId!));
      const draft = this.draftState(this.binding(id));
      this.emit({ type: 'wire', value: { type: 'state_changed', ...draft } as unknown as JsonValue });
     },
    );
    const h = await this.accepted(owner, this.expected(b));
    try {
     await this.persist(rows => { const row = rows.get(id)!; row.nativeSession = structuredClone(h.state().nativeSession); row.draft = false; delete row.materializing; delete row.draftModel; });
     this.policies.forget(id);
     this.attach(h);
     if (policy) await applyApprovalMode(h, policy);
     if (b.selectedModel && !this.preparedSelectionApplied(b, retained)) { if (!h.modelOperations?.supportsSelection()) throw new SessionServiceError('Selected model cannot be applied by this adapter', 409); await h.modelOperations.select({ kind: 'native', model: b.selectedModel, thinkingLevel: b.selectedThinkingLevel }); }
    } catch (error) { this.quarantined.add(id); if (!this.live.has(id)) { this.attach(h); } throw error; }
    b = this.binding(id);
   }
   const h = await this.get(id); if (this.invalidSelections.has(id) || input.attachments.length || h.state().phase !== 'idle' || !input.message.trim() || this.quarantined.has(id)) throw new SessionServiceError('Native prompt requires an idle, reconciled session and plain text; no request submitted', 409);
   // Editing uses the same serial lane, admission guard and prompt as an ordinary
   // send. No native history changes merely because a user opened the editor.
   const edit = input.editTarget ? await planEdit(h, input.editTarget) : undefined;
   if (b.nativeSession.replayWitness) {
    // Invalidate before any native mutation, including a rewind. A process crash
    // must never turn yesterday's valid prefix into proof of today's history.
    await this.persist(rows => {
     const ref = rows.get(id)!.nativeSession;
     delete ref.replayWitness;
     ref.status = 'live-only';
    });
   }
   if (edit) {
    try {
     await edit.apply();
     const state = validateHandle(h, this.expected(b));
     if (state.phase !== 'idle' || state.activeExecution || state.pendingInteractions.length || state.modelMutation) throw new Error('Unexpected work after rewind');
    } catch {
     this.quarantined.add(id);
     throw new PromptNotSubmittedError('Could not verify the history change. The replacement was not sent. Reopen the conversation to check its history.');
    }
   }
   // A deferred first send already reserved its ID before creating the owner.
   // Direct-created legacy sessions may lack a caller ID. Give the driver a
   // real correlation ID too, separate from the stale-execution guard.
   const checkpoint = receiptId ?? randomUUID();
   if (b.admissions?.[checkpoint] !== 'pending') await this.persist(rows => {
    const row = rows.get(id)!;
    if (edit?.replacesFirst) delete row.firstMessage;
    row.admissions = { ...row.admissions, [checkpoint]: 'pending' };
   });
   const dispatch = new NativeAdmission(id, executionId, checkpoint, !!receiptId, input.message.slice(0, 240), fingerprint);
   this.dispatches.set(h, dispatch);
   let receipt;
   try {
    receipt = await h.prompt({ message: input.message, mode: 'prompt', attachments: [], executionId, clientMessageId: checkpoint, sourceClientId: input.sourceClientId });
   } catch (error) {
    if (!NativePromptRejectedError.is(error)) {
     if (dispatch.defer()) return this.confirmAdmission(h, dispatch);
     await this.publish(h);
     throw error;
    }
    this.dispatches.delete(h);
    // No native turn was started. Never discard another receipt, revert a
    // completed rewind, or turn an already-created thread back into a draft.
    await this.persist(rows => releaseRefusedAdmission(rows.get(id)!, checkpoint));
    await this.publish(h);
    throw new PromptNotSubmittedError(edit ? `The history changed but the replacement was refused. Check the conversation. ${error.message}` : error.message);
   }
   const correlated = receipt?.sessionId === id && receipt.executionId === executionId;
   const confirmed = correlated && (receipt.acknowledgement === 'accepted' || receipt.acknowledgement === 'not-exposed');
   const pending = correlated && receipt.acknowledgement === 'pending';
   if (!confirmed && !(pending && dispatch.defer(receipt.nativeExecutionId))) {
    if (!pending) this.dispatches.delete(h);
    // A 2xx response would discard the composer's recovery copy. Leave the
    // checkpoint pending across reopen and do not infer success from activity.
    await this.publish(h);
    throw new SessionServiceError('Native prompt acceptance is uncertain. Check the conversation; do not resubmit.', 409);
   }
   return this.confirmAdmission(h, dispatch);
 }
 private async confirmAdmission(h: SessionHandle, dispatch: NativeAdmission) {
   const { sessionId: id, checkpoint, firstMessage, fingerprint } = dispatch;
   this.dispatches.delete(h);
   try {
    await this.persist(rows => {
     const b = rows.get(id)!;
     if (b.admissions?.[checkpoint] !== 'pending') throw new Error('Missing native admission checkpoint');
     b.modified = new Date().toISOString();
     b.firstMessage ??= firstMessage;
     b.nativeSession = structuredClone(validateHandle(h, this.expected(b)).nativeSession);
     if (dispatch.retainReceipt) b.admissions[checkpoint] = 'accepted';
     else delete b.admissions[checkpoint];
     if (fingerprint) b.editReceipts = { ...b.editReceipts, [checkpoint]: fingerprint };
    });
    await this.publish(h); return { sessionId: id, admission: 'confirmed' as const };
   } catch { this.quarantined.add(id); throw new SessionServiceError('Native prompt may have been accepted but metadata persistence failed. Do not resubmit; explicitly reopen to reconcile.', 500); }
 }
 async models(id: string) { return this.serial(id, async () => {
  const b = this.binding(id);
  if (b.draft) {
   let prepared = this.prepared.peek(id);
   if (prepared?.retirementUnconfirmed) throw new SessionServiceError('Native draft retirement is unconfirmed; inspect owned setup before retrying', 409);
   if (prepared?.handle.state().phase === 'unavailable') { await this.prepared.release(id); prepared = undefined; }
   const draftCatalog = !prepared ? await this.adapter(b.harnessId).modelCatalog?.(b.cwd) : undefined;
   const catalog = prepared ? await prepared.handle.modelOperations?.list() : draftCatalog;
   if (prepared) this.prepared.idle(id);
   else this.policies.advertise(id, draftCatalog?.approvalMode);
   const selected = b.selectedModel ? catalog?.models.find(row => row.id === b.selectedModel) : catalog?.current;
   const thinkingLevels = prepared ? catalog?.thinkingLevels : selected?.thinkingLevels;
   const thinkingLevel = prepared ? catalog?.thinkingLevel : b.selectedThinkingLevel ?? selected?.defaultThinkingLevel;
   return { cwd: b.cwd, creationRevision: b.revision || 0, approvalMode: this.draftState(b).approvalMode, modelSelectionInvalid: this.invalidSelections.has(id), current: catalog?.current, pendingModel: this.preparedSelectionApplied(b, prepared) ? null : b.draftModel ?? null, models: catalog?.models || [], thinkingLevel: thinkingLevel ?? '', thinkingLevels: thinkingLevels ?? [], catalogRefreshFailed: false };
  }
  const h = await this.get(id);
  if (!h.modelOperations?.supportsSelection()) {
   const state = h.state();
   return { cwd: state.cwd, current: state.model, thinkingLevel: state.nativeSettings?.reasoningEffort || '', thinkingLevels: [] as string[], models: [], catalogRefreshFailed: false };
  }
  const result = await h.modelOperations.list();
  return { ...result, current: result.current, catalogRefreshFailed: false };
 }); }
 async setApprovalMode(id: string, revision: string, mode: string) { return this.serial(id, async () => {
  const b = this.binding(id), handle = b.draft ? this.prepared.peek(id)?.handle : this.live.get(id);
  if (b.materializing || this.quarantined.has(id) || this.followUps.has(id) || this.stopping.has(id) || Object.values(b.admissions ?? {}).includes('pending')) throw new SessionServiceError('Wait for the session to become idle.', 409);
  const options = b.draft ? this.draftState(b).approvalMode : handle && this.projectState(handle.state()).approvalMode;
  if (!options || revision !== options.revision || !options.choices.some(choice => choice.id === mode)) throw new SessionServiceError('Approval options changed. Reopen settings before continuing.', 409);
  if (!b.draft) {
   await applyApprovalMode(handle!, mode);
   return this.projectState(handle!.state());
  }
  try {
   if (handle) {
    const prepared = await this.preparedFor(b);
    if (prepared.handle !== handle) throw new SessionServiceError('Draft setup changed. Reopen settings.', 409);
    await applyApprovalMode(handle, mode);
   } else if (options.timing !== 'next-turn') throw new SessionServiceError('Prepare this session first.', 409);
   // Older Send requests must not silently inherit a changed draft policy.
   await this.persist(rows => { rows.get(id)!.revision = (b.revision || 0) + 1; });
   this.policies.stage(id, mode);
   return this.draftState(this.binding(id));
  } catch (error) { if (handle) await this.prepared.release(id); throw error; }
  finally { this.prepared.idle(id); }
 }); }
 async setModel(id: string, provider: string, model: string, thinkingLevel?: string, revision?: number) { return this.serial(id, async () => {
  if (thinkingLevel !== undefined && (!thinkingLevel || thinkingLevel.length > 128)) throw new SessionServiceError('Invalid reasoning level', 400);
  const b = this.binding(id);
  if (b.draft) {
   if (b.materializing || provider !== b.harnessId) throw new SessionServiceError('Draft model selection is unavailable', 409);
   const adapter = this.adapter(b.harnessId);
   if (adapter.prepareDraft) {
    if (revision !== (b.revision || 0)) throw new SessionServiceError('Draft configuration changed; refresh before selecting a model', 409);
    if (!model || model.length > 4096) throw new SessionServiceError('Invalid model identifier', 400);
    // Explicit intent precedes native setup/ACK, including an option that went
    // stale in another tab. A failed choice must never silently enable default send.
    this.invalidSelections.add(id);
    await this.persist(rows => { const row = rows.get(id)!; row.selectedModel = model; row.selectedThinkingLevel = thinkingLevel; if (row.draftModel?.id !== model) delete row.draftModel; row.revision = (row.revision || 0) + 1; });
    const prepared = await this.preparedFor(this.binding(id), false);
    try {
     const ops = prepared.handle.modelOperations, selected = (await ops?.list())?.models.find(m => m.id === model);
     if (!ops?.supportsSelection() || !selected) throw new SessionServiceError('Model is not in the authoritative native catalog', 400);
     await this.persist(rows => { rows.get(id)!.draftModel = selected; });
     delete prepared.appliedModel;
     await ops.select({ kind: 'native', model, thinkingLevel }); prepared.appliedModel = model; this.invalidSelections.delete(id);
     return this.draftState(this.binding(id));
    } finally { this.prepared.idle(id); }
   }
   const catalog = await adapter.modelCatalog?.(b.cwd), selected = catalog?.models.find(m => m.id === model);
   if (!selected) throw new SessionServiceError('Model is not in the native catalog', 400);
   if (thinkingLevel && !selected.thinkingLevels?.includes(thinkingLevel)) throw new SessionServiceError('Reasoning level is not available for this model', 400);
   await this.persist(rows => { const row = rows.get(id)!; row.selectedModel = model; row.selectedThinkingLevel = thinkingLevel; row.draftModel = selected; row.revision = (row.revision || 0) + 1; }); return this.draftState(this.binding(id));
  }
  const h = await this.get(id);
  if (provider !== h.harnessId || !h.modelOperations?.supportsSelection()) throw new SessionServiceError('Unsupported native model selection or reasoning override', 400);
  if (h.state().phase !== 'idle' || this.quarantined.has(id)) throw new SessionServiceError('Model selection requires an idle, reconciled session', 409);
  await h.modelOperations.select({ kind: 'native', model, thinkingLevel });
  try { await this.persist(rows => { const row = rows.get(id)!; row.selectedModel = model; row.selectedThinkingLevel = thinkingLevel; }); }
  catch { this.quarantined.add(id); throw new SessionServiceError('Model selection persistence failed; explicitly reopen before prompting', 500); }
  this.invalidSelections.delete(id);
  await this.publish(h); return this.projectState(h.state());
 }); }
 async stop(id: string, expectedExecutionId?: string) { return this.serial(id, async () => {
  const h = await this.get(id);
  if (!expectedExecutionId || h.state().activeExecution?.id !== expectedExecutionId) throw new SessionServiceError('Stale or missing native execution guard', 409);
  this.stopping.set(id, expectedExecutionId);
  this.cancelFollowUps(id);
  try { await h.interrupt(expectedExecutionId); }
  catch (error) { this.stopping.delete(id); throw error; }
  finally { await this.publish(h); }
  return { sessionId: id };
 }); }
 // Pending requests belong to a live process; reading this list must never
 // spawn a native process, prepare a draft or reconstruct a previous request.
 async interactions(id: string) {
  if (this.closing || this.quarantined.has(id) || this.stopping.has(id)) return [];
  return this.live.get(id)?.state().pendingInteractions.filter(request => request.sessionId === id) ?? [];
 }
 respond(response: InteractionResponseDto) {
  if (this.closing || typeof response.sessionId !== 'string' || !this.owns(response.sessionId)) return false;
  const handle = this.live.get(response.sessionId), request = handle?.state().pendingInteractions.find(r => r.id === response.id);
  if (!handle || !request || request.sessionId !== response.sessionId || this.quarantined.has(response.sessionId) || this.stopping.has(response.sessionId)) return false;
  if (request.source === 'clarify') return validQuestionResponse(request, response) && handle.respondInteraction(response);
  if (request.source !== 'approval' || typeof response.choiceID !== 'string' || Object.keys(response).some(key => !['id', 'sessionId', 'choiceID'].includes(key))) return false;
  const choice = request.choices?.find(c => c.id === response.choiceID);
  if (!choice || choice.confirmation || (choice.persistence && choice.persistence !== 'request')) return false;
  return handle.respondInteraction(response);
 }
 async dispose() { this.closing = true; this.followUps.clear(); this.stopping.clear(); const prepared = this.prepared.dispose(); for (const unsubscribe of this.subscriptions.values()) unsubscribe(); this.subscriptions.clear(); await Promise.allSettled([...this.queues.values()]); await Promise.allSettled([...this.live.values()].map(h => h.dispose())); this.live.clear(); this.policies.clear(); await prepared; await this.writing; }
}
export function projectNativeCapabilities(capabilities: SessionSnapshotDto['capabilities']) { const { historyRemoval: _unsupported, ...supported } = capabilities; return { ...supported, modelScopedThinking: true, queue: true, followUp: true, steering: false, attachments: false, context: false, interactionChoices: true }; }
export function nativeRuntime(state: SessionSnapshotDto, pendingMessageCount = 0) { const running = !!state.activeExecution || ['starting', 'running', 'settling'].includes(state.phase); return { loaded: true, isRunning: running, isStreaming: running, isRetrying: false, isCompacting: false, pendingMessageCount }; }
