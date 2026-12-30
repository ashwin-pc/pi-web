import type { LoadedHarnesses } from './load.js';
import type { Ownership } from './ownership.js';
import type { WebFeatures } from './provider.js';
import type { BaseSessionStateDto } from '../session/views.js';
import type { SessionActivity } from '../session/activity.js';
import { decorateHostSessionState, type DecoratedSessionState } from '../session/hostEvents.js';
import type { PreviewSeeds, PreviewSequence } from '../session/responsePreview.js';
import { PREVIEW_BATCH_LIMIT } from '../shared/responsePreview.js';
import { isSessionReferenceId } from '../shared/sessionReference.js';
import { PreviewRequestError, SessionServiceError } from '../session/errors.js';

function unsupported(): never {
  throw new SessionServiceError('This operation is not supported by the selected harness', 501);
}

/** Optional extension runtimes belong to the provider that registered them.
 * Synchronous event decoration and viewer updates only inspect live sessions. */
export class WebIntegrations {
  readonly all: WebFeatures[];
  constructor(
    private readonly host: LoadedHarnesses,
    private readonly owners: Ownership,
  ) {
    this.all = [...host.harnesses.values()].flatMap((p) =>
      p.harness.enabled && p.harness.available && p.web ? [p.web] : [],
    );
  }
  async forSession(id: string) {
    return (await this.owners.owner(id)).web ?? unsupported();
  }
  live(id: string) {
    if (this.host.registry.owns(id)) return;
    const live = this.all.filter((web) => {
      const session = web.sessionForId(id);
      return session && this.owners.verifiedLive(session);
    });
    if (live.length === 1) return live[0];
  }
  requireLive(id: string) {
    return this.live(id) ?? unsupported();
  }
  sessionForId(id: string) {
    return this.live(id)?.sessionForId(id);
  }
  sessionForPath(path: string) {
    for (const web of this.all) {
      const session = web.sessionForPath(path);
      if (session && this.live(session.sessionId) === web) return session;
    }
  }
  settingsOwner(key: string) {
    const matches = this.all.filter((web) => web.settingsSchemaEntry(key));
    if (matches.length > 1) throw new SessionServiceError('Ambiguous extension settings owner', 409);
    return matches[0];
  }
  connectViewer(id: string, client: string) {
    const web = this.live(id);
    const token = web?.connectViewer(client);
    if (web && token) return () => web.disconnectViewer(token);
  }
  viewerSession(clientId: string) {
    for (const web of this.all) {
      const session = web.viewerSession(clientId);
      if (session && this.live(session.id) === web) return session;
    }
    return null;
  }
  lifecycleSnapshot() {
    const snapshots = this.all.map((web) => web.lifecycleSnapshot());
    return {
      liveSessions: snapshots.flatMap((s) => s.liveSessions),
      viewerLeases: snapshots.flatMap((s) => s.viewerLeases),
    };
  }
  async decorate(
    state: BaseSessionStateDto,
    activity: SessionActivity,
    thinking: boolean,
    overrides?: Record<string, unknown>,
  ): Promise<DecoratedSessionState> {
    const owner = await this.owners.owner(state.sessionId, state.cwd);
    const web = owner.web;
    if (web) {
      const session = await web.require(state.sessionId);
      return {
        ...decorateHostSessionState(state, session, activity, (value) => web.webUiEntries(value), thinking),
        ...overrides,
      } as DecoratedSessionState;
    }
    return {
      ...state,
      runtime: {
        loaded: true,
        isRunning: state.isStreaming || state.isRetrying || state.isCompacting,
        isStreaming: state.isStreaming,
        isRetrying: state.isRetrying,
        isCompacting: state.isCompacting,
        pendingMessageCount: state.queue?.followUp.length ?? 0,
        startedAt: undefined,
        lastActivityAt: undefined,
        model: state.model,
      },
      webContributions: [],
    };
  }
  async previews(ids: string[], sequence: PreviewSequence, signal?: AbortSignal) {
    if (
      !ids.length ||
      ids.length > PREVIEW_BATCH_LIMIT ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !isSessionReferenceId(id))
    ) {
      throw new PreviewRequestError('Invalid preview session IDs');
    }
    const result: PreviewSeeds = {
      previews: Object.create(null),
      watermarks: Object.create(null),
      retryIds: [],
    };
    // A missing row is not a reason to fail the other members of a preview
    // batch. Let the single-index reader keep its own bounded locate/scan.
    const batches = new Map<WebFeatures, string[]>();
    for (const id of ids) {
      signal?.throwIfAborted();
      if (this.owners.reserved(id)) continue;
      const web = this.owners.indexed.length === 1 ? this.all[0] : (await this.owners.find(id))?.owner.web;
      if (!web) {
        result.previews[id] = { status: 'unavailable' };
        result.watermarks[id] = sequence.latest();
        continue;
      }
      const batch = batches.get(web) ?? [];
      batch.push(id);
      batches.set(web, batch);
    }
    for (const [web, selected] of batches) {
      const seeds = await web.responsePreviews.read(selected, sequence, signal);
      Object.assign(result.previews, seeds.previews);
      Object.assign(result.watermarks, seeds.watermarks);
      result.retryIds.push(...seeds.retryIds);
    }
    return result;
  }
}
