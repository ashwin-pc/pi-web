import { randomUUID } from 'node:crypto';
import type { Binding } from './bindingLedger.js';

// The entire namespace belongs to the native registry, even after retirement.
// Never recycle these IDs or route a missing member to another session owner.
const draftPrefix = 'd3660000-';
export function isReservedDraftId(id: string): boolean {
  return /^d3660000-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
}

export function emptyDraftBinding(harnessId: string, cwd: string, landing: boolean): Binding {
  const now = new Date().toISOString();
  return {
    id: draftPrefix + randomUUID().slice(draftPrefix.length),
    harnessId,
    cwd,
    draft: true,
    ...(landing ? { landing: true } : {}),
    revision: 0,
    admissions: {},
    nativeSession: { harnessId, persistence: 'persistent', status: 'unmaterialized' },
    created: now,
    modified: now,
  };
}

/** Legacy IDs retain their finite pre-migration tombstones. Real native rows
 * are never compacted, including materialized sessions in the draft namespace. */
export function compactRetiredDrafts(rows: Map<string, Binding>): void {
  for (const [id, row] of rows) {
    if (
      isReservedDraftId(id) &&
      row.draft &&
      row.retired &&
      !row.materializing &&
      !row.nativeSession.sessionId &&
      !row.firstSubmissionId &&
      !Object.keys(row.admissions ?? {}).length
    )
      rows.delete(id);
  }
}

export function untouchedLandingDraft(b: Binding, harnessId: string, cwd: string): boolean {
  return (
    !!b.landing &&
    !!b.draft &&
    b.harnessId === harnessId &&
    b.cwd === cwd &&
    !b.retired &&
    !b.materializing &&
    !b.name &&
    !b.revision &&
    !b.firstSubmissionId
  );
}
