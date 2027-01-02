import { SessionServiceError } from './errors.js';
import type { SessionHandle } from './native/adapter.js';

export interface PreparedDraft { handle: SessionHandle; appliedModel?: string; retirementUnconfirmed?: boolean }
type Entry = { scope: string; abort: AbortController; work: Promise<PreparedDraft>; value?: PreparedDraft; timer?: ReturnType<typeof setTimeout>; busy: boolean; retirementUnconfirmed?: boolean };
/** Unsubmitted native ownership only. Never stores a running session or a catalog cache. */
export class PreparedDrafts {
 private readonly entries = new Map<string, Entry>();
 private readonly releasing = new Set<Promise<void>>();
 private readonly retiringIds = new Set<string>();
 private closing = false;
 constructor(private readonly idleMs = 120_000, private readonly limit = 4) {
  if (!Number.isSafeInteger(idleMs) || idleMs < 1 || idleMs > 900_000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 32) throw new Error('Invalid prepared-draft limits');
 }
 peek(id: string) { return this.entries.get(id)?.value; }
 async acquire(id: string, scope: string, create: (signal: AbortSignal) => Promise<SessionHandle>): Promise<PreparedDraft> {
  if (this.closing) throw new SessionServiceError('Draft preparation is closing', 503);
  if (this.retiringIds.has(id)) throw new SessionServiceError('Draft setup cleanup is still pending', 409);
  let entry = this.entries.get(id);
  if (entry && entry.scope !== scope) { await this.release(id); entry = undefined; }
  if (!entry) {
   if (this.entries.size + this.releasing.size >= this.limit) {
    const idle = [...this.entries].find(([, candidate]) => !candidate.busy);
    if (!idle) throw new SessionServiceError('Draft setup is busy; finish or cancel another setup first', 409);
    await this.release(idle[0]);
   }
   const abort = new AbortController();
   entry = { scope, abort, busy: true, work: undefined! };
   const own = entry;
   this.entries.set(id, own);
   own.work = Promise.resolve().then(() => create(abort.signal)).then(async handle => {
    if (abort.signal.aborted || this.entries.get(id) !== own || this.closing) { await handle.dispose(); throw new SessionServiceError('Draft setup was cancelled; no prompt was sent', 409); }
    own.value = { handle }; return own.value;
   }).catch(error => { if (this.entries.get(id) === own) this.entries.delete(id); throw error; });
  }
  if (entry.abort.signal.aborted) throw new SessionServiceError('Native draft retirement is unconfirmed; inspect owned setup before retrying', 409);
  clearTimeout(entry.timer); entry.busy = true;
  return entry.work;
 }
 idle(id: string) {
  const entry = this.entries.get(id); if (!entry || entry.abort.signal.aborted) return;
  entry.busy = false; clearTimeout(entry.timer);
  this.entries.delete(id); this.entries.set(id, entry);
  entry.timer = setTimeout(() => { if (this.entries.get(id) === entry && !entry.busy) void this.release(id); }, this.idleMs);
  entry.timer.unref?.();
 }
 /** Transfer ownership into first admission; cleanup must never reap that execution. */
 take(id: string): PreparedDraft | undefined {
  const entry = this.entries.get(id); if (!entry?.value || entry.abort.signal.aborted) return undefined;
  clearTimeout(entry.timer); this.entries.delete(id); return entry.value;
 }
 /** Cancel setup or an unsubmitted model ACK; never a promoted execution. */
 cancelPreparing(id: string) { const entry = this.entries.get(id); if (entry && (!entry.value || entry.busy)) void this.release(id); }
 release(id: string): Promise<void> {
  const entry = this.entries.get(id); if (!entry) return Promise.resolve();
  if (entry.retirementUnconfirmed) return Promise.reject(new SessionServiceError('Native draft retirement is unconfirmed; inspect owned setup before retrying', 409));
  this.entries.delete(id); clearTimeout(entry.timer); entry.abort.abort(); this.retiringIds.add(id);
  const work = entry.work.then(async value => {
   let failed = false; try { await value.handle.dispose(); } catch { failed = true; }
   if (failed || value.handle.retirementConfirmed?.() === false) {
    // An unconfirmed actor still owns a physical resource slot. Never evict its
    // evidence and keep launching replacements into an uncertain process tree.
    entry.busy = true; entry.retirementUnconfirmed = true; value.retirementUnconfirmed = true; this.entries.set(id, entry); value.handle.nativeOwnershipUnconfirmed?.();
    throw new SessionServiceError('Native draft retirement is unconfirmed; inspect owned setup before retrying', 409);
   }
  }, () => {});
  this.releasing.add(work); void work.finally(() => { this.releasing.delete(work); this.retiringIds.delete(id); }).catch(() => {}); return work;
 }
 async dispose() {
  this.closing = true;
  await Promise.allSettled([...this.entries.keys()].map(id => this.release(id)));
  await Promise.allSettled([...this.releasing]);
 }
}
