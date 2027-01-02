// A driver implements one handle per live session. host.sessions(driver) adds
// the shared draft, routing, persistence, execution and admission behavior.
import type {
  ApprovalModeDto,
  HarnessDescriptorDto,
  InteractionResponseDto,
  InterruptReceiptDto,
  MessageDto,
  NativeSessionRefDto,
  PromptInputDto,
  PromptReceiptDto,
  SessionServiceEvent,
  SessionSnapshotDto,
  ModelsResultDto,
} from './dto.js';
// Installed plugins may load the built SDK while the host runs from source.
const refusal = Symbol.for('@ashwin-pc/pi-web/NativePromptRejectedError');
/** The native owner explicitly refused this prompt without starting it.
 * Never use for timeouts, lost responses, invalid receipts or partial acceptance. */
export class NativePromptRejectedError extends Error {
  readonly [refusal] = true;
  static is(error: unknown): error is NativePromptRejectedError {
    return error instanceof Error && Reflect.get(error, refusal) === true;
  }
}
export interface AdapterPromptInput extends PromptInputDto {
  executionId: string;
}
export interface AdapterCreateInput {
  cwd: string;
  sessionId?: string;
  persistence?: 'persistent' | 'ephemeral';
  signal?: AbortSignal;
  onRegistered?(handle: SessionHandle): void;
}
export interface AdapterOpenInput {
  sessionId: string;
  cwd: string;
  nativeSession: NativeSessionRefDto;
}
export interface AdapterSessionInfo {
  nativeSession: NativeSessionRefDto;
  cwd: string;
  name?: string;
  firstMessage?: string;
  created?: string;
  modified: string;
  messageCount?: number;
}
export interface ModelOperations {
  supportsSelection(): boolean;
  mutationState(): 'idle' | 'pending' | 'uncertain';
  list(): Promise<ModelsResultDto>;
  select(selection: { kind: 'native'; model: string; thinkingLevel?: string }): Promise<SessionSnapshotDto>;
}
export interface SessionHandle {
  readonly sessionId: string;
  readonly harnessId: string;
  readonly modelOperations?: ModelOperations;
  state(): SessionSnapshotDto;
  messages(): Promise<MessageDto[]>;
  /** Idle only. Advertise options and the acknowledged/pending policy in state(). */
  setApprovalMode?(mode: string): Promise<void>;
  /** Rewind before an advertised user entry, never prompt or switch threads.
   * Resolve only after verifying the exact native prefix and publishing it via messages(). */
  rewind?(reference: string): Promise<void>;
  /** Read-only positive native history evidence for one exact client ID.
   * Called only by explicit reopen on an idle owner. Return undefined for absent,
   * duplicate or unverifiable evidence; never infer refusal or replay permission. */
  findAdmission?(clientMessageId: string): Promise<
    | {
        clientMessageId: string;
        nativeExecutionId: string;
        firstMessage?: string;
      }
    | undefined
  >;
  prompt(input: AdapterPromptInput): Promise<PromptReceiptDto>;
  interrupt(expectedExecutionId: string): Promise<InterruptReceiptDto>;
  respondInteraction(response: InteractionResponseDto): boolean;
  cancelInteractions(reason: 'timeout' | 'disconnect' | 'disposed'): void;
  subscribe(listener: (event: SessionServiceEvent) => void): () => void;
  dispose(): Promise<void>;
  retirementConfirmed?(): boolean;
  nativeOwnershipUnconfirmed?(): void;
}
/** Host-observed evidence only; no mutable binding or admission ledger escapes. */
export interface InterruptedRecoveryEvidence {
  readonly coldOpenStatus: string | undefined;
  readonly nativeStatus: string;
  readonly persistence: string;
  readonly hasReplayWitness: boolean;
  readonly materializing: boolean;
  readonly firstMessage: string | undefined;
  readonly firstSubmissionAccepted: boolean;
  readonly admissionCount: number;
  readonly hasEditReceipts: boolean;
}
export interface SessionAdapter {
  webIdentity: 'host';
  harness: HarnessDescriptorDto;
  /** Read the installed native catalog and optional preselectable policies without creating a session.
   * current, when supplied, is the authoritative model the first accepted turn will use
   * without a selection in this workspace/configuration context (provider, id and name).
   * Omit it when unresolved; catalog order or a built-in default is not effective configuration.
   * Automatic routing must not pretend to identify an unobserved concrete model.
   * If configuration changes before send, revalidate/invalidate the preview or retain its
   * effective selection without changing unrelated policies; never silently substitute. */
  modelCatalog?(cwd: string): Promise<ModelsResultDto & { approvalMode?: ApprovalModeDto }>;
  /** Explicit pre-prompt setup retains the eventual session; never discovery by dummy prompt.
   * Its observed state().model carries the same effective-current contract as modelCatalog. */
  prepareDraft?(input: AdapterCreateInput): Promise<SessionHandle>;
  create(input: AdapterCreateInput): Promise<SessionHandle>;
  open(input: AdapterOpenInput): Promise<SessionHandle>;
  /** Explicit view/reopen eligibility only (including saved-URL viewer bootstrap).
   * Missing, throwing or non-true policies fail closed. Evidence is immutable. */
  canRecoverInterrupted?(evidence: Readonly<InterruptedRecoveryEvidence>): boolean;
  /** Independently verify a lost first execution and its adapter-specific transcript
   * before returning a resumable handle. Never create, prompt or grant. */
  recoverInterrupted?(input: AdapterOpenInput, firstMessage: string): Promise<SessionHandle>;
  list(cwd: string): Promise<AdapterSessionInfo[]>;
}
