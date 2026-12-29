import type { HarnessEventDto } from "./piEventMap.js";

import type { BaseSessionStateDto, ConversationTreeDto, DeleteSessionResultDto, InteractionRequestDto, InteractionResponseDto, JsonValue, MessageDto, ModelDto, ModelsResultDto, NavigationResult, SessionContextDto, SessionInfoDto, SessionPromptInput, SessionStatsDto, SlashCommandDto } from "./views.js";
export * from "./views.js";

export type SessionServiceEvent =
  | { type: "agent"; sessionId: string; sessionFile: string; event: HarnessEventDto; clientMessageId?: string; sourceClientId?: string }
  | { type: "interaction"; request: InteractionRequestDto }
  | { type: "settlement_dependencies"; sessionId: string; childIds: string[] }
  | { type: "entry"; sessionId: string; sessionFile: string; entryId: string; parentId?: string; entryKind: string }
  | { type: "state"; state: BaseSessionStateDto; includeThinkingLevels?: boolean }
  | { type: "committed"; sessionId: string; sessionFile: string; message: MessageDto }
  | { type: "stats"; sessionId: string; sessionFile: string; stats: SessionStatsDto }
  | { type: "models"; sessionId: string; models: ModelDto[] }
  | { type: "error"; sessionId?: string; sessionFile?: string; error: string; clientMessageId?: string }
  | { type: "shutdown"; sessionId: string; sessionFile: string; sessionKey: string }
  | { type: "runtime"; sessionId: string; sessionFile: string; activitySessionFile?: string; action: "ensure" | "clear" | "changed" | "completed"; aborted?: boolean }
  | { type: "wire"; value: JsonValue };

export interface SessionService {
  state(sessionId: string): Promise<BaseSessionStateDto>;
  context(sessionId: string): Promise<SessionContextDto>;
  stats(sessionId: string): Promise<{ sessionId: string; stats: SessionStatsDto }>;
  tree(sessionId: string): Promise<ConversationTreeDto>;
  /** Default: model context. Branch: uncompacted active lineage, images omitted. */
  messages(sessionId: string, scope?: "branch"): Promise<MessageDto[]>;
  /** What extensions said outside the conversation while this session has been loaded. */
  notices(sessionId: string): Promise<import("./notices.js").SessionNoticeDto[]>;
  dismissNotice(sessionId: string, noticeId: string): Promise<{ sessionId: string; dismissed: boolean }>;
  /** Read bounded saved text without opening or mutating a session runtime. */
  readSession(reference: import("../shared/sessionReference.js").SessionReference, tail: number): Promise<import("./sessionRead.js").SessionReadResult>;
  commands(sessionId: string): Promise<SlashCommandDto[]>;
  models(sessionId: string): Promise<ModelsResultDto>;
  setModel(sessionId: string, provider: string, id: string, thinkingLevel?: string): Promise<BaseSessionStateDto>;
  executeShell(sessionId: string, command: string, excludeFromContext: boolean): Promise<Record<string, JsonValue | undefined>>;
  executeCommand(sessionId: string, command: string): Promise<{ message: string; state: BaseSessionStateDto }>;
  prompt(sessionId: string, input: SessionPromptInput): Promise<{ sessionId: string; admission?: "confirmed" | "unknown" }>;
  sendAgentMessage(sessionId: string, senderSessionId: string, input: import("./agentMessages.js").AgentMessageInput): Promise<{ sessionId: string; messageId: string; state: "queued" }>;
  retry(sessionId: string): Promise<{ sessionId: string }>;
  abort(sessionId: string, waitFor?: "idle"): Promise<{ sessionId: string; idle?: true; pendingMessageCount?: number | null }>;
  abortCompaction(sessionId: string): Promise<{ sessionId: string }>;
  abortBranchSummary(sessionId: string): Promise<{ sessionId: string }>;
  rename(sessionId: string, name: string): Promise<BaseSessionStateDto>;
  navigate(sessionId: string, targetId: string, options: Record<string, unknown>): Promise<NavigationResult>;
  interactions(sessionId: string): InteractionRequestDto[];
  respondInteraction(response: InteractionResponseDto): boolean;
  cancelInteractions(): void;
  invokeContribution(sessionId: string, input: Record<string, unknown>): Promise<Record<string, unknown>>;
  invokeHeaderAction(sessionId: string, key: unknown): Promise<Record<string, unknown>>;
  invokeArtifactAction(sessionId: string, input: Record<string, unknown>): Promise<Record<string, unknown>>;
  invokeGitTab(sessionId: string, input: Record<string, unknown>): Promise<Record<string, unknown>>;
  invokePanel(sessionId: string, input: Record<string, unknown>): Promise<Record<string, unknown>>;
  list(extraCwds?: string[]): Promise<SessionInfoDto[]>;
  create(previousSessionId: string | undefined, cwd?: string): Promise<BaseSessionStateDto>;
  open(sessionId: string, cwd?: string): Promise<BaseSessionStateDto>;
  delete(sessionId: string, cwd?: string): Promise<DeleteSessionResultDto>;
  switchCwd(sessionId: string, cwd: string): Promise<BaseSessionStateDto>;
  subscribe(listener: (event: SessionServiceEvent) => void): () => void;
}
