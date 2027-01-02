import type { HarnessDescriptorDto } from '../session/native/dto.js';
import type {
  BaseSessionStateDto as IndexedSessionStateDto,
  MessageDto as IndexedMessageDto,
  SessionInfoDto as IndexedSessionInfoDto,
  SessionPromptInput as IndexedSessionPromptInput,
} from '../session/views.js';

/** Indexed views are distinct from the native SessionHandle wire shapes.
 * These aliases let independent providers name every required DTO without
 * importing host implementation paths or changing the native MessageDto export. */
export type {
  IndexedSessionStateDto,
  IndexedSessionInfoDto,
  IndexedMessageDto,
  IndexedSessionPromptInput,
};

/** For drivers whose existing index already assigns durable web IDs. The host
 * must be able to establish a positive claim without creating a session. The
 * index owns its own admission, history and lifecycle, including after restart. */
export interface IndexedAdapter {
  readonly webIdentity: 'provider';
  readonly harness: HarnessDescriptorDto;
  locate(id: string, cwd?: string): Promise<{ cwd: string } | undefined>;
  start(): Promise<{ sessionId: string }>;
  list(extraCwds?: string[]): Promise<IndexedSessionInfoDto[]>;
  create(previousId?: string, cwd?: string): Promise<IndexedSessionStateDto>;
  open(id: string, cwd?: string): Promise<IndexedSessionStateDto>;
  state(id: string): Promise<IndexedSessionStateDto>;
  messages(id: string, scope?: 'branch'): Promise<IndexedMessageDto[]>;
  prompt(
    id: string,
    input: IndexedSessionPromptInput,
  ): Promise<{ sessionId: string; admission?: 'confirmed' | 'unknown' }>;
  abort(
    id: string,
    waitFor?: 'idle',
    expectedExecutionId?: string,
  ): Promise<{ sessionId: string; idle?: true; pendingMessageCount?: number | null }>;
  disposeAll?(reason: 'reset' | 'idle'): Promise<void>;
}
