import type { LoadedHarnesses } from './load.js';
import type { Provider } from './provider.js';
import { SessionServiceError } from '../session/errors.js';
import type { SessionInfoDto } from '../session/views.js';

const missing = () => new SessionServiceError('Session not found', 404);
const conflict = () => new SessionServiceError('Ambiguous session ownership; no fallback was attempted', 409);

/** Bindings (including disabled owners) and namespace reservations take priority
 * over every index. Never consult a default, infer a claim from a path, or ask
 * a provider to open the session to find out whether it exists. */
export class Ownership {
  readonly indexed: Provider[];
  // A synchronous viewer update may only use a multi-index live object after
  // positive resolution. This is not a lookup cache or a source of new claims.
  private readonly verified = new WeakSet<object>();
  constructor(private readonly host: LoadedHarnesses) {
    this.indexed = [...host.harnesses.values()].filter((provider) => provider.locate);
  }
  reserved(id: string) {
    return this.host.registry.owns(id);
  }
  verifiedLive(session: object) {
    return this.indexed.length === 1 || this.verified.has(session);
  }
  private invalidate(id: string) {
    for (const provider of this.indexed) {
      const session = provider.web?.sessionForId(id);
      if (session) this.verified.delete(session);
    }
  }
  selected(id: string) {
    const provider = this.host.harnesses.get(id);
    if (!provider?.harness.enabled || !provider.harness.available) {
      throw new SessionServiceError('Session harness is unavailable; no fallback was attempted', 409);
    }
    return provider;
  }
  bound(id: string) {
    if (!this.host.registry.owns(id)) return;
    const key = this.host.registry.owner(id);
    if (!key) throw missing();
    const owner = this.selected(key);
    if (owner.locate) throw conflict();
    return owner;
  }
  /** A New request may omit an unknown source hint; reserved IDs, disabled
   * owners, conflicts and index failures are never treated as missing hints. */
  async find(id: string, cwd?: string) {
    if (!id) throw missing();
    const bound = this.bound(id);
    if (bound) return { owner: bound, cwd: this.host.registry.identity(id).cwd };
    try {
      const claims = await Promise.all(
        this.indexed.map(async (owner) => ({ owner, location: await owner.locate!(id, cwd) })),
      );
      const matches = claims.filter((claim) => claim.location !== undefined);
      if (matches.length > 1 || this.reserved(id)) throw conflict();
      const match = matches[0];
      if (!match) {
        this.invalidate(id);
        return;
      }
      if (!match.location || typeof match.location.cwd !== 'string' || !match.location.cwd) throw conflict();
      const owner = this.selected(match.owner.harness.id);
      if (owner !== match.owner) throw conflict();
      if (this.indexed.length > 1) {
        this.invalidate(id);
        const live = owner.web?.sessionForId(id);
        if (live) this.verified.add(live);
      }
      return { owner, cwd: match.location.cwd };
    } catch (error) {
      this.invalidate(id);
      throw error;
    }
  }
  async resolve(id: string, cwd?: string) {
    const claim = await this.find(id, cwd);
    if (!claim) throw missing();
    return claim;
  }
  async owner(id: string, cwd?: string) {
    return (await this.resolve(id, cwd)).owner;
  }
  async list(cwds: string[]) {
    const rows = new Map<string, SessionInfoDto>();
    const conflicts = new Set<string>();
    for (const provider of this.indexed) {
      if (!provider.harness.available || !provider.harness.enabled) continue;
      for (const row of await provider.list(cwds)) {
        const id = row.id;
        if (this.host.registry.owns(id) || conflicts.has(id)) continue;
        const prev = rows.get(id);
        if (prev && (prev.harnessId !== provider.harness.id || prev.path !== row.path)) {
          rows.delete(id);
          this.invalidate(id);
          conflicts.add(id);
        } else rows.set(id, { ...row, harnessId: provider.harness.id });
      }
    }
    // Preserve disabled bindings for diagnosis without launching their providers.
    return [...rows.values(), ...this.host.registry.list()].sort(
      (a, b) => Date.parse(b.modified) - Date.parse(a.modified),
    );
  }
}
