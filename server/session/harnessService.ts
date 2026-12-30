import { resolve } from 'node:path';
import type { LoadedHarnesses } from '../harnesses/load.js';
import type { Provider } from '../harnesses/provider.js';
import { Ownership } from '../harnesses/ownership.js';
import { subscribeOwner } from '../harnesses/ownerEvents.js';
import { WebIntegrations } from '../harnesses/web.js';
import type {
  SessionServiceEvent,
  InteractionResponseDto,
  SessionPromptInput,
  BaseSessionStateDto,
} from './dto.js';
import type { SessionActivity } from './activity.js';
import { SessionServiceError } from './errors.js';
import { ArtifactMentions, folderArtifacts, sessionArtifacts } from './sessionArtifacts.js';
export { SessionServiceError } from './errors.js';

function unsupported(): never {
  throw new SessionServiceError('This operation is not supported by the selected harness', 501);
}

/** Only creation consults the configured default. Existing IDs require an owner. */
export class HarnessSessionService {
  private readonly owners: Ownership;
  readonly web: WebIntegrations;
  private initialId = '';
  constructor(private readonly host: LoadedHarnesses) {
    this.owners = new Ownership(host);
    this.web = new WebIntegrations(host, this.owners);
  }
  private get registry() {
    return this.host.registry;
  }
  get defaultHarnessId() {
    return this.host.defaultHarness.harness.id;
  }
  catalog() {
    return {
      defaultHarnessId: this.defaultHarnessId,
      harnesses: Array.from(this.host.harnesses.values(), (h) => ({ ...h.harness, deferred: !!h.drafts })),
    };
  }
  get landingId() {
    return this.registry.landingId ?? this.initialId;
  }
  async initialize() {
    await this.registry.initialize();
    const { sessionId } = await this.host.defaultHarness.start();
    await this.verifyOwner(this.host.defaultHarness, sessionId);
    this.initialId = sessionId;
  }
  private async verifyOwner(owner: Provider, id: string, cwd?: string) {
    if ((await this.owners.owner(id, cwd)) !== owner)
      throw new SessionServiceError('Conflicting session identity', 409);
  }
  /** listedOwner comes only from the host-filtered list, never request data. */
  runtime(id: string, listedOwner?: string) {
    const key = this.registry.owns(id) ? this.registry.owner(id) : listedOwner;
    const provider = key && this.host.harnesses.get(key);
    if (provider && provider.harness.enabled && provider.harness.available) return provider.runtime?.(id);
  }
  async settlementRuntime(id: string, activity: SessionActivity) {
    let owner: Provider;
    try {
      owner = await this.owners.owner(id);
    } catch (error) {
      if (error instanceof SessionServiceError && error.status === 404) return;
      throw error;
    }
    if (owner.settlementRuntime) return owner.settlementRuntime(id);
    const session = owner.web?.sessionForId(id);
    if (!session) return;
    const { isRunning, pendingMessageCount } = activity.runtimeForPath(session.sessionFile);
    return { sessionId: id, isRunning, pendingMessageCount };
  }
  isCurrentDraftState(value: {
    sessionId?: unknown;
    creationRevision?: unknown;
    harnessId?: unknown;
    cwd?: unknown;
  }) {
    return this.registry.isCurrentDraftState(value);
  }
  async identity(id: string) {
    const owner = await this.owners.owner(id);
    if (owner.identity) return owner.identity(id);
    const { sessionId, cwd, sessionFile } = await owner.state(id);
    if (sessionId !== id) throw new SessionServiceError('Conflicting session identity', 409);
    return { sessionId, cwd, sessionFile };
  }
  subscribe(listener: (event: SessionServiceEvent) => void) {
    const unsubscribe: Array<() => void> = [this.registry.subscribe(listener)];
    for (const owner of this.owners.indexed) {
      const off = subscribeOwner(owner, this.owners, listener);
      if (off) unsubscribe.push(off);
    }
    return () => {
      for (const dispose of unsubscribe) dispose();
    };
  }
  async disposeAll(reason: 'reset' | 'idle' = 'reset') {
    await this.registry.dispose();
    for (const provider of this.host.harnesses.values()) await provider.disposeAll?.(reason);
  }
  async cwdForSessionId(id: string) {
    return (await this.owners.resolve(id)).cwd;
  }
  async state(id: string) {
    return (await this.owners.owner(id)).state(id);
  }
  async view(id: string) {
    const owner = await this.owners.owner(id);
    return owner.view ? owner.view(id) : owner.state(id);
  }
  async messages(id: string, scope?: 'branch') {
    return (await this.owners.owner(id)).messages(id, scope);
  }
  async notices(id: string) {
    return (await this.owners.owner(id)).notices?.(id) ?? [];
  }
  private async artifactMentions(id: string, cwd: string) {
    return (await this.owners.owner(id, cwd)).artifactMentions?.(id, cwd) ?? new ArtifactMentions(cwd);
  }
  async artifacts(id: string) {
    const cwd = await this.cwdForSessionId(id);
    return sessionArtifacts(await this.artifactMentions(id, cwd), id, cwd, (sessionId) =>
      this.cwdForSessionId(sessionId),
    );
  }
  async folderArtifacts(id: string, query?: string) {
    const cwd = await this.cwdForSessionId(id);
    const sessions = (await this.list([cwd])).filter((session) => resolve(session.cwd) === resolve(cwd));
    return folderArtifacts({
      sessionId: id,
      cwd,
      sessions,
      query,
      readMentions: (sessionId, folder) => this.artifactMentions(sessionId, folder),
      cwdFor: (sessionId) => this.cwdForSessionId(sessionId),
    });
  }
  list(extraCwds: string[] = []) {
    return this.owners.list(extraCwds);
  }
  private async created(target: Provider, result: BaseSessionStateDto) {
    await this.verifyOwner(target, result.sessionId, result.cwd);
    if (target.drafts) await this.host.finalizeCreatedSession(result.sessionId);
    return result;
  }
  async create(previousId?: string, cwd?: string, harnessId?: string, deferred = false) {
    const target = this.owners.selected(harnessId ?? this.defaultHarnessId);
    // Legacy New treats a missing source as an absent workspace hint. Never
    // pass an unowned ID to a driver or allow this exception for an Open/Send.
    const previous = !previousId
      ? undefined
      : harnessId === undefined
        ? await this.owners.find(previousId)
        : await this.owners.resolve(previousId);
    const same = previous?.owner === target;
    if (!cwd && (!same || target.drafts)) cwd = previous?.cwd;
    return this.created(target, await target.create(same ? previousId : undefined, cwd, deferred));
  }
  async configureEmpty(id: string, harnessId: string, cwd: string, revision?: number) {
    const target = this.owners.selected(harnessId),
      source = await this.owners.owner(id);
    if (source.drafts) {
      if (!source.drafts.isDraft(id))
        throw new SessionServiceError('Agent and directory are fixed after native materialization', 409);
      if (target.drafts) return source.drafts.configureDraft(id, harnessId, cwd, revision);
      return source.drafts.replaceDraft(id, revision, async () =>
        this.created(target, await target.create(undefined, cwd)),
      );
    }
    const current = await source.state(id);
    if (
      source.web?.hasActiveWorkForPath(current.sessionFile) ||
      current.stats.conversationMessages !== 0 ||
      current.isStreaming ||
      current.isRetrying ||
      current.isCompacting ||
      current.queue?.steering.length ||
      current.queue?.followUp.length
    ) {
      throw new SessionServiceError('Agent and directory can only change before the first prompt', 409);
    }
    if (source === target) return current.cwd === cwd ? current : this.switchCwd(id, cwd);
    return this.created(target, await target.create(undefined, cwd, true));
  }
  async delete(id: string, cwd?: string) {
    return (await this.owners.owner(id, cwd)).delete?.(id, cwd) ?? unsupported();
  }
  async rename(id: string, name: string) {
    return (await this.owners.owner(id)).rename?.(id, name) ?? unsupported();
  }
  async open(id: string, cwd?: string) {
    const state = await (await this.owners.owner(id, cwd)).open(id, cwd);
    if (state.sessionId !== id) throw new SessionServiceError('Conflicting session identity', 409);
    return state;
  }
  async prompt(id: string, input: SessionPromptInput) {
    return (await this.owners.owner(id)).prompt(id, input);
  }
  async abort(id: string, waitFor?: 'idle', expectedExecutionId?: string) {
    return (await this.owners.owner(id)).abort(id, waitFor, expectedExecutionId);
  }
  async stats(id: string) {
    return { sessionId: id, stats: (await this.state(id)).stats };
  }
  async models(id: string, options: { refresh?: boolean; force?: boolean } = {}) {
    return (await this.owners.owner(id)).models?.(id, options) ?? unsupported();
  }
  async setApprovalMode(id: string, revision: string, mode: string) {
    const owner = await this.owners.owner(id);
    if (!owner.setApprovalMode)
      throw new SessionServiceError('Approval modes are not available for this session', 501);
    return owner.setApprovalMode(id, revision, mode);
  }
  async prepareModels(id: string, revision: number, cancel = false) {
    const { drafts } = await this.owners.owner(id);
    if (!drafts) throw new SessionServiceError('Retained draft setup is unavailable for this session', 400);
    return cancel ? drafts.cancelPreparation(id, revision) : drafts.prepareModels(id, revision);
  }
  async setModel(id: string, provider: string, model: string, thinkingLevel?: string, revision?: number) {
    return (
      (await this.owners.owner(id)).setModel?.(id, provider, model, thinkingLevel, revision) ?? unsupported()
    );
  }
  async commands(id: string) {
    return (await this.owners.owner(id)).commands?.(id) ?? [];
  }
  async respondInteraction(response: InteractionResponseDto) {
    if (response.sessionId) {
      try {
        return (await this.owners.owner(response.sessionId)).respondInteraction?.(response) ?? false;
      } catch (error) {
        if (error instanceof SessionServiceError) return false;
        throw error;
      }
    }
    // Old browser dialogs sent only the opaque request ID. Route only to a
    // unique live request, never to the configured default or a cold index.
    const candidates = this.web.all.flatMap((web) =>
      web
        .lifecycleSnapshot()
        .liveSessions.flatMap(({ sessionId }) =>
          web.interactions(sessionId).some((row) => row.id === response.id) ? [{ web, sessionId }] : [],
        ),
    );
    if (candidates.length !== 1) return false;
    const [{ web, sessionId }] = candidates;
    try {
      if ((await this.owners.owner(sessionId)).web !== web || !web.sessionForId(sessionId)) return false;
      return web.respondInteraction({ ...response, sessionId });
    } catch (error) {
      if (error instanceof SessionServiceError) return false;
      throw error;
    }
  }
  async interactions(id: string) {
    return (await this.owners.owner(id)).interactions?.(id) ?? [];
  }
  async switchCwd(id: string, cwd: string) {
    return (await this.web.forSession(id)).switchCwd(id, cwd);
  }
  async navigate(id: string, target: string, options: Record<string, unknown>) {
    return (await this.web.forSession(id)).navigate(id, target, options);
  }
  lifecycleSnapshot() {
    return this.web.lifecycleSnapshot();
  }
}
