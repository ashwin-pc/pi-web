import type { AdapterPromptInput } from '@ashwin-pc/pi-web/harnesses';
import {
  type HarnessCapabilitiesDto,
  type JsonValue,
  type NativeSessionRefDto,
  type SessionServiceEvent,
  type SessionSnapshotDto,
  type TranscriptMessageDto,
} from '@ashwin-pc/pi-web/harnesses';
import { type CodexProtocolProfile } from './profiles.js';
import { CodexRpcError, CodexTransport } from './transport.js';

import type { Item, PendingControl, Turn } from './lifecycle-context.js';

import type { CodexAdapterOptions } from './lifecycle.js';

const emptyStats = (): SessionSnapshotDto['stats'] => ({
  userMessages: 0,
  assistantMessages: 0,
  toolResults: 0,
  totalMessages: 0,
});

export const capabilities: HarnessCapabilitiesDto = {
  harness: 'codex',
  queue: false,
  steering: false,
  followUp: false,
  thinkingLevel: false,
  tree: false,
  compaction: false,
  retry: false,
  bash: false,
  extensions: false,
  interactions: true,
  executionPhases: true,
  cwdChange: false,
  historyRemoval: 'binding',
  models: true,
  context: false,
  attachments: false,
  historyFork: false,
};

/** The one mutable session state, shared by every focused component. */
export class CodexSessionState {
  readonly harnessId: string;
  readonly sessionId: string;
  profile?: CodexProtocolProfile;
  modelMutation: 'idle' | 'pending' | 'uncertain' = 'idle';
  // 0.166 exposes selection on turn/start, not a metadata settings mutation.
  nextTurnModel?: string;
  nextTurnEffort?: string;
  nextTurnApproval?: string;
  stoppedTurn?: string;
  snapshot: SessionSnapshotDto;
  rpc?: CodexTransport;
  readonly observations: JsonValue[] = [];
  activeTurnId?: string;
  activeFlags: string[] = [];
  submitting?: AdapterPromptInput;
  bootstrapNotifications: Array<{ method: string; params: unknown }> = [];
  bootstrapFailure?: CodexRpcError;

  readonly settingsObservers = new Set<() => void>();
  readonly listeners = new Set<(event: SessionServiceEvent) => void>();
  readonly transcript = new Map<string, TranscriptMessageDto>();
  readonly lastAssistantByTurn = new Map<string, string>();
  readonly items = new Map<string, Item>();
  readonly outputItems = new Set<string>();
  readonly turns = new Map<string, Turn>();
  readonly controls = new Map<string, PendingControl>();
  readonly nativeControlIds = new Map<string, string>();
  readonly cancelledItems = new Set<string>();
  historyOmitted = false;
  paginatedHistory = false;
  rewinding = false;
  nativeRevertPending = false;
  threadStatus = 'idle';
  disposing = false;
  bootstrapPending = true;
  bootstrapBytes = 0;
  readonly bootstrapMaxCount = 256;
  readonly bootstrapMaxBytes = 1024 * 1024;

  constructor(
    readonly cwd: string,
    sessionId: string,
    nativeSession: NativeSessionRefDto,
    readonly options: CodexAdapterOptions,
  ) {
    this.sessionId = sessionId;
    this.harnessId = options.registrationId ?? 'codex';
    this.snapshot = {
      cwd,
      sessionId,
      sessionTitle: 'Codex session',
      harnessId: this.harnessId,
      nativeSession,
      phase: 'starting',
      activity: 'idle',
      pendingInteractions: [],
      capabilities: { ...capabilities, harness: this.harnessId },
      isStreaming: false,
      outputStreaming: false,
      isRetrying: false,
      isCompacting: false,
      stats: emptyStats(),
    };
  }
}
