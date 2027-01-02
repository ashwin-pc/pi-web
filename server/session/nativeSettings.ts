import { preparedSelectionApplied, projectDraftState } from './draftProjection.js';
import { ApprovalModes, applyApprovalMode } from './approvalModes.js';
import { PreparedDrafts, type PreparedDraft } from './preparedDrafts.js';
import type { Binding } from './bindingLedger.js';
import { SessionServiceError } from './errors.js';
import type { ExpectedIdentity } from '../harnesses/identity.js';
import type { SessionHandle } from './native/adapter.js';
import type { SessionSnapshotDto } from './native/dto.js';
import type { BaseSessionStateDto } from './dto.js';
import type { NativeBindingPort } from './nativeRegistryPorts.js';

interface SettingsPort extends NativeBindingPort {
  accepted(handle: SessionHandle, expected: ExpectedIdentity): Promise<SessionHandle>;
  expected(binding: Binding): ExpectedIdentity;
  get(id: string): Promise<SessionHandle>;
  currentHandle(id: string): SessionHandle | undefined;
  isQuarantined(id: string): boolean;
  quarantine(id: string): void;
  hasFollowUps(id: string): boolean;
  isStopping(id: string): boolean;
  projectState(state: SessionSnapshotDto): BaseSessionStateDto;
  publish(handle: SessionHandle): Promise<void>;
}

/** Owns retained preparation, advertised policies and model-selection intent. */
export class NativeSettings {
  readonly prepared: PreparedDrafts;
  readonly policies = new ApprovalModes();
  readonly invalidSelections = new Set<string>();
  constructor(
    private readonly host: SettingsPort,
    limits: { preparedDraftIdleMs?: number; maxPreparedDrafts?: number },
  ) {
    this.prepared = new PreparedDrafts(limits.preparedDraftIdleMs, limits.maxPreparedDrafts);
  }
  preparedSelectionApplied(b: Binding, prepared: PreparedDraft | undefined) {
    return preparedSelectionApplied(b, prepared, this.invalidSelections.has(b.id));
  }
  draftState(b: Binding): BaseSessionStateDto {
    return projectDraftState(b, {
      adapter: this.host.adapter(b.harnessId),
      prepared: this.prepared.peek(b.id),
      policies: this.policies,
      invalidSelection: this.invalidSelections.has(b.id),
    });
  }
  async preparedFor(b: Binding, restore = true): Promise<PreparedDraft> {
    const adapter = this.host.adapter(b.harnessId);
    if (!adapter.prepareDraft)
      throw new SessionServiceError('This harness does not require retained draft setup', 400);
    const prior = this.prepared.peek(b.id);
    if (
      prior &&
      (prior.handle.state().phase === 'unavailable' ||
        prior.handle.modelOperations?.mutationState() === 'uncertain')
    )
      await this.prepared.release(b.id);
    const prepared = await this.prepared.acquire(b.id, JSON.stringify([b.harnessId, b.cwd]), async (signal) =>
      this.host.accepted(
        await adapter.prepareDraft!({ sessionId: b.id, cwd: b.cwd, signal }),
        this.host.expected(b),
      ),
    );
    try {
      const ops = prepared.handle.modelOperations;
      if (!ops?.supportsSelection() || prepared.handle.state().phase !== 'idle')
        throw new SessionServiceError(
          'Native session did not advertise an available model catalog; no prompt was sent',
          409,
        );
      if (restore && b.selectedModel) {
        const catalog = await ops.list();
        if (!catalog.models.some((model) => model.id === b.selectedModel)) {
          this.invalidSelections.add(b.id);
          return prepared;
        }
        if (!this.preparedSelectionApplied(b, prepared)) {
          this.invalidSelections.add(b.id);
          await ops.select({
            kind: 'native',
            model: b.selectedModel,
            thinkingLevel: b.selectedThinkingLevel,
          });
          prepared.appliedModel = b.selectedModel;
        }
        this.invalidSelections.delete(b.id);
      }
      const policy = this.policies.draft(b.id);
      if (policy) await applyApprovalMode(prepared.handle, policy);
      return prepared;
    } catch (error) {
      await this.prepared.release(b.id);
      throw error;
    }
  }
  async prepareModels(id: string, revision: number) {
    return this.host.serial(id, async () => {
      const b = this.host.binding(id);
      if (!b.draft || b.materializing || revision !== (b.revision || 0))
        throw new SessionServiceError('Draft configuration changed; no setup was started', 409);
      try {
        await this.preparedFor(b);
        return this.draftState(this.host.binding(id));
      } finally {
        this.prepared.idle(id);
      }
    });
  }
  async cancelPreparation(id: string, revision: number) {
    const prior = this.host.binding(id);
    if (!prior.draft || prior.materializing || revision !== (prior.revision || 0))
      throw new SessionServiceError('Draft admission prevents setup cancellation', 409);
    this.prepared.cancelPreparing(id);
    return this.host.serial(id, async () => {
      const b = this.host.binding(id);
      if (!b.draft || b.materializing || revision !== (b.revision || 0))
        throw new SessionServiceError('Draft configuration changed', 409);
      await this.prepared.release(id);
      return this.draftState(b);
    });
  }
  // Reuse only the untouched startup draft, never select an arbitrary user's
  // draft or start/replay a native conversation because the server booted.
  async models(id: string) {
    return this.host.serial(id, async () => {
      const b = this.host.binding(id);
      if (b.draft) {
        let prepared = this.prepared.peek(id);
        if (prepared?.retirementUnconfirmed)
          throw new SessionServiceError(
            'Native draft retirement is unconfirmed; inspect owned setup before retrying',
            409,
          );
        if (prepared?.handle.state().phase === 'unavailable') {
          await this.prepared.release(id);
          prepared = undefined;
        }
        const draftCatalog = !prepared
          ? await this.host.adapter(b.harnessId).modelCatalog?.(b.cwd)
          : undefined;
        const catalog = prepared ? await prepared.handle.modelOperations?.list() : draftCatalog;
        if (prepared) this.prepared.idle(id);
        else this.policies.advertise(id, draftCatalog?.approvalMode);
        const selected = b.selectedModel
          ? catalog?.models.find((row) => row.id === b.selectedModel)
          : catalog?.current;
        // Without a staged selection the adapter owns the effective model and
        // effort together. A catalog recommendation need not match this workspace.
        const staged = !prepared && !!b.selectedModel;
        const thinkingLevels = staged ? selected?.thinkingLevels : catalog?.thinkingLevels;
        const thinkingLevel = staged
          ? (b.selectedThinkingLevel ?? selected?.defaultThinkingLevel)
          : catalog?.thinkingLevel;
        return {
          cwd: b.cwd,
          creationRevision: b.revision || 0,
          approvalMode: this.draftState(b).approvalMode,
          modelSelectionInvalid: this.invalidSelections.has(id),
          current: catalog?.current,
          pendingModel: this.preparedSelectionApplied(b, prepared) ? null : (b.draftModel ?? null),
          models: catalog?.models || [],
          thinkingLevel: thinkingLevel ?? '',
          thinkingLevels: thinkingLevels ?? [],
          catalogRefreshFailed: false,
        };
      }
      const h = await this.host.get(id);
      if (!h.modelOperations?.supportsSelection()) {
        const state = h.state();
        return {
          cwd: state.cwd,
          current: state.model,
          thinkingLevel: state.nativeSettings?.reasoningEffort || '',
          thinkingLevels: [] as string[],
          models: [],
          catalogRefreshFailed: false,
        };
      }
      const result = await h.modelOperations.list();
      return { ...result, current: result.current, catalogRefreshFailed: false };
    });
  }
  async setApprovalMode(id: string, revision: string, mode: string) {
    return this.host.serial(id, async () => {
      const b = this.host.binding(id),
        handle = b.draft ? this.prepared.peek(id)?.handle : this.host.currentHandle(id);
      if (
        b.materializing ||
        this.host.isQuarantined(id) ||
        this.host.hasFollowUps(id) ||
        this.host.isStopping(id) ||
        Object.values(b.admissions ?? {}).includes('pending')
      )
        throw new SessionServiceError('Wait for the session to become idle.', 409);
      const options = b.draft
        ? this.draftState(b).approvalMode
        : handle && this.host.projectState(handle.state()).approvalMode;
      if (!options || revision !== options.revision || !options.choices.some((choice) => choice.id === mode))
        throw new SessionServiceError('Approval options changed. Reopen settings before continuing.', 409);
      if (!b.draft) {
        await applyApprovalMode(handle!, mode);
        return this.host.projectState(handle!.state());
      }
      try {
        if (handle) {
          const prepared = await this.preparedFor(b);
          if (prepared.handle !== handle)
            throw new SessionServiceError('Draft setup changed. Reopen settings.', 409);
          await applyApprovalMode(handle, mode);
        } else if (options.timing !== 'next-turn')
          throw new SessionServiceError('Prepare this session first.', 409);
        // Older Send requests must not silently inherit a changed draft policy.
        await this.host.persist((rows) => {
          rows.get(id)!.revision = (b.revision || 0) + 1;
        });
        this.policies.stage(id, mode);
        return this.draftState(this.host.binding(id));
      } catch (error) {
        if (handle) await this.prepared.release(id);
        throw error;
      } finally {
        this.prepared.idle(id);
      }
    });
  }
  async setModel(id: string, provider: string, model: string, thinkingLevel?: string, revision?: number) {
    return this.host.serial(id, async () => {
      if (thinkingLevel !== undefined && (!thinkingLevel || thinkingLevel.length > 128))
        throw new SessionServiceError('Invalid reasoning level', 400);
      const b = this.host.binding(id);
      if (b.draft) {
        if (b.materializing || provider !== b.harnessId)
          throw new SessionServiceError('Draft model selection is unavailable', 409);
        const adapter = this.host.adapter(b.harnessId);
        if (adapter.prepareDraft) {
          if (revision !== (b.revision || 0))
            throw new SessionServiceError(
              'Draft configuration changed; refresh before selecting a model',
              409,
            );
          if (!model || model.length > 4096) throw new SessionServiceError('Invalid model identifier', 400);
          // Explicit intent precedes native setup/ACK, including an option that went
          // stale in another tab. A failed choice must never silently enable default send.
          this.invalidSelections.add(id);
          await this.host.persist((rows) => {
            const row = rows.get(id)!;
            row.selectedModel = model;
            row.selectedThinkingLevel = thinkingLevel;
            if (row.draftModel?.id !== model) delete row.draftModel;
            row.revision = (row.revision || 0) + 1;
          });
          const prepared = await this.preparedFor(this.host.binding(id), false);
          try {
            const ops = prepared.handle.modelOperations,
              selected = (await ops?.list())?.models.find((m) => m.id === model);
            if (!ops?.supportsSelection() || !selected)
              throw new SessionServiceError('Model is not in the authoritative native catalog', 400);
            await this.host.persist((rows) => {
              rows.get(id)!.draftModel = selected;
            });
            delete prepared.appliedModel;
            await ops.select({ kind: 'native', model, thinkingLevel });
            prepared.appliedModel = model;
            this.invalidSelections.delete(id);
            return this.draftState(this.host.binding(id));
          } finally {
            this.prepared.idle(id);
          }
        }
        const catalog = await adapter.modelCatalog?.(b.cwd),
          selected = catalog?.models.find((m) => m.id === model);
        if (!selected) throw new SessionServiceError('Model is not in the native catalog', 400);
        if (thinkingLevel && !selected.thinkingLevels?.includes(thinkingLevel))
          throw new SessionServiceError('Reasoning level is not available for this model', 400);
        await this.host.persist((rows) => {
          const row = rows.get(id)!;
          row.selectedModel = model;
          row.selectedThinkingLevel = thinkingLevel;
          row.draftModel = selected;
          row.revision = (row.revision || 0) + 1;
        });
        return this.draftState(this.host.binding(id));
      }
      const h = await this.host.get(id);
      if (provider !== h.harnessId || !h.modelOperations?.supportsSelection())
        throw new SessionServiceError('Unsupported native model selection or reasoning override', 400);
      if (h.state().phase !== 'idle' || this.host.isQuarantined(id))
        throw new SessionServiceError('Model selection requires an idle, reconciled session', 409);
      await h.modelOperations.select({ kind: 'native', model, thinkingLevel });
      try {
        await this.host.persist((rows) => {
          const row = rows.get(id)!;
          row.selectedModel = model;
          row.selectedThinkingLevel = thinkingLevel;
        });
      } catch {
        this.host.quarantine(id);
        throw new SessionServiceError(
          'Model selection persistence failed; explicitly reopen before prompting',
          500,
        );
      }
      this.invalidSelections.delete(id);
      await this.host.publish(h);
      return this.host.projectState(h.state());
    });
  }
}
