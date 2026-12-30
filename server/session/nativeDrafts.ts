import { randomUUID } from 'node:crypto';
import { assertDirectory } from '../shared/fsList.js';
import { emptyDraftBinding, untouchedLandingDraft } from './draftBindings.js';
import type { Binding } from './bindingLedger.js';
import type { BaseSessionStateDto } from './dto.js';
import { SessionServiceError } from './errors.js';
import type { NativeBindingPort } from './nativeRegistryPorts.js';
import type { NativeSettings } from './nativeSettings.js';

interface DraftPort extends NativeBindingPort {
  bindings(): Iterable<Binding>;
}
type DraftSetup = Pick<NativeSettings, 'prepared' | 'policies' | 'invalidSelections' | 'draftState'>;

/** Owns editable-draft retirement and the implicit landing pointer, never sends. */
export class NativeDrafts {
  private landing?: { id: string; harnessId: string; cwd: string };
  get landingId() {
    return this.landing?.id;
  }
  constructor(
    private readonly host: DraftPort,
    private readonly settings: DraftSetup,
  ) {}
  async initialDraft(harnessId: string, cwd: string) {
    const draft = [...this.host.bindings()].find((b) => untouchedLandingDraft(b, harnessId, cwd));
    const state = draft
      ? this.settings.draftState(draft)
      : await this.createDraft(harnessId, cwd, undefined, true);
    this.landing = { id: state.sessionId, harnessId, cwd: state.cwd };
    return state;
  }
  private async retireDraft(id: string) {
    await this.settings.prepared.release(id);
    this.settings.policies.forget(id);
    // Rotate the implicit entry point in the SAME write. An explicit bookmark
    // for the retired ID must still fail, never follow another user's switch.
    const landing = this.landing?.id === id ? this.landing : undefined;
    const next = landing && emptyDraftBinding(landing.harnessId, landing.cwd, true);
    await this.host.persist((rows) => {
      rows.get(id)!.retired = true;
      if (next) rows.set(next.id, next);
    });
    if (landing && next) landing.id = next.id;
    this.settings.invalidSelections.delete(id);
  }
  async createDraft(harnessId: string, cwd: string, origin?: string, landing = false) {
    return this.host.serial(`draft:${origin || randomUUID()}`, async () => {
      this.host.adapter(harnessId);
      cwd = await assertDirectory(cwd);
      const b = emptyDraftBinding(harnessId, cwd, landing);
      await this.host.persist((rows) => rows.set(b.id, b));
      return this.settings.draftState(b);
    });
  }
  async configureDraft(id: string, harnessId: string, cwd: string, revision?: number) {
    const prior = this.host.binding(id);
    this.host.adapter(harnessId);
    if (prior.draft && !prior.materializing && (revision === undefined || revision === (prior.revision || 0)))
      this.settings.prepared.cancelPreparing(id);
    return this.host.serial(id, async () => {
      const b = this.host.binding(id);
      this.host.adapter(harnessId);
      if (!b.draft || b.materializing || (revision !== undefined && revision !== (b.revision || 0)))
        throw new SessionServiceError(
          'Session selection is no longer editable; refresh before continuing',
          409,
        );
      cwd = await assertDirectory(cwd);
      await this.settings.prepared.release(id);
      this.settings.invalidSelections.delete(id);
      this.settings.policies.forget(id);
      await this.host.persist((rows) => {
        const row = rows.get(id)!;
        if (row.harnessId !== harnessId) {
          delete row.selectedModel;
          delete row.selectedThinkingLevel;
          delete row.draftModel;
        }
        row.harnessId = harnessId;
        row.nativeSession = { harnessId, persistence: 'persistent', status: 'unmaterialized' };
        row.cwd = cwd;
        row.revision = (row.revision || 0) + 1;
      });
      return this.settings.draftState(this.host.binding(id));
    });
  }
  async discardDraft(id: string) {
    const prior = this.host.binding(id);
    if (prior.draft && !prior.materializing) this.settings.prepared.cancelPreparing(id);
    return this.host.serial(id, async () => {
      const b = this.host.binding(id);
      if (!b.draft || b.materializing)
        throw new SessionServiceError('Session admission prevents draft removal', 409);
      await this.retireDraft(id);
      return { id, disposition: 'deleted' as const };
    });
  }
  async replaceDraft(id: string, revision: number | undefined, create: () => Promise<BaseSessionStateDto>) {
    const prior = this.host.binding(id);
    if (prior.draft && !prior.materializing && (revision === undefined || revision === (prior.revision || 0)))
      this.settings.prepared.cancelPreparing(id);
    return this.host.serial(id, async () => {
      const b = this.host.binding(id);
      if (!b.draft || b.materializing || (revision !== undefined && revision !== (b.revision || 0)))
        throw new SessionServiceError('Session is no longer an editable empty draft', 409);
      const next = await create();
      await this.retireDraft(id);
      return next;
    });
  }
}
