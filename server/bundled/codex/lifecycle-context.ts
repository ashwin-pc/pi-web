import type { AdapterPromptInput, ModelOperations } from '@ashwin-pc/pi-web/harnesses';
import {
  type InteractionRequestDto,
  type InterruptReceiptDto,
  type SessionServiceEvent,
  type SessionSnapshotDto,
  type TranscriptMessageDto,
} from '@ashwin-pc/pi-web/harnesses';
import { type CodexApproval } from './approvals.js';
import { type CodexProtocolProfile } from './profiles.js';
import { type CodexQuestionForm } from './questions.js';
import { CodexRpcError, CodexTransport, type NativeObject, type NativeRequest } from './transport.js';

import type { CodexAdapterOptions } from './lifecycle.js';

export type Turn = { executionId?: string; status: 'inProgress' | 'completed' | 'interrupted' | 'failed' };
export type Item = { native: NativeObject; timestamp?: string; completed: boolean };
export type PendingControl = {
  native: NativeRequest;
  turnId: string;
  approval?: CodexApproval;
  question?: CodexQuestionForm;
  request: InteractionRequestDto;
  timer: ReturnType<typeof setTimeout>;
};

/** Shared session state and explicit callbacks; focused components do not own transport lifetime. */
export interface CodexLifecycleContext {
  clearBootstrap(): void;
  activeTurnId: string | undefined;
  bootstrapPending: boolean;
  cancelledItems: Set<string>;
  controls: Map<string, PendingControl>;
  disposing: boolean;
  emit(event: SessionServiceEvent): void;
  emitState(): void;
  harnessId: string;
  historyOmitted: boolean;
  interrupt(expectedExecutionId: string): Promise<InterruptReceiptDto>;
  items: Map<string, Item>;
  lastAssistantByTurn: Map<string, string>;
  live(): CodexTransport;
  modelMutation: 'idle' | 'pending' | 'uncertain';
  nativeControlIds: Map<string, string>;
  nativeId(): string;
  nextTurnApproval: string | undefined;
  nextTurnEffort: string | undefined;
  nextTurnModel: string | undefined;
  observe(method: string, value?: unknown, bytes?: number): void;
  observeOutput(key: string, streaming: boolean): void;
  options: CodexAdapterOptions;
  outputItems: Set<string>;
  profile: CodexProtocolProfile | undefined;
  reconcile(): void;
  rewinding: boolean;
  rpc: CodexTransport | undefined;
  sessionId: string;
  settingsObservers: Set<() => void>;
  snapshot: SessionSnapshotDto;
  state(): SessionSnapshotDto;
  stoppedTurn: string | undefined;
  submitting: AdapterPromptInput | undefined;
  transcript: Map<string, TranscriptMessageDto>;
  turnStatus(value: unknown): Turn['status'];
  turns: Map<string, Turn>;
  removeControl(id: string, reason: 'responded' | 'expired' | 'cancelled' | 'native' | 'disposed'): void;
  activeFlags: string[];
  bootstrapBytes: number;
  bootstrapFailure: CodexRpcError | undefined;
  bootstrapMaxBytes: number;
  bootstrapMaxCount: number;
  bootstrapNotifications: Array<{ method: string; params: unknown }>;
  countMessages(): void;
  cwd: string;
  interruptedTurn(turnId: string, publish: boolean): void;
  modelOperations: ModelOperations;
  nativeRevertPending: boolean;
  notification(method: string, value: unknown): void;
  paginatedHistory: boolean;
  requiredControl(native: NativeRequest): void;
  threadStatus: string;
  turnFailure(turnId: string, error: unknown, publish: boolean): void;
  unavailable(error: string): void;
  updateItem(
    turnId: string,
    native: NativeObject | undefined,
    completed: boolean,
    timestamp?: string,
    publish?: boolean,
  ): void;
}
