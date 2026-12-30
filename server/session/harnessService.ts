import type { Harness, HarnessCatalogDto } from '../harnesses/index.js';
import type { LoadedHarnesses } from '../harnesses/load.js';
import type { SessionServiceEvent, InteractionResponseDto, SessionPromptInput } from './dto.js';
import { SessionServiceError } from './errors.js';
import { resolve } from 'node:path';
import { ArtifactMentions, folderArtifacts, sessionArtifacts } from './sessionArtifacts.js';
export { SessionServiceError } from './errors.js';

/** Only creation consults the configured default. A stored ID always resolves
 * its original owner; legacy IDs are never forwarded to a replacement agent. */
export class HarnessSessionService {
  constructor(private readonly host: LoadedHarnesses) {}
  private get registry() { return this.host.registry; }
  get store() { return this.host.store?.sessions; }
  get defaultHarnessId() { return this.host.defaultHarness.descriptor.id; }
  catalog(): HarnessCatalogDto {
    return { defaultHarnessId: this.defaultHarnessId, harnesses: Array.from(this.host.harnesses.values(), h => h.descriptor) };
  }
  private initialId = '';
  get landingId() { return this.registry.landingId ?? this.initialId; }
  async initialize() {
    await this.registry.initialize();
    this.initialId = (await this.host.defaultHarness.start()).sessionId;
  }
  private selected(harnessId: string): Harness {
    const harness = this.host.harnesses.get(harnessId);
    if (!harness?.descriptor.enabled || !harness.descriptor.available) throw new SessionServiceError('Session harness is unavailable; no fallback was attempted', 409);
    return harness;
  }
  private owner(id: string): Harness {
    const bound = this.registry.owner(id);
    if (bound) return this.selected(bound);
    if (!this.host.storeOwner) throw new SessionServiceError('Session not found in the configured harnesses', 404);
    return this.host.storeOwner;
  }
  /** SDK-specific operations are optional, never a fallback for managed IDs. */
  features(id?: string) {
    if (!this.store || (id && this.registry.owns(id))) throw new SessionServiceError('This operation is not supported by the selected harness', 501);
    return this.store;
  }
  isManaged(id: string) { return this.registry.owns(id); }
  runtime(id: string) { return this.isManaged(id) ? this.registry.runtime(id) : undefined; }
  settlementRuntime(id: string) { return this.registry.settlementRuntime(id); }
  isCurrentDraftState(value: { sessionId?: unknown; creationRevision?: unknown; harnessId?: unknown; cwd?: unknown }) { return this.registry.isCurrentDraftState(value); }
  async identity(id: string) { return this.owner(id).identity(id); }
  subscribe(listener: (event: SessionServiceEvent) => void) {
    const unsubscribe = this.store?.subscribe(listener), managed = this.registry.subscribe(listener);
    return () => { unsubscribe?.(); managed(); };
  }
  async disposeAll(reason: 'reset' | 'idle' = 'reset') { await this.registry.dispose(); await this.store?.disposeAll(reason); }
  async cwdForSessionId(id: string) {
    this.owner(id);
    return this.isManaged(id) ? this.registry.identity(id).cwd : this.features(id).cwdForSessionId(id);
  }
  async state(id: string) { return this.owner(id).state(id); }
  async view(id: string) { return this.isManaged(id) ? this.registry.view(id) : this.state(id); }
  async messages(id: string, scope?: 'branch') { return this.owner(id).messages(id, scope); }
  async notices(id: string) { return this.owner(id).notices(id); }
  private async artifactMentions(id: string, cwd: string) {
    if (!this.isManaged(id)) return this.features(id).artifactMentions(id, cwd);
    const found = new ArtifactMentions(cwd);
    // A Files read must not reopen a cold provider or manufacture native history.
    for (const message of await this.registry.messages(id, true)) {
      if (message.role !== 'user' && message.role !== 'assistant') continue;
      found.add({ type: 'message', id: message.entryId, timestamp: message.timestamp,
        message: { role: message.role, content: [
          { type: 'text', text: message.text || '' },
          ...(message.role === 'assistant' ? (message.toolCalls || []).map(tool => ({ type: 'toolCall', arguments: tool.args })) : []),
        ] } });
    }
    return found;
  }
  async artifacts(id: string) {
    const cwd = await this.cwdForSessionId(id);
    return sessionArtifacts(await this.artifactMentions(id, cwd), id, cwd, sessionId => this.cwdForSessionId(sessionId));
  }
  async folderArtifacts(id: string, query?: string) {
    const cwd = await this.cwdForSessionId(id);
    const sessions = (await this.list([cwd])).filter(session => resolve(session.cwd) === resolve(cwd));
    return folderArtifacts({ sessionId: id, cwd, sessions, query,
      readMentions: (sessionId, folder) => this.artifactMentions(sessionId, folder),
      cwdFor: sessionId => this.cwdForSessionId(sessionId) });
  }
  async list(extraCwds: string[] = []) {
    // Retain unavailable bindings in the list for recovery. The shared ledger
    // is read once even with multiple protocol drivers installed.
    const stored = await this.host.storeOwner?.list(extraCwds) ?? [];
    return [...stored.filter(row => !this.registry.owns(row.id)), ...this.registry.list()].sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified));
  }
  async create(previousId?: string, cwd?: string, harnessId = this.defaultHarnessId, deferred = false) {
    const target = this.selected(harnessId);
    const same = previousId && (this.registry.owner(previousId) ?? this.host.storeOwner?.descriptor.id) === harnessId;
    if (!cwd && previousId && (!same || target.descriptor.deferred)) cwd = await this.cwdForSessionId(previousId);
    const result = await target.create(same ? previousId : undefined, cwd, deferred);
    if (target.descriptor.deferred) await this.host.deps.sessionConfig.finalizeCreatedSession(result.sessionId);
    return result;
  }
  async configureEmpty(id: string, harnessId: string, cwd: string, revision?: number) {
    const target = this.selected(harnessId);
    if (this.owner(id).descriptor.deferred) {
      if (!this.registry.isDraft(id)) throw new SessionServiceError('Agent and directory are fixed after native materialization', 409);
      if (target.descriptor.deferred) return this.registry.configureDraft(id, harnessId, cwd, revision);
      return this.registry.replaceDraft(id, revision, () => target.create(undefined, cwd));
    }
    const current = await this.state(id);
    if (this.features(id).hasActiveWorkForPath(current.sessionFile) || current.stats.conversationMessages !== 0 || current.isStreaming || current.isRetrying || current.isCompacting || current.queue?.steering.length || current.queue?.followUp.length) throw new SessionServiceError('Agent and directory can only change before the first prompt', 409);
    if (!target.descriptor.deferred) return current.cwd === cwd ? current : this.switchCwd(id, cwd);
    return target.create(id, cwd, true);
  }
  async delete(id: string, cwd?: string) { return this.owner(id).delete(id, cwd); }
  async rename(id: string, name: string) { return this.owner(id).rename(id, name); }
  async open(id: string, cwd?: string) { return this.owner(id).open(id, cwd); }
  async prompt(id: string, input: SessionPromptInput) {
    return this.owner(id).prompt(id, input);
  }
  async abort(id: string, waitFor?: 'idle', expectedExecutionId?: string) { return this.owner(id).abort(id, waitFor, expectedExecutionId); }
  async stats(id: string) { return { sessionId: id, stats: (await this.state(id)).stats }; }
  async models(id: string, options: { refresh?: boolean; force?: boolean } = {}) { return this.owner(id).models(id, options); }
  async setApprovalMode(id: string, revision: string, mode: string) {
    const owner = this.owner(id);
    if (!owner.setApprovalMode) throw new SessionServiceError('Approval modes are not available for this session', 501);
    return owner.setApprovalMode(id, revision, mode);
  }
  async prepareModels(id: string, revision: number, cancel = false) {
    if (!this.owner(id).descriptor.deferred) throw new SessionServiceError('Retained draft setup is unavailable for this session', 400);
    return cancel ? this.registry.cancelPreparation(id, revision) : this.registry.prepareModels(id, revision);
  }
  async setModel(id: string, provider: string, model: string, thinkingLevel?: string, revision?: number) { return this.owner(id).setModel(id, provider, model, thinkingLevel, revision); }
  async commands(id: string) { return this.owner(id).commands(id); }
  respondInteraction(response: InteractionResponseDto) {
    const owner = typeof response.sessionId === 'string' && response.sessionId ? this.owner(response.sessionId) : this.host.storeOwner;
    return owner?.respondInteraction(response) ?? false;
  }
  async interactions(id: string) {
    if (!this.owner(id).descriptor.deferred) throw new SessionServiceError('Choice interactions are unavailable for this session', 400);
    const identity = this.registry.identity(id);
    return (await this.registry.interactions(id)).map(request => ({ ...request, sessionFile: identity.sessionFile }));
  }
  // Typed optional operations retain the existing SDK and extension semantics.
  async switchCwd(id: string, cwd: string) { return this.features(id).switchCwd(id, cwd); }
  async navigate(id: string, target: string, options: Record<string, unknown>) { return this.features(id).navigate(id, target, options); }
  lifecycleSnapshot() { return this.store?.lifecycleSnapshot() ?? { liveSessions: [], viewerLeases: [] }; }
}
