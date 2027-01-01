/** Public, Pi-free driver entry point. Web routes, UI DTO namespaces and process
 * supervision are host implementation details, not part of the driver SDK. */
import type { SessionAdapter } from '../session/native/adapter.js';
import type { IndexedAdapter } from './indexed.js';

export type {
  IndexedAdapter,
  IndexedSessionStateDto,
  IndexedSessionInfoDto,
  IndexedMessageDto,
  IndexedSessionPromptInput,
} from './indexed.js';
export type {
  SessionAdapter,
  SessionHandle,
  ModelOperations,
  AdapterCreateInput,
  AdapterOpenInput,
  AdapterPromptInput,
  AdapterSessionInfo,
  InterruptedRecoveryEvidence,
} from '../session/native/adapter.js';
export type {
  SessionSnapshotDto,
  SessionServiceEvent,
  HarnessCapabilitiesDto,
  HarnessDescriptorDto,
  NativeSessionRefDto,
  ActiveExecutionDto,
  PromptReceiptDto,
  InterruptReceiptDto,
  ModelsResultDto,
  ModelDto,
  ApprovalModeDto,
  InteractionRequestDto,
  InteractionResponseDto,
  InteractionChoiceDto,
  InteractionPresentationDto,
  InteractionQuestionDto,
  MessageDto,
  TranscriptMessageDto,
  MessagePartDto,
  TextPartDto,
  ThinkingPartDto,
  ImagePartDto,
  ToolCallPartDto,
  JsonValue,
} from '../session/native/dto.js';
export { NativePromptRejectedError } from '../session/native/adapter.js';
export { DEFAULT_APPROVAL_TIMEOUT_MS } from '../session/native/dto.js';
export { validQuestionResponse } from '../session/native/questions.js';

/** A registration is an opaque, single-use startup receipt, not a live host service. */
export interface HarnessHost {
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly globalCwd: () => string;
  readonly appDir: string;
  readonly agentDir: string;
  /** Packaged pi-web UI guidance for the provider's additive instruction channel.
   * Preserve native instructions; never prepend this to user text or replay it as a turn. */
  readonly guidance: string;
  sessions(driver: SessionAdapter | IndexedAdapter): symbol;
}
export type HarnessPlugin = (host: HarnessHost) => symbol | Promise<symbol>;
