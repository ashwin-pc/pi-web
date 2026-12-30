import type { AdapterCreateInput, SessionAdapter } from './native/adapter.js';
import { PromptNotSubmittedError } from './promptNotSubmitted.js';

/** The portion of a binding owned by the admission checkpoint. */
export interface AdmissionState {
  admissions?: Record<string, 'pending' | 'accepted'>;
  firstSubmissionId?: string;
  materializing?: boolean;
  revision?: number;
}

/** Only inside the serialized ledger write that owns this exact pending send. */
export function releaseRefusedAdmission(row: AdmissionState, id: string): void {
  if (row.admissions?.[id] !== 'pending') throw new Error('Missing pending native admission');
  if (row.materializing) {
    if (row.firstSubmissionId !== id) throw new Error('Different native draft admission');
    delete row.materializing;
    // A double-click queued behind the failed creation must not start another
    // process. Only an explicit Send from the refreshed draft can try again.
    row.revision = (row.revision ?? 0) + 1;
  }
  if (row.firstSubmissionId === id) delete row.firstSubmissionId;
  delete row.admissions[id];
}

/** Creation receives no prompt text. Once a handle is registered or returned,
 * identity checks and setup belong to the owner, not this refusal path. */
export async function createForAdmission(
  adapter: SessionAdapter,
  input: Pick<AdapterCreateInput, 'cwd' | 'sessionId'>,
  release: () => Promise<void>,
) {
  let registered = false;
  try {
    return await adapter.create({ ...input, onRegistered: () => { registered = true; } });
  } catch (error) {
    if (registered) throw error;
    await release();
    throw new PromptNotSubmittedError(error instanceof Error ? error.message : 'Native session setup failed. No prompt was submitted.');
  }
}
