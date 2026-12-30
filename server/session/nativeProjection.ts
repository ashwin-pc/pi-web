import type { Binding } from './bindingLedger.js';
import type { MessageDto as NativeMessageDto, SessionSnapshotDto } from './native/dto.js';
import type { BaseSessionStateDto, JsonValue, MessageDto } from './dto.js';
import { projectNativeCapabilities } from './nativeCapabilities.js';
import { sessionTitle } from './title.js';

export function projectNativeState(
  state: SessionSnapshotDto,
  b: Binding,
  options: {
    approvalMode: BaseSessionStateDto['approvalMode'];
    followUps: string[];
    invalidSelection: boolean;
  },
): BaseSessionStateDto {
  const name = b.name || state.sessionName;
  return {
    cwd: state.cwd,
    sessionId: state.sessionId,
    sessionFile: `native:${state.sessionId}`,
    harnessId: state.harnessId,
    sessionTitle: sessionTitle(name, b.firstMessage),
    ...(name ? { sessionName: name } : {}),
    capabilities: projectNativeCapabilities(state.capabilities),
    approvalMode: options.approvalMode,
    queue: {
      steering: [],
      followUp: options.followUps,
    },
    isStreaming: nativeRuntime(state).isRunning,
    isRetrying: false,
    isCompacting: false,
    ...(state.activeExecution ? { activeExecution: { id: state.activeExecution.id } } : {}),
    isCreationDraft: false,
    creationLocked: Object.values(b.admissions || {}).includes('pending'),
    ...(b.firstSubmissionId
      ? {
          creationSubmission: {
            id: b.firstSubmissionId,
            status: b.admissions?.[b.firstSubmissionId] || 'pending',
          },
        }
      : {}),
    pendingModel: state.pendingModel ?? null,
    modelSelectionInvalid: options.invalidSelection,
    ...(state.model ? { model: state.model } : {}),
    thinkingLevel: state.thinkingLevel ?? state.nativeSettings?.reasoningEffort ?? '',
    thinkingLevels: state.thinkingLevels ?? [],
    stats: { ...state.stats, conversationMessages: state.stats.totalMessages },
    ...(options.invalidSelection
      ? {
          error:
            'Saved model selection is unavailable. Choose an available model before sending another prompt; history remains accessible.',
        }
      : state.error
        ? { error: state.error }
        : {}),
  };
}

/** Display-only translation; never consumed as admission evidence. */
export function projectNativeMessages(rows: NativeMessageDto[]): MessageDto[] {
  const result: MessageDto[] = [];
  for (const row of rows) {
    const parts = row.parts ?? [],
      text = parts
        .filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join('\n');
    const tools = parts.filter((p) => p.type === 'toolCall');
    // Preserve native ordering and thinking rather than flattening everything into prose.
    // This is display content, not a fabricated Pi SDK message/event.
    const content = parts.map((p) =>
      p.type === 'toolCall'
        ? {
            type: p.type,
            id: p.toolCallId,
            toolName: p.toolName,
            args: p.args,
            ...(p.presentation?.kind === 'inline-question' && !p.result
              ? { status: p.status, presentation: p.presentation.kind }
              : p.status === 'completed' && !p.result
                ? { status: p.status }
                : {}),
          }
        : JSON.parse(JSON.stringify(p)),
    ) as JsonValue;
    const common = {
      entryId: row.id,
      text,
      content,
      ...(row.errorMessage ? { errorMessage: row.errorMessage } : {}),
    };
    if (row.role === 'user') result.push({ role: 'user', ...common });
    else
      result.push({
        role: 'assistant',
        ...common,
        isError: row.status === 'error',
        ...(row.stopped ? { stopped: true } : {}),
        ...(row.interrupted ? { interrupted: true } : {}),
        toolCalls: tools.map((p) => ({ id: p.toolCallId, toolName: p.toolName, args: p.args })),
      });
    for (const tool of tools)
      if (tool.result) {
        const text = tool.result.parts.map((p) => (p.type === 'text' ? p.text : '[image]')).join('\n');
        result.push({
          role: 'toolResult',
          entryId: `${row.id}:${tool.toolCallId}:result`,
          toolCallId: tool.toolCallId,
          toolName: tool.toolName,
          toolArgs: tool.args,
          isError: tool.result.isError,
          text,
          ...(tool.presentation?.kind === 'unified-diff'
            ? { toolDiff: { format: 'unified' as const } }
            : tool.presentation?.kind === 'edit-diff' && tool.presentation.result
              ? { toolDiff: { format: 'edit' as const, change: tool.presentation.result } }
              : {}),
          content: JSON.parse(JSON.stringify(tool.result.parts)) as JsonValue,
          ...(tool.result.details !== undefined ? { details: tool.result.details } : {}),
          ...(tool.result.isError
            ? {
                errorMessage:
                  text.trim() ||
                  (tool.status === 'cancelled' ? 'Tool cancelled.' : 'Tool failed without returning output.'),
              }
            : {}),
        });
      }
  }
  return result;
}

export function nativeRuntime(state: SessionSnapshotDto, pendingMessageCount = 0) {
  const running = !!state.activeExecution || ['starting', 'running', 'settling'].includes(state.phase);
  return {
    loaded: true,
    isRunning: running,
    isStreaming: running,
    isRetrying: false,
    isCompacting: false,
    pendingMessageCount,
  };
}
