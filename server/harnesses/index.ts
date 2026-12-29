/** Public harness authoring surface. Its entire declaration graph must work without the Pi SDK. */
import type { SessionAdapter } from '../session/native/adapter.js';
import type { HarnessDescriptorDto } from '../session/native/dto.js';
import type { BaseSessionStateDto, DeleteSessionResultDto, HarnessCapabilitiesDto, InteractionRequestDto, InteractionResponseDto, MessageDto, ModelsResultDto, SessionInfoDto, SessionPromptInput, SlashCommandDto } from '../session/views.js';
import type { SessionNoticeDto } from '../session/notices.js';

export { validateHandle, type ExpectedIdentity } from './identity.js';
export type * from '../session/native/adapter.js';
export * from '../session/native/dto.js';
export { validQuestionResponse } from '../session/native/questions.js';
export type * as Views from '../session/views.js';
export { findNativeExecutable } from '../session/native/adapters/nativeExecutable.js';
export { nativeChildEnvironment } from '../session/native/adapters/nativeEnvironment.js';
export { NativeProcessLifecycle, decodeGuardianEvent, type NativeExit } from '../session/native/adapters/nativeProcessLifecycle.js';
export { processGuardian } from '../session/native/adapters/nativeProcessGuardian.js';

export interface Descriptor extends HarnessDescriptorDto {
  capabilities: HarnessCapabilitiesDto;
  /** The host retains an editable draft until its first prompt. */
  deferred: boolean;
}

/** GET /api/harnesses returns { ok: true, ...catalog }. */
export interface HarnessCatalogDto {
  defaultHarnessId: string;
  harnesses: Descriptor[];
}

/** One session interface for both SDK-owned stores and host-bound protocol sessions. */
export interface Harness {
  readonly descriptor: Descriptor;
  start(): Promise<{ sessionId: string }>;
  create(previousId?: string, cwd?: string, deferred?: boolean): Promise<BaseSessionStateDto>;
  open(id: string, cwd?: string): Promise<BaseSessionStateDto>;
  identity(id: string): Promise<{ sessionId: string; cwd: string; sessionFile: string }>;
  state(id: string): Promise<BaseSessionStateDto>;
  messages(id: string, scope?: 'branch'): Promise<MessageDto[]>;
  notices(id: string): Promise<SessionNoticeDto[]>;
  commands(id: string): Promise<SlashCommandDto[]>;
  models(id: string, options?: { refresh?: boolean; force?: boolean }): Promise<ModelsResultDto>;
  setModel(id: string, provider: string, model: string, effort?: string, revision?: number): Promise<BaseSessionStateDto>;
  setApprovalMode?(id: string, revision: string, mode: string): Promise<BaseSessionStateDto>;
  prompt(id: string, input: SessionPromptInput): Promise<{ sessionId: string; admission?: 'confirmed' | 'unknown' }>;
  abort(id: string, waitFor?: 'idle', expectedExecutionId?: string): Promise<{ sessionId: string; idle?: true; pendingMessageCount?: number | null }>;
  /** Read unresolved requests from the live owner only; never start a session. */
  interactions?(id: string): InteractionRequestDto[] | Promise<InteractionRequestDto[]>;
  respondInteraction(response: InteractionResponseDto): boolean;
  rename(id: string, name: string): Promise<BaseSessionStateDto>;
  delete(id: string, cwd?: string): Promise<DeleteSessionResultDto>;
  list(extraCwds?: string[]): Promise<SessionInfoDto[]>;
}

/** Managed drivers supply protocol operations; the host supplies identity, queues and durable routing. */
export interface HarnessHost {
  readonly env: Readonly<NodeJS.ProcessEnv>;
  sessions(adapter: SessionAdapter): Harness;
}
export type HarnessPlugin = (host: HarnessHost) => Harness | Promise<Harness>;

export function commandArgs(value: string | undefined, name: string): string[] | undefined {
  if (!value) return undefined;
  const args: unknown = JSON.parse(value);
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) throw new Error(`${name} must be a JSON string array`);
  return args;
}
