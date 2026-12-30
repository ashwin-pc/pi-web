import type { HarnessDescriptorDto } from '../session/native/dto.js';
import type {
  BaseSessionStateDto,
  MessageDto,
  SessionInfoDto,
  SessionPromptInput,
} from '../session/views.js';

/** For drivers whose existing index already assigns durable web IDs. The host
 * must be able to establish a positive claim without creating a session. The
 * index owns its own admission, history and lifecycle, including after restart. */
export interface IndexedAdapter {
  readonly webIdentity: 'provider';
  readonly harness: HarnessDescriptorDto;
  locate(id: string, cwd?: string): Promise<{ cwd: string } | undefined>;
  start(): Promise<{ sessionId: string }>;
  list(extraCwds?: string[]): Promise<SessionInfoDto[]>;
  create(previousId?: string, cwd?: string): Promise<BaseSessionStateDto>;
  open(id: string, cwd?: string): Promise<BaseSessionStateDto>;
  state(id: string): Promise<BaseSessionStateDto>;
  messages(id: string, scope?: 'branch'): Promise<MessageDto[]>;
  prompt(
    id: string,
    input: SessionPromptInput,
  ): Promise<{ sessionId: string; admission?: 'confirmed' | 'unknown' }>;
  abort(
    id: string,
    waitFor?: 'idle',
    expectedExecutionId?: string,
  ): Promise<{ sessionId: string; idle?: true; pendingMessageCount?: number | null }>;
  disposeAll?(reason: 'reset' | 'idle'): Promise<void>;
}
