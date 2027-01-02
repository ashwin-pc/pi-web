import type { ModelOperations } from '@ashwin-pc/pi-web/harnesses';
import { approvalChoices } from './approval-mode.js';

import { isServiceRejection, modelCatalog, requiredString } from './protocol.js';

import type { CodexLifecycleContext } from './lifecycle-context.js';

/** Pinned-profile selection and acknowledgement/settings quarantine. */
export class CodexModels {
  constructor(private readonly host: CodexLifecycleContext) {}

  async setApprovalMode(mode: string): Promise<void> {
    if (this.host.profile?.version !== '0.166.0')
      throw new Error('Approval policy selection is unsupported for this Codex profile');
    if (!approvalChoices.some((choice) => choice.id === mode))
      throw new Error('Unsupported Codex approval policy');
    this.host.live();
    if (
      this.host.rewinding ||
      this.host.modelMutation !== 'idle' ||
      this.host.controls.size ||
      this.host.submitting ||
      this.host.activeTurnId ||
      this.host.snapshot.phase !== 'idle'
    )
      throw new Error(
        'Approval policy selection requires an idle Codex session without pending mutations or approvals',
      );
    this.host.nextTurnApproval = mode;
    this.host.snapshot.approvalMode = { ...this.host.snapshot.approvalMode!, pending: mode };
    this.host.emitState();
  }
  readonly modelOperations: ModelOperations = {
    supportsSelection: () =>
      this.host.profile?.settingsMutation === true || this.host.profile?.version === '0.166.0',
    mutationState: () => this.host.modelMutation,
    list: async () => {
      const rpc = this.host.live();
      const models = await modelCatalog(rpc, this.host.harnessId);
      const observed = this.host.snapshot.model;
      const current = models.find((row) => row.id === observed?.id);
      // Only decorate an observed native id. A staged override isn't effective yet.
      if (observed && current && !this.host.profile?.settingsMutation) observed.name = current.name;
      const effective = this.host.nextTurnModel
        ? models.find((row) => row.id === this.host.nextTurnModel)
        : current;
      const thinkingLevels =
        this.host.profile?.version === '0.166.0' ? (effective?.thinkingLevels ?? []) : [];
      const thinkingLevel = thinkingLevels.length
        ? (this.host.nextTurnEffort ??
          (this.host.nextTurnModel
            ? effective?.defaultThinkingLevel
            : this.host.snapshot.nativeSettings?.reasoningEffort) ??
          effective?.defaultThinkingLevel ??
          '')
        : '';
      this.host.snapshot.thinkingLevels = thinkingLevels;
      this.host.snapshot.thinkingLevel = thinkingLevel;
      this.host.snapshot.capabilities.thinkingLevel =
        this.host.profile?.version === '0.166.0' && models.some((row) => Boolean(row.thinkingLevels?.length));
      return {
        cwd: this.host.snapshot.cwd,
        current: this.host.snapshot.model,
        pendingModel: this.host.snapshot.pendingModel ?? null,
        models,
        thinkingLevel,
        thinkingLevels,
      };
    },
    select: async (selection) => {
      if (this.host.profile?.version === '0.166.0') {
        if (selection.kind !== 'native') throw new Error('Codex requires a native model selection value');
        if (
          this.host.rewinding ||
          this.host.snapshot.phase !== 'idle' ||
          this.host.submitting ||
          this.host.activeTurnId
        )
          throw new Error('Model selection requires an idle Codex session');
        const catalog = await this.modelOperations.list();
        const model = catalog.models.find((row) => row.id === selection.model);
        if (!model) throw new Error('Model is not in the native Codex catalog');
        if (selection.thinkingLevel !== undefined && !model.thinkingLevels?.includes(selection.thinkingLevel))
          throw new Error('Reasoning effort is not supported by this Codex model');
        this.host.nextTurnEffort = selection.thinkingLevel;
        this.host.nextTurnModel = model.id;
        this.host.snapshot.thinkingLevels = model.thinkingLevels ?? [];
        this.host.snapshot.thinkingLevel = selection.thinkingLevel ?? model.defaultThinkingLevel ?? '';
        this.host.snapshot.pendingModel = this.host.snapshot.model?.id === model.id ? null : model;
        delete this.host.snapshot.error;
        this.host.emitState();
        return this.host.state();
      }
      if (!this.host.profile?.settingsMutation)
        throw new Error(
          'Model/settings mutation is not validated for this Codex protocol profile; no native operation was sent',
        );
      if (selection.kind !== 'native') throw new Error('Codex requires a native model selection value');
      if (this.host.modelMutation !== 'idle')
        throw new Error(
          'Model mutation is pending or uncertain; explicitly reopen to reconcile before another mutation',
        );
      const model = requiredString(selection.model, 'model selection value');
      this.host.live();
      this.host.modelMutation = 'pending';
      this.host.emitState();
      let settingsObserved = false;
      // Public metadata-only operation. No inference, global config or unrelated overrides.
      let timer: ReturnType<typeof setTimeout> | undefined;
      let observed!: () => void;
      const notification = new Promise<void>((resolve, reject) => {
        observed = () => {
          settingsObserved = true;
          resolve();
        };
        timer = setTimeout(
          () =>
            reject(
              new Error(
                'Model update is uncertain: native acknowledgement/settings did not both settle; explicitly reopen to reconcile, do not retry',
              ),
            ),
          this.host.options.modelNotificationTimeoutMs ?? 5_000,
        );
      });
      this.host.settingsObservers.add(observed);
      try {
        await Promise.all([
          this.host.live().request('thread/settings/update', { threadId: this.host.nativeId(), model }),
          notification,
        ]);
        this.host.modelMutation = 'idle';
        this.host.emitState();
        return this.host.state();
      } catch (error) {
        // No request ID exists on settings notifications. A timed-out operation
        // quarantines this transport: no later request can consume its late event.
        // Only disposing/reopening into an authoritative native resume reconciles.
        const explicitRejection = isServiceRejection(error) && !settingsObserved;
        this.host.modelMutation = explicitRejection ? 'idle' : 'uncertain';
        if (!explicitRejection)
          this.host.snapshot.error =
            'Model update is uncertain; prompt, selection, model edits and deletion are blocked. Explicitly reopen this session to reconcile native settings.';
        this.host.emitState();
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
        this.host.settingsObservers.delete(observed);
      }
    },
  };
}
