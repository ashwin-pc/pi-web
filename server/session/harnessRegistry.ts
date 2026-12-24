import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { assertDirectory } from '../shared/fsList.js';
import { validateHandle, type ExpectedIdentity } from '../harnesses/identity.js';
import { SessionServiceError } from './errors.js';
import { PreparedDrafts, type PreparedDraft } from './preparedDrafts.js';
import { PromptNotSubmittedError } from './promptNotSubmitted.js';
import { editFingerprint, editTargets, planEdit } from './historyEdit.js';
import type { SessionAdapter, SessionHandle } from './native/adapter.js';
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
 private async get(id: string) {
  const live = this.live.get(id); if (live) return live;
  const b = this.binding(id), adapter = this.adapter(b.harnessId);
  const coldOpen = adapter.harness.capabilities.lifecycle?.coldOpen;
  // A driver with no blanket reopen guarantee may have verified this particular
  // completed history. Never probe legacy or in-flight sessions by ID alone.
  const witness = b.nativeSession.replayWitness;
  const verifyReplay = coldOpen?.status === 'deferred' && b.nativeSession.status === 'resumable' &&
    typeof witness === 'string' && witness.length > 0 && witness.length <= 128 && !Object.values(b.admissions ?? {}).includes('pending');
  if (coldOpen && coldOpen.status !== 'supported' && !verifyReplay) throw new SessionServiceError(`This ${adapter.harness.name} session is live-only in pi-web. Its original agent connection is no longer available, so it cannot be reopened here. Choose New session from Session actions to start a separate conversation. The original session has not been replaced.`, 501);
  let h: SessionHandle | undefined;
  try {
   h = await this.accepted(await adapter.open({ sessionId: id, cwd: b.cwd, nativeSession: structuredClone(b.nativeSession) }), this.expected(b));
   if (verifyReplay) {
    const state = h.state();
    if (state.phase !== 'idle' || state.nativeSession.status !== 'resumable' || state.nativeSession.replayWitness !== witness || !(await h.messages()).length) throw new Error('Missing verified history');
   }
  } catch (error) {
   if (!verifyReplay) throw error;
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
   sessionTitle: name || state.sessionTitle || 'New session', ...(name ? { sessionName: name } : {}),
   capabilities: projectNativeCapabilities(state.capabilities),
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
  return { sessionId: b.id, sessionFile: `native:${b.id}`, cwd: b.cwd, harnessId: b.harnessId, sessionTitle: b.name || 'New session', ...(b.name ? { sessionName: b.name } : {}),
   isCreationDraft: true, creationRevision: b.revision || 0, creationLocked: !!b.materializing,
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
  await this.prepared.release(id);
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
  await this.prepared.release(id); this.invalidSelections.delete(id);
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
  const live = this.live.get(id); if (live && (live.state().phase === 'unavailable' || this.quarantined.has(id))) { this.subscriptions.get(id)?.(); this.subscriptions.delete(id); this.live.delete(id); await live.dispose(); }
  const handle = await this.get(id); await this.publish(handle); this.quarantined.delete(id); return this.projectState(handle.state());
 }); }
 list(): SessionInfoDto[] { return [...this.bindings.values()].filter(b => !b.retired).map(b => ({ id: b.id, path: `native:${b.id}`, harnessId: b.harnessId, cwd: b.cwd, created: b.created, modified: b.modified, isCurrent: false, ...(b.name ? { name: b.name } : {}), ...(b.firstMessage ? { firstMessage: b.firstMessage } : {}), ...(this.live.has(b.id) ? { messageCount: this.live.get(b.id)!.state().stats.totalMessages } : {}) })); }
 async messages(id: string): Promise<MessageDto[]> { return this.serial(id, async () => {
  if (this.isDraft(id)) return [];
  const handle = await this.get(id), rows = await handle.messages(); const result: MessageDto[] = [];
  const targets = editTargets(handle, rows);
  for (const row of rows) {
   const parts = row.parts ?? [], text = parts.filter(p => p.type === 'text').map(p => p.text).join('\n');
   const tools = parts.filter(p => p.type === 'toolCall');
   // Preserve native ordering and thinking rather than flattening everything into prose.
   // This is display content, not a fabricated Pi SDK message/event.
   const content = parts.map(p => p.type === 'toolCall'
    ? { type: p.type, id: p.toolCallId, toolName: p.toolName, args: p.args }
    : JSON.parse(JSON.stringify(p))) as JsonValue;
   const common = { entryId: row.id, text, content, ...(row.errorMessage ? { errorMessage: row.errorMessage } : {}) };
   if (row.role === 'user') result.push({ role: 'user', ...common, ...(targets.has(row) ? { editTarget: targets.get(row) } : {}) });
   else result.push({ role: 'assistant', ...common, isError: row.status === 'error', ...(row.stopped ? { stopped: true } : {}), toolCalls: tools.map(p => ({ id: p.toolCallId, toolName: p.toolName, args: p.args })) });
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
    if (this.adapter(b.harnessId).prepareDraft && (this.prepared.peek(id) || b.selectedModel)) {
     try { await this.preparedFor(b); if (this.invalidSelections.has(id)) throw new SessionServiceError('Saved model is unavailable; choose an advertised model before sending', 409); }
     catch (error) { throw new PromptNotSubmittedError(error instanceof Error ? error.message : String(error), error instanceof SessionServiceError ? error.status : 409); }
     finally { this.prepared.idle(id); }
    }
    await this.persist(rows => { const row = rows.get(id)!; row.materializing = true; row.firstSubmissionId = receiptId; row.admissions = { ...row.admissions, [receiptId!]: 'pending' }; });
    const retained = this.prepared.take(id);
    const h = await this.accepted(retained?.handle ?? await this.adapter(b.harnessId).create({ sessionId: id, cwd: b.cwd }), this.expected(b));
    try {
     await this.persist(rows => { const row = rows.get(id)!; row.nativeSession = structuredClone(h.state().nativeSession); row.draft = false; delete row.materializing; delete row.draftModel; });
     this.attach(h);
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
   if (receiptId && (edit || b.admissions && b.admissions[receiptId] !== 'pending')) await this.persist(rows => {
    const row = rows.get(id)!;
    if (edit?.replacesFirst) delete row.firstMessage;
    row.admissions = { ...row.admissions, [receiptId]: 'pending' };
   });
   await h.prompt({ message: input.message, mode: 'prompt', attachments: [], executionId, clientMessageId: input.clientMessageId, sourceClientId: input.sourceClientId });
   try {
    await this.persist(rows => {
     const b = rows.get(id)!;
     b.modified = new Date().toISOString();
     b.firstMessage ??= input.message.slice(0, 240);
     b.nativeSession = structuredClone(validateHandle(h, this.expected(b)).nativeSession);
     if (b.admissions && receiptId) b.admissions = { ...b.admissions, [receiptId]: 'accepted' };
     if (fingerprint && receiptId) b.editReceipts = { ...b.editReceipts, [receiptId]: fingerprint };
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
   const catalog = prepared ? await prepared.handle.modelOperations?.list() : await this.adapter(b.harnessId).modelCatalog?.(b.cwd);
   if (prepared) this.prepared.idle(id);
   const selected = b.selectedModel ? catalog?.models.find(row => row.id === b.selectedModel) : catalog?.current;
   const thinkingLevels = prepared ? catalog?.thinkingLevels : selected?.thinkingLevels;
   const thinkingLevel = prepared ? catalog?.thinkingLevel : b.selectedThinkingLevel ?? selected?.defaultThinkingLevel;
   return { cwd: b.cwd, creationRevision: b.revision || 0, modelSelectionInvalid: this.invalidSelections.has(id), current: catalog?.current, pendingModel: this.preparedSelectionApplied(b, prepared) ? null : b.draftModel ?? null, models: catalog?.models || [], thinkingLevel: thinkingLevel ?? '', thinkingLevels: thinkingLevels ?? [], catalogRefreshFailed: false };
  }
  const h = await this.get(id);
  if (!h.modelOperations?.supportsSelection()) {
   const state = h.state();
   return { cwd: state.cwd, current: state.model, thinkingLevel: state.nativeSettings?.reasoningEffort || '', thinkingLevels: [] as string[], models: [], catalogRefreshFailed: false };
  }
  const result = await h.modelOperations.list();
  return { ...result, current: result.current, catalogRefreshFailed: false };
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
 async interactions(id: string) { return this.serial(id, async () => this.isDraft(id) ? [] : (await this.get(id)).state().pendingInteractions); }
 respond(response: InteractionResponseDto) {
  if (typeof response.sessionId !== 'string' || !this.owns(response.sessionId)) return false;
  const handle = this.live.get(response.sessionId), request = handle?.state().pendingInteractions.find(r => r.id === response.id);
  const choice = request?.choices?.find(c => c.id === response.choiceID);
  if (!choice || choice.confirmation || (choice.persistence && choice.persistence !== 'request')) return false;
  return handle!.respondInteraction(response);
 }
 async dispose() { this.closing = true; this.followUps.clear(); this.stopping.clear(); const prepared = this.prepared.dispose(); for (const unsubscribe of this.subscriptions.values()) unsubscribe(); this.subscriptions.clear(); await Promise.allSettled([...this.queues.values()]); await Promise.allSettled([...this.live.values()].map(h => h.dispose())); this.live.clear(); await prepared; await this.writing; }
}
export function projectNativeCapabilities(capabilities: SessionSnapshotDto['capabilities']) { const { historyRemoval: _unsupported, ...supported } = capabilities; return { ...supported, modelScopedThinking: true, queue: true, followUp: true, steering: false, attachments: false, context: false, interactionChoices: true }; }
export function nativeRuntime(state: SessionSnapshotDto, pendingMessageCount = 0) { const running = !!state.activeExecution || ['starting', 'running', 'settling'].includes(state.phase); return { loaded: true, isRunning: running, isStreaming: running, isRetrying: false, isCompacting: false, pendingMessageCount }; }
