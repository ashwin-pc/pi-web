import type { Binding } from './bindingLedger.js';
import type { BaseSessionStateDto } from './dto.js';
import type { SessionAdapter } from './native/adapter.js';
import type { PreparedDraft } from './preparedDrafts.js';
import type { ApprovalModes } from './approvalModes.js';
import { sessionTitle } from './title.js';
import { projectNativeCapabilities } from './nativeCapabilities.js';

interface DraftProjection {
  adapter: SessionAdapter;
  prepared?: PreparedDraft;
  policies: ApprovalModes;
  invalidSelection: boolean;
}

export function preparedSelectionApplied(
  b: Binding,
  prepared: PreparedDraft | undefined,
  invalidSelection: boolean,
) {
  if (
    !b.selectedModel ||
    !prepared ||
    prepared.retirementUnconfirmed ||
    prepared.appliedModel !== b.selectedModel ||
    invalidSelection
  )
    return false;
  const state = prepared.handle.state();
  return (
    state.model?.id === b.selectedModel &&
    (!b.selectedThinkingLevel || state.thinkingLevel === b.selectedThinkingLevel)
  );
}

/** Pure projection: displaying a draft never prepares or starts a native agent. */
export function projectDraftState(b: Binding, context: DraftProjection): BaseSessionStateDto {
  const { adapter, prepared, policies, invalidSelection } = context;
  const observed = prepared?.retirementUnconfirmed ? undefined : prepared?.handle.state();
  const thinkingLevels = observed?.thinkingLevels ?? b.draftModel?.thinkingLevels ?? [];
  const error = b.materializing
    ? 'First submission is pending or uncertain; it will never be automatically replayed.'
    : prepared?.retirementUnconfirmed
      ? 'Native draft retirement is unconfirmed; inspect owned setup before retrying'
      : invalidSelection
        ? 'Saved model selection is unavailable. Choose an advertised model before sending.'
        : undefined;
  return {
    sessionId: b.id,
    sessionFile: `native:${b.id}`,
    cwd: b.cwd,
    harnessId: b.harnessId,
    sessionTitle: sessionTitle(b.name, b.firstMessage),
    ...(b.name ? { sessionName: b.name } : {}),
    isCreationDraft: true,
    creationRevision: b.revision || 0,
    creationLocked: !!b.materializing,
    approvalMode: policies.view(
      b.id,
      prepared?.handle,
      observed?.approvalMode ?? policies.catalog(b.id),
      b.revision || 0,
    ),
    ...(b.firstSubmissionId
      ? {
          creationSubmission: {
            id: b.firstSubmissionId,
            status: b.admissions?.[b.firstSubmissionId] || 'pending',
          },
        }
      : {}),
    thinkingLevels,
    thinkingLevel:
      observed?.thinkingLevel ?? b.selectedThinkingLevel ?? b.draftModel?.defaultThinkingLevel ?? '',
    capabilities: {
      ...projectNativeCapabilities(adapter.harness.capabilities),
      thinkingLevel: thinkingLevels.length > 0,
      models: !!adapter.modelCatalog || !!adapter.prepareDraft,
      modelPreparation: !!adapter.prepareDraft,
      cwdChange: !b.materializing,
    },
    isStreaming: false,
    isRetrying: false,
    isCompacting: false,
    ...(observed?.model ? { model: observed.model } : {}),
    pendingModel: preparedSelectionApplied(b, prepared, invalidSelection) ? null : (b.draftModel ?? null),
    modelSelectionInvalid: invalidSelection || !!prepared?.retirementUnconfirmed,
    ...(error ? { error } : {}),
    stats: {
      userMessages: 0,
      assistantMessages: 0,
      toolResults: 0,
      totalMessages: 0,
      conversationMessages: 0,
    },
  };
}
