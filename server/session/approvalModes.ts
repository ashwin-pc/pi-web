import { randomUUID } from 'node:crypto';
import { SessionServiceError } from './errors.js';
import type { SessionHandle } from './native/adapter.js';
import type { ApprovalModeDto } from './native/dto.js';

/** Live, session-scoped settings, not permission grants or profile defaults. A
 * replacement actor, draft revision or changed policy invalidates old controls. */
export class ApprovalModes {
  private readonly revisions = new Map<string, { owner?: WeakRef<SessionHandle>; key: string; revision: string }>();
  private readonly catalogs = new Map<string, ApprovalModeDto>();
  catalog(id: string) { return this.catalogs.get(id); }
  advertise(id: string, options?: ApprovalModeDto) {
    if (options?.timing === 'next-turn') this.catalogs.set(id, structuredClone(options));
    else this.catalogs.delete(id);
  }
  private readonly drafts = new Map<string, string>();
  draft(id: string) { return this.drafts.get(id); }
  stage(id: string, mode: string) { this.drafts.set(id, mode); }
  forget(id: string) { this.drafts.delete(id); this.revisions.delete(id); this.catalogs.delete(id); }
  clear() { this.drafts.clear(); this.revisions.clear(); this.catalogs.clear(); }

  view(id: string, owner?: SessionHandle, options?: ApprovalModeDto, draftRevision?: number) {
    if (!options || !options.choices.length) { this.revisions.delete(id); return null; }
    const pending = !owner && draftRevision !== undefined ? this.drafts.get(id) : undefined;
    const value = pending ? { ...options, pending } : options;
    const key = JSON.stringify([draftRevision, value]);
    let item = this.revisions.get(id);
    if (!item || item.owner?.deref() !== owner || item.key !== key) {
      item = { owner: owner && new WeakRef(owner), key, revision: randomUUID() };
      this.revisions.set(id, item);
    }
    return { ...structuredClone(value), revision: item.revision };
  }
}

export async function applyApprovalMode(handle: SessionHandle, mode: string) {
  const state = handle.state();
  if (state.phase !== 'idle' || state.activeExecution || state.modelMutation || state.pendingInteractions.length ||
      !handle.setApprovalMode || !state.approvalMode?.choices.some(c => c.id === mode)) {
    throw new SessionServiceError('Choose an available approval mode while the session is idle.', 409);
  }
  if ((state.approvalMode.pending ?? state.approvalMode.current) === mode) return;
  try { await handle.setApprovalMode(mode); }
  catch { throw new SessionServiceError('The agent could not confirm the approval mode. Check the session before continuing.', 409); }
  const next = handle.state();
  if (next.phase !== 'idle' || (next.approvalMode?.pending ?? next.approvalMode?.current) !== mode) throw new SessionServiceError('The selected approval mode could not be verified.', 409);
}
