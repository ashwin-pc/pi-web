import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { compactRetiredDrafts } from './draftBindings.js';
import type { NativeSessionRefDto } from './native/dto.js';
import type { ModelDto } from './dto.js';

export interface Binding {
  id: string;
  harnessId: string;
  nativeSession: NativeSessionRefDto;
  cwd: string;
  created: string;
  modified: string;
  name?: string;
  firstMessage?: string;
  landing?: true;
  draft?: boolean;
  retired?: boolean;
  revision?: number;
  materializing?: boolean;
  firstSubmissionId?: string;
  /** Only positively identified ordinary sends may be reconciled as prompts. */
  pendingPromptId?: string;
  admissions?: Record<string, 'pending' | 'accepted'>;
  editReceipts?: Record<string, string>;
  draftModel?: ModelDto;
  selectedModel?: string;
  selectedThinkingLevel?: string;
}

export async function loadBindings(file: string): Promise<Map<string, Binding>> {
  const bindings = new Map<string, Binding>();
  let value: unknown;
  try {
    value = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return bindings;
    throw error;
  }
  const data = value as { version?: unknown; bindings?: unknown; drafts?: unknown };
  if (
    (data?.version !== 1 && data?.version !== 2) ||
    !Array.isArray(data.bindings) ||
    (data.drafts !== undefined && !Array.isArray(data.drafts))
  ) {
    throw new Error('Invalid native harness bindings');
  }
  for (const row of [...data.bindings, ...(Array.isArray(data.drafts) ? data.drafts : [])]) {
    if (
      !row ||
      typeof row !== 'object' ||
      typeof row.id !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(row.id) ||
      typeof row.harnessId !== 'string' ||
      !row.harnessId ||
      typeof row.cwd !== 'string' ||
      typeof row.created !== 'string' ||
      typeof row.modified !== 'string' ||
      row.nativeSession?.harnessId !== row.harnessId ||
      (!row.draft && typeof row.nativeSession.sessionId !== 'string') ||
      bindings.has(row.id)
    ) {
      throw new Error('Invalid native harness binding');
    }
    if (row.landing !== undefined && row.landing !== true) throw new Error('Invalid startup draft metadata');
    if (
      (row.draft !== undefined && typeof row.draft !== 'boolean') ||
      (row.retired !== undefined && typeof row.retired !== 'boolean') ||
      (row.materializing !== undefined && typeof row.materializing !== 'boolean') ||
      (row.draft && (!Number.isSafeInteger(row.revision) || row.revision < 0 || !row.admissions))
    ) {
      throw new Error('Invalid deferred session metadata');
    }
    if (
      row.admissions !== undefined &&
      (!row.admissions ||
        typeof row.admissions !== 'object' ||
        Array.isArray(row.admissions) ||
        Object.keys(row.admissions).length > 4096 ||
        Object.entries(row.admissions).some(
          ([key, status]) => !key || key.length > 128 || (status !== 'pending' && status !== 'accepted'),
        ))
    ) {
      throw new Error('Invalid durable session admission ledger');
    }
    if (
      row.pendingPromptId !== undefined &&
      (typeof row.pendingPromptId !== 'string' || row.admissions?.[row.pendingPromptId] !== 'pending')
    ) {
      throw new Error('Invalid pending prompt receipt');
    }
    if (
      row.editReceipts !== undefined &&
      (!row.editReceipts ||
        typeof row.editReceipts !== 'object' ||
        Array.isArray(row.editReceipts) ||
        Object.entries(row.editReceipts).some(
          ([key, hash]) =>
            row.admissions?.[key] !== 'accepted' || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash),
        ))
    ) {
      throw new Error('Invalid legacy edit receipt');
    }
    if (
      row.firstSubmissionId !== undefined &&
      (typeof row.firstSubmissionId !== 'string' ||
        !row.firstSubmissionId ||
        row.firstSubmissionId.length > 128 ||
        !Object.prototype.hasOwnProperty.call(row.admissions || {}, row.firstSubmissionId))
    ) {
      throw new Error('Invalid first-admission receipt');
    }
    if (
      row.selectedThinkingLevel !== undefined &&
      (!row.selectedModel ||
        typeof row.selectedThinkingLevel !== 'string' ||
        !row.selectedThinkingLevel ||
        row.selectedThinkingLevel.length > 128)
    ) {
      throw new Error('Invalid saved reasoning level');
    }
    bindings.set(row.id, structuredClone(row));
  }
  return bindings;
}

/** One serialized, atomic commit path; failed writes never publish partial memory. */
export class BindingLedger {
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) {}

  settled() {
    return this.writing;
  }

  commit(
    current: () => Map<string, Binding>,
    change: (rows: Map<string, Binding>) => void,
    publish: (rows: Map<string, Binding>) => void,
  ) {
    const next = this.writing.then(async () => {
      const rows = structuredClone(current());
      change(rows);
      compactRetiredDrafts(rows);
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${randomUUID()}.tmp`;
      const all = [...rows.values()];
      const drafts = all.filter((b) => b.draft);
      // v1 readers ignore unknown fields and cannot honor namespace claims. A
      // version bump deliberately rejects those binaries on rollback, rather
      // than allowing their unknown-ID fallback to claim a compacted draft.
      const data = {
        version: 2,
        bindings: all.filter((b) => !b.draft),
        ...(drafts.length ? { drafts } : {}),
      };
      await writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
      await rename(tmp, this.file);
      publish(rows);
    });
    this.writing = next.catch(() => {});
    return next;
  }
}
