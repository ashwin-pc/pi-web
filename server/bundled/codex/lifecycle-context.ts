import type { ModelOperations } from '@ashwin-pc/pi-web/harnesses';
import {
  type InteractionRequestDto,
  type InterruptReceiptDto,
  type SessionServiceEvent,
  type SessionSnapshotDto,
} from '@ashwin-pc/pi-web/harnesses';
import { type CodexApproval } from './approvals.js';
import { type CodexQuestionForm } from './questions.js';
import type { CodexSessionState } from './session-state.js';
import { CodexTransport, type NativeObject, type NativeRequest } from './transport.js';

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
export interface CodexLifecycleContext extends CodexSessionState {
  clearBootstrap(): void;
  emit(event: SessionServiceEvent): void;
  emitState(): void;
  interrupt(expectedExecutionId: string): Promise<InterruptReceiptDto>;
  live(): CodexTransport;
  nativeId(): string;
  observe(method: string, value?: unknown, bytes?: number): void;
  observeOutput(key: string, streaming: boolean): void;
  reconcile(): void;
  state(): SessionSnapshotDto;
  turnStatus(value: unknown): Turn['status'];
  removeControl(id: string, reason: 'responded' | 'expired' | 'cancelled' | 'native' | 'disposed'): void;
  countMessages(): void;
  interruptedTurn(turnId: string, publish: boolean): void;
  models(): ModelOperations;
  notification(method: string, value: unknown): void;
  requiredControl(native: NativeRequest): void;
  turnFailure(turnId: string, error: unknown, publish: boolean): void;
  unavailable(error: string): void;
  updateItem(
    turnId: string,
    native: NativeObject | undefined,
    completed: boolean,
    timestamp?: string,
    publish?: boolean,
  ): void;
  cancelControl(id: string, reason: 'expired' | 'cancelled' | 'disposed'): void;
  commandOutputDelta(turnId: string, itemId: string, item: Item, delta: string): void;
  completeTurn(native: NativeObject | undefined): void;
  textDelta(method: string, params: NativeObject, turnId: string): void;
  usage(usage: NativeObject | undefined): void;
}
