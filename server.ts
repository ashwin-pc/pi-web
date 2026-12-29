import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, writeFile, unlink, rm } from "node:fs/promises";
import { avatarDirectory, commitAvatarGeneration, exportAvatarPackage, exportAvatarZip, identityManifest, publicIdentityAssets, readAvatar, readAvatarBody, readAvatarPackageBody, storeAvatar, storeAvatarPackage } from "./server/appIdentity.js";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import type { ViteDevServer } from "vite";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { resolveAgentDir } from './src/webHome.js';
import { harnessSpecifiers } from './server/harnesses/config.js';
import { handleArtifactDerivedRoute, mintArtifactDerivedSelection } from "./server/extensions/artifactDerivedRoute.js";
import { ArtifactDerivations } from "./server/extensions/artifactDerived.js";
import { ArtifactBridges } from "./server/extensions/artifactBridge.js";
import { invokeArtifactBridge } from "./server/extensions/artifactBridgeInvoke.js";
import { CaptureUploadLimiter } from "./server/extensions/captureStore.js";
import { handleWorkspaceExtensionTrustRoute } from "./server/extensions/workspaceTrustRoute.js";
import { HttpError } from "./server/shared/httpError.js";
import { PreviewRequestError } from "./server/session/errors.js";
import { sendNegotiatedJson } from "./server/shared/jsonResponse.js";
import { PromptNotSubmittedError } from './server/session/promptNotSubmitted.js';
import { parseEditTarget } from './server/session/historyEdit.js';
import { referenceTranscriptImages } from "./server/session/transcriptImages.js";
import { resolveWebHomePath } from "./server/shared/webHome.js";
import { createSessionUiStateStore, SessionUiStateConflictError, SessionUiStatePreconditionError, SessionUiStateUnavailableError } from "./server/sessionUiState.js";
import { createSettingsStore, ExtensionRevisionConflictError, ExtensionSettingsBoundsError } from "./server/settings.js";
import { defaultSettingsValues, validateSettingsValues } from "./server/extensionSettings.js";
import { findArtifactFile, isValidArtifactPath } from "./server/shared/artifacts.js";
import { normalizeSubmittedAttachments, resolveAttachmentFile, storeAttachment } from "./server/shared/attachments.js";
import { assertDirectory, createDirectory, listDirectories } from "./server/shared/fsList.js";
import { gitCommitDetails, gitCwdFromRepoParam, gitDiff, gitLog, gitStatus, gitSync, isGitRepo, listGitRepos, readGitImage } from "./server/shared/git.js";
import { listWorkspaceDirectory, readWorkspaceFile, readWorkspaceImage, WorkspaceFileError, writeWorkspaceFile } from "./server/shared/workspaceFiles.js";
import type { PiWebSession } from "./server/types.js";
import type { BaseSessionStateDto, InteractionResponseDto, SessionInfoDto } from "./server/session/dto.js";
import { SessionActivity } from "./server/session/activity.js";
import { createHostSessionEventHandler, decorateHostMessages, decorateHostSessionState, resolveWebSocketHelloSession, type DecoratedSessionState, type WireSessionState } from "./server/session/hostEvents.js";
import { SessionSettlementTracker } from "./server/session/settlement.js";
import { RealtimeHub, SessionUnreadTracker } from "./server/realtime.js";
import { ConnectedClients } from "./server/connectedClients.js";
import { createPushNotificationService } from "./server/pushNotifications.js";
import { HarnessSessionService, SessionServiceError } from "./server/session/harnessService.js";
import { loadHarnesses } from './server/harnesses/load.js';
import { maxReferenceTail, parseReferenceTail } from "./server/shared/sessionReference.js";
import { createSystemInfoProvider } from "./server/systemInfo.js";
import { logRequest, logWebSocket, startEventLoopTelemetry } from "./server/telemetry.js";
import {
  AuthKernel,
  AuthStore,
  AuthStoreBusyError,
} from "./server/auth/kernel.js";
import { ExtensionHttpRegistry, extensionHttpOrigin, hasExtensionCredential } from "./server/auth/extensionHttp.js";
import { parseAgentMessageRequest } from "./server/session/agentMessages.js";
import { resolveAuthConfig } from "./server/auth/config.js";
import { secureSessionCookies } from "./server/auth/cookieSecurity.js";
import { WebSocketRevocation } from "./server/auth/webSocketRevocation.js";
import { initializeAuth } from "./server/auth/bootstrap.js";
import { handlePasskeyRoute } from "./server/auth/passkey.js";
import { handlePasswordLogin, passwordLoginPage } from "./server/auth/password.js";
import { handlePublicDeviceGrant, handleSecurityRoute } from "./server/auth/security.js";
import { AuthenticatedViteUpgrades, serveAuthenticatedViteRequest } from "./server/auth/devAccess.js";
import { initializeSupervisorPeerContext } from "./server/auth/supervisorPeer.js";
import { createHostPolicy, hostNotAllowedMessage, viteAllowedHosts } from "./server/auth/hostPolicy.js";
import { isLoopbackAddress } from "./server/auth/ip.js";
import { hashSecret, type WsTicket } from "./server/auth/kernel.js";

const artifactDerivations = new ArtifactDerivations();
const connectedClients = new ConnectedClients();

initializeSupervisorPeerContext(process.env);

const appDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const agentDir = resolveAgentDir();
const distDir = join(appDir, "dist");
const staticDir = distDir;
const publicDir = join(appDir, "public");

const isDev = process.env.PI_WEB_DEV === "1" ||
  (process.env.PI_WEB_DEV === undefined && process.env.NODE_ENV === "development");
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 8787);
const authStore = new AuthStore(resolveWebHomePath("web/auth.json", join(agentDir, "web", "auth.json"), process.env.PI_WEB_AUTH_STORE));
const authConfig = resolveAuthConfig(process.env, (await authStore.read()).config);
const authMode = authConfig.mode;
const authUrl = new URL(process.env.PI_WEB_AUTH_ORIGIN || process.env.PI_WEB_AUTH_INTERNAL_ORIGIN || `http://localhost:${port}`);
const authOrigin = authUrl.origin;
const reportOriginRejection = createOriginRejectionReporter(process.env.PI_WEB_AUTH_ORIGIN);
const hostPolicy = createHostPolicy(process.env);
// Runtimes can initialize before the HTTP server is constructed or listening.
let extensionHttpServer: ReturnType<typeof createServer> | undefined;
const extensionHttp = new ExtensionHttpRegistry({ origin: () => extensionHttpOrigin(extensionHttpServer?.address() ?? null), readBody });
const authKernel = new AuthKernel(authMode, authStore, (req) => secureSessionCookies(process.env.PI_WEB_AUTH_ORIGIN, host, process.env.PI_WEB_AUTH_PROXY_PEERS, req?.headers.host), authConfig.trustedHeader, authConfig.policy, authConfig.methods, (req) => extensionHttp.authenticate(req), authConfig.explicitOpenPolicy, hostPolicy);
const passkeyConfig = { rpID: process.env.PI_WEB_AUTH_RP_ID || authUrl.hostname, rpName: "pi-web", origin: authUrl.origin };
await authKernel.startupDiagnostics();
const setupLink = await initializeAuth(authKernel, authOrigin, !!(process.env.PI_WEB_AUTH_MODE || process.env.PI_WEB_AUTH_POLICY || process.env.PI_WEB_AUTH_METHODS));
if (setupLink) console.log(`First-install setup (single use, expires in 10 minutes): ${setupLink}`);
let piCwd = resolve(process.env.PI_WEB_CWD || process.cwd());
const knownCwds = new Set<string>([piCwd]);

const mockMode = process.env.PI_WEB_MOCK === '1' && harnessSpecifiers().includes('pi');
const systemInfoSnapshot = createSystemInfoProvider({
  appDir,
  agentDir,
  environment: mockMode ? "mock" : isDev ? "development" : "production",
  host,
  port,
});
let mockStateOverrides: Record<string, unknown> = {};
const captureUploadLimiter = new CaptureUploadLimiter();

const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".xhtml": "application/xhtml+xml",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".apng": "image/apng",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".opus": "audio/ogg",
  ".pdf": "application/pdf",
};

function sendJson(res: ServerResponse, status: number, value: unknown) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function pipeReadStream(res: ServerResponse, file: string, range?: { start: number; end: number }) {
  const stream = createReadStream(file, range);
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}

function unauthorized(res: ServerResponse) {
  sendJson(res, 401, { ok: false, error: "Unauthorized" });
}

async function readBytes(req: IncomingMessage, maxBytes = 30_000_000, onChunk?: (bytes: number) => void): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    onChunk?.(buffer.length);
    if (bytes > maxBytes) throw new HttpError("Request body is too large", 413);
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

const jsonBodies = new WeakMap<IncomingMessage, Promise<unknown>>();
function readBody(req: IncomingMessage): Promise<unknown> {
  let body = jsonBodies.get(req);
  if (!body) {
    body = readBytes(req, hasExtensionCredential(req) ? 1_000_000 : 40_000_000).then(bytes => {
      const text = bytes.toString("utf-8");
      return text ? JSON.parse(text) : {};
    });
    jsonBodies.set(req, body);
  }
  return body;
}

async function serveArtifact(req: IncomingMessage, res: ServerResponse, sessionScoped = false) {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const routePrefix = sessionScoped ? "/api/session-artifacts/" : "/api/artifacts/";
  const routePath = url.pathname.slice(routePrefix.length);
  const separator = routePath.indexOf("/");
  const pathSessionId = sessionScoped && separator > 0 ? decodeURIComponent(routePath.slice(0, separator)) : "";
  const artifactPath = decodeURIComponent(sessionScoped ? routePath.slice(separator + 1) : routePath);
  if ((sessionScoped && !pathSessionId) || !isValidArtifactPath(artifactPath)) return sendJson(res, 400, { ok: false, error: "Invalid artifact path" });

  let preferredCwd = "";
  const requestedSessionId = pathSessionId || url.searchParams.get("sessionId");
  if (requestedSessionId) {
    try { preferredCwd = await sessionService.cwdForSessionId(requestedSessionId); } catch {
      if (sessionScoped) return sendJson(res, 404, { ok: false, error: "Session not found" });
    }
  }
  const artifactRoots = sessionScoped
    ? new Set([preferredCwd])
    : new Set([...(preferredCwd ? [preferredCwd] : []), piCwd]);
  const resolvedFile = findArtifactFile(artifactRoots, artifactPath);
  if (!resolvedFile) return sendJson(res, 404, { ok: false, error: "Artifact not found" });

  const selection = req.headers["x-pi-artifact-selection"];
  const checkSource = typeof selection === "string" && sessionScoped
    ? artifactDerivations.bind(selection, pathSessionId, url.pathname, resolvedFile) : undefined;
  const size = statSync(resolvedFile).size;
  const headers: Record<string, string | number> = {
    "content-type": contentTypes[extname(resolvedFile).toLowerCase()] || "application/octet-stream",
    "content-length": size,
    "accept-ranges": "bytes",
    "cache-control": "no-store",
  };
  const rangeHeader = req.headers.range?.trim();
  if (!rangeHeader) {
    res.writeHead(200, headers);
    if (checkSource) {
      const stream = createReadStream(resolvedFile);
      stream.on("error", error => res.destroy(error));
      res.once("close", () => stream.destroy());
      stream.on("end", () => { try { checkSource(); res.end(); } catch (error) { res.destroy(error as Error); } });
      stream.pipe(res, { end: false });
    } else pipeReadStream(res, resolvedFile);
    return;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
  let start = match?.[1] ? Number(match[1]) : 0;
  let end = match?.[2] ? Number(match[2]) : size - 1;
  if (match && !match[1] && match[2]) {
    const suffixLength = Number(match[2]);
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  }
  if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) {
    res.writeHead(416, { ...headers, "content-length": 0, "content-range": `bytes */${size}` });
    res.end();
    return;
  }
  end = Math.min(end, size - 1);
  res.writeHead(206, {
    ...headers,
    "content-length": end - start + 1,
    "content-range": `bytes ${start}-${end}/${size}`,
  });
  pipeReadStream(res, resolvedFile, { start, end });
}

function serveStatic(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = decodeURIComponent(url.pathname);
  const reqPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const file = resolve(staticDir, reqPath);
  const relPath = relative(staticDir, file);

  if (relPath.startsWith("..") || isAbsolute(relPath) || !existsSync(file)) {
    sendJson(res, 404, { ok: false, error: "Not found" });
    return;
  }

  res.writeHead(200, { "content-type": contentTypes[extname(file)] || "application/octet-stream" });
  pipeReadStream(res, file);
}

async function ensurePiWebStorage(cwd = piCwd) {
  const webDir = join(cwd, ".pi", "web");
  await mkdir(webDir, { recursive: true });
  const ignoreFile = join(webDir, ".gitignore");
  if (!existsSync(ignoreFile)) await writeFile(ignoreFile, "*\n");
}

async function setPiCwd(path: string) {
  piCwd = await assertDirectory(path, piCwd);
  knownCwds.add(piCwd);
  await ensurePiWebStorage(piCwd);
}

async function requestCwdFromSessionId(sessionId: string | null) {
  if (!sessionId) return piCwd;
  return sessionService.cwdForSessionId(sessionId);
}

function resolveSessionId(value: unknown) {
  return typeof value === "string" && value.length > 0 ? value : sessionService.landingId;
}

type OptionalSessionUiState =
  | { sessionUiState: Awaited<ReturnType<typeof sessionUiStateStore.read>>; sessionUiStateAvailability?: never; sessionUiStateWarning?: never }
  | { sessionUiState?: never; sessionUiStateAvailability: "unavailable"; sessionUiStateWarning: string };

async function readOptionalSessionUiState(): Promise<OptionalSessionUiState> {
  try { return { sessionUiState: await sessionUiStateStore.read() }; }
  catch (error) {
    console.warn("Session UI state unavailable during chat read:", error);
    return { sessionUiStateAvailability: "unavailable", sessionUiStateWarning: "Session preferences are unavailable. Chat remains available; preferences are read-only until storage is repaired." };
  }
}

function applySessionUnreadState<T extends { id: string }>(sessions: T[], sessionUiState: { sessionUnreadStates?: Array<{ sessionId: string; unreadAt: string }> }) {
  const unreadById = new Map((sessionUiState.sessionUnreadStates || []).map((item) => [item.sessionId, item]));
  return sessions.map((item) => {
    const unread = unreadById.get(item.id);
    return unread ? { ...item, unread: true, unreadAt: unread.unreadAt } : { ...item, unread: false };
  });
}

function decorateState(baseState: BaseSessionStateDto, targetSession: PiWebSession, includeThinkingLevels = false): WireSessionState {
  const state = decorateHostSessionState(baseState, targetSession, sessionActivity, (value) => sessionService.features(value.sessionId).webUiEntries(value), includeThinkingLevels);
  return (mockMode ? { ...state, ...mockStateOverrides } : state) as WireSessionState;
}

function currentState(targetSession = sessionService.store?.sessionForId(sessionService.landingId)) {
  if (!targetSession) throw new SessionServiceError('No current SDK session', 404);
  return decorateState(sessionService.features(targetSession.sessionId).projectState(targetSession), targetSession);
}

async function decorateServiceState(baseState: BaseSessionStateDto, includeThinkingLevels = true): Promise<DecoratedSessionState> {
  if (sessionService.isManaged(baseState.sessionId)) return { ...baseState, runtime: { loaded: true, isRunning: baseState.isStreaming, isStreaming: baseState.isStreaming, isRetrying: false, isCompacting: false, pendingMessageCount: baseState.queue?.followUp.length ?? 0, startedAt: undefined, lastActivityAt: undefined, model: baseState.model }, webContributions: [] };
  return decorateState(baseState, await sessionService.features(baseState.sessionId).require(baseState.sessionId), includeThinkingLevels) as DecoratedSessionState;
}

const decorateMessages = (messages: Parameters<typeof decorateHostMessages>[0], sessionFile: string) =>
  decorateHostMessages(messages, sessionFile, sessionActivity);

function decorateSessionInfos(infos: SessionInfoDto[]) {
  return infos.map(({ path, ...info }) => ({ ...info, runtime: sessionService.runtime(info.id) ?? sessionActivity.runtimeForPath(path) }));
}

function envMs(name: string, fallback: number) {
  const raw = Number(process.env[name] || fallback);
  return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
}

const settingsStore = createSettingsStore(resolveWebHomePath('pi-web-settings.json', join(agentDir, 'pi-web-settings.json'), process.env.PI_WEB_SETTINGS_FILE));
const sessionUiStateStore = createSessionUiStateStore(resolveWebHomePath("pi-web-session-ui-state.json", join(agentDir, "pi-web-session-ui-state.json"), process.env.PI_WEB_SESSION_UI_STATE_FILE));
const pushNotifications = createPushNotificationService(
  resolveWebHomePath("pi-web-push.json", join(agentDir, "pi-web-push.json"), process.env.PI_WEB_PUSH_FILE),
  process.env.PI_WEB_VAPID_SUBJECT || "https://github.com/ashwin-pc/pi-web",
);
let sessionService: HarnessSessionService;
const sessionActivity = new SessionActivity(
  (path) => sessionService?.store?.sessionForPath(path),
  (path) => sessionService?.store?.hasActiveWorkForPath(path) ?? false,
  (path) => sessionService?.store?.hasActiveRetryForPath(path) ?? false,
);

const settlementTracker = new SessionSettlementTracker(
  async (sessionId) => {
    if (sessionService?.isManaged(sessionId)) return sessionService.settlementRuntime(sessionId);
    const target = await sessionService?.store?.find(sessionId);
    if (!target) return undefined;
    const runtime = sessionActivity.runtimeForPath(target.sessionFile);
    return {
      sessionId: target.sessionId,
      isRunning: runtime.isRunning,
      pendingMessageCount: runtime.pendingMessageCount,
    };
  },
  (event) => broadcast(event),
);

const websocketHeartbeatMs = envMs("PI_WEB_WS_HEARTBEAT_MS", 30_000);
const websocketMaxMissedHeartbeats = Math.max(1, Math.floor(envMs("PI_WEB_WS_MAX_MISSED_HEARTBEATS", 3)));
let realtimeHub: RealtimeHub;
const unreadTracker = new SessionUnreadTracker(sessionUiStateStore, sessionActivity, (value) => realtimeHub.broadcast(value));
realtimeHub = new RealtimeHub(
  websocketHeartbeatMs,
  websocketMaxMissedHeartbeats,
  (value) => unreadTracker.handle(value),
  1000,
  // A viewer reload is not a decision. Outstanding forms remain with the
  // originating session until explicit response, expiry, abort or disposal.
);

const artifactBridges = new ArtifactBridges(
  artifactDerivations,
  (id, owner) => realtimeHub.target(id, owner),
  (id, selected, options) => sessionService.features(id).connectArtifactPreview(id, selected, options),
);

const mockPromptCorrelations = new Map<string, Array<{ clientMessageId: string; sourceClientId: string }>>();
function broadcast(value: unknown) {
  if (value && typeof value === "object") {
    const event = value as Record<string, unknown>;
    // Decoration may await disk while this draft changes or is admitted. Never
    // publish an obsolete prepared/model snapshot over its newer owner.
    if (event.type === 'state_changed' && event.isCreationDraft === true && !sessionService?.isCurrentDraftState(event)) return;
    if (["extensions_reloaded", "session_deleted"].includes(String(event.type)) && typeof event.sessionId === "string") artifactBridges.releaseSession(event.sessionId);
  }
  if (mockMode && value && typeof value === "object" && (value as any).type === "agent_event") {
    const envelope = value as Record<string, any>;
    const eventMessage = envelope.event?.message;
    const raw = eventMessage?.message && typeof eventMessage.message === "object" ? eventMessage.message : eventMessage;
    if (envelope.event?.type === "message_end" && String(raw?.role || raw?.raw?.role || "") === "user") {
      const key = String(envelope.sessionFile || envelope.sessionId || "");
      const pending = mockPromptCorrelations.get(key);
      const correlation = pending?.shift();
      if (pending && pending.length === 0) mockPromptCorrelations.delete(key);
      if (correlation) return realtimeHub.broadcast({ ...envelope, ...correlation });
    }
  }
  realtimeHub.broadcast(value);
}

function markSessionUnreadCompleted(sessionId: string, unreadAt = new Date().toISOString()) { unreadTracker.markCompleted(sessionId, unreadAt); }
function clearSessionUnread(sessionId: string) { unreadTracker.clear(sessionId); }

function cleanClientId(value: unknown) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, 120).replace(/[^a-zA-Z0-9_.:-]/g, "");
}

function clientIdFromRequest(req: IncomingMessage, fallback?: unknown) {
  // Extension operations must never acquire, move or otherwise use browser leases.
  if (hasExtensionCredential(req)) return "";
  const raw = req.headers["x-pi-web-client-id"];
  const headerValue = Array.isArray(raw) ? raw[0] : raw;
  return cleanClientId(headerValue) || cleanClientId(fallback);
}

function parseViewerSeq(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return undefined;
  const seq = Number(value);
  return Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined;
}

function noteViewerLeaseFromRequest(req: IncomingMessage, value: { sessionId: string }, fallbackClientId?: unknown) {
  if (sessionService.isManaged(value.sessionId)) return;
  const clientId = clientIdFromRequest(req, fallbackClientId);
  if (clientId) sessionService.store?.acquireViewer(value.sessionId, clientId, parseViewerSeq(req.headers["x-pi-web-viewer-seq"]));
}

function bindViewerSocket(clientId: string, ws: WebSocket) {
  const connection = sessionService.store?.connectViewer(clientId);
  if (connection) ws.on("close", () => sessionService.store?.disconnectViewer(connection));
}

const createdSessionUiWarnings = new Map<string, string>();
function takeCreatedSessionUiWarning(sessionId: string): string | undefined {
  const warning = createdSessionUiWarnings.get(sessionId);
  createdSessionUiWarnings.delete(sessionId);
  return warning;
}

// Loading the mock fixture also imports the demonstration Pi extensions.
// A production host must not need their dependencies or execute their code.
const mockHarness = mockMode ? (await import('./server/mock.js')).createMockHarness({
  piCwd,
  broadcast,
  isCurrentSession: (value: PiWebSession) => value === sessionService?.store?.sessionForId(sessionService.landingId),
  currentState,
}) : undefined;

async function transferCurrentTabUiState(oldSessionId: string, newSessionId: string, _newLabel: string, cwd: string) {
  if (!oldSessionId || !newSessionId || oldSessionId === newSessionId) return sessionUiStateStore.read();
  const next = await sessionUiStateStore.update((current) => {
  const oldLaneIndex = current.lanes.findIndex((item) => item.sessionId === oldSessionId);
  const oldNote = current.sessionNotes.find((item) => item.sessionId === oldSessionId);
  const oldMarker = current.sessionMarkers.find((item) => item.sessionId === oldSessionId);
  const hasUnreadState = current.sessionUnreadStates.some((item) => item.sessionId === oldSessionId || item.sessionId === newSessionId);
  if (oldLaneIndex === -1 && !oldNote && !oldMarker && !hasUnreadState) return undefined;

  const lanes = current.lanes.filter((item) => item.sessionId !== oldSessionId && item.sessionId !== newSessionId);
  if (oldLaneIndex !== -1) {
    const oldLane = current.lanes[oldLaneIndex]!;
    lanes.splice(Math.min(oldLaneIndex, lanes.length), 0, { ...oldLane, sessionId: newSessionId, cwd });
  }

  const sessionNotes = current.sessionNotes.filter((item) => item.sessionId !== oldSessionId && item.sessionId !== newSessionId);
  if (oldNote) {
    sessionNotes.unshift({ sessionId: newSessionId, note: oldNote.note, updatedAt: new Date().toISOString() });
  }
  const sessionMarkers = current.sessionMarkers.filter((item) => item.sessionId !== oldSessionId && item.sessionId !== newSessionId);
  if (oldMarker) {
    sessionMarkers.unshift({ sessionId: newSessionId, color: oldMarker.color, updatedAt: new Date().toISOString() });
  }
  const sessionUnreadStates = current.sessionUnreadStates.filter((item) => item.sessionId !== oldSessionId && item.sessionId !== newSessionId);

  return { ...current, lanes, sessionNotes, sessionMarkers, sessionUnreadStates };
  });
  broadcast({ type: "session_ui_state_changed", sessionUiState: next });
  return next;
}

async function applyDefaultSessionBucket(sessionId: string) {
  const color = (await settingsStore.read()).defaults.sessionBucketColor;
  if (!sessionId || !color) return undefined;
  const sessionUiState = await sessionUiStateStore.update((current) =>
    current.sessionMarkers.some((marker) => marker.sessionId === sessionId) ? undefined : {
      ...current,
      sessionMarkers: [{ sessionId, color, updatedAt: new Date().toISOString() }, ...current.sessionMarkers],
    });
  broadcast({ type: "session_ui_state_changed", sessionUiState });
  return sessionUiState;
}

const handleSessionServiceEvent = createHostSessionEventHandler({
  sessionForId: (id) => sessionService.store?.sessionForId(id),
  projectState: (value) => sessionService.features(value.sessionId).projectState(value),
  webUiEntries: (value) => sessionService.features(value.sessionId).webUiEntries(value),
  sessionActivity,
  broadcast,
  markSessionUnreadCompleted,
  notifySessionCompleted: (sessionId) => {
    const target = sessionService.store?.sessionForId(sessionId);
    if (!target) return;
    const state = sessionService.features(sessionId).projectState(target);
    void pushNotifications.notifyRunCompleted({
      sessionId,
      title: state.sessionName?.trim() || state.sessionTitle?.trim() || "Session",
      completedAt: new Date().toISOString(),
    });
  },
});

const mockSessionFactory = mockHarness ? {
  isMock: true,
  create: async ({ path, cwd }: { path?: string; cwd: string }) => ({ session: mockHarness.createMockSession(path, cwd) }),
  list: async (cwd: string) => mockHarness.mockSessions.filter((item) => resolve(item.cwd || piCwd) === resolve(cwd)),
  remove: async (id: string) => {
    const index = mockHarness.mockSessions.findIndex((item) => item.id === id);
    if (index >= 0) mockHarness.mockSessions.splice(index, 1);
    return "deleted" as const;
  },
} : undefined;

const loadedHarnesses = await loadHarnesses({
  appDir, agentDir, extensionHttp,
  invalidateArtifactPreview: (sessionId, key) => artifactBridges.releaseSession(sessionId, key),
  sessionFactory: mockSessionFactory,
  sessionConfig: {
    settingsStore,
    defaultsFor: async () => {
      const defaults = (await settingsStore.read()).defaults;
      return { model: defaults.model, thinkingLevel: defaults.thinkingLevel };
    },
    finalizeCreatedSession: async (sessionId) => {
      try { await applyDefaultSessionBucket(sessionId); }
      catch (error) {
        if (createdSessionUiWarnings.size >= 128) createdSessionUiWarnings.delete(createdSessionUiWarnings.keys().next().value!);
        createdSessionUiWarnings.set(sessionId, error instanceof Error ? error.message : String(error));
        console.warn(`Could not apply default session bucket for ${sessionId}:`, error);
      }
    },
  },
  globalCwd: () => piCwd,
  clientCount: () => realtimeHub.clientCount,
  bindingsFile: resolveWebHomePath('pi-web-native-bindings.json', join(agentDir, 'pi-web-native-bindings.json'), process.env.PI_WEB_NATIVE_BINDINGS_FILE),
});
sessionService = new HarnessSessionService(loadedHarnesses);
// Serialize avatar uploads, settings patches, and explicit reset cleanup.
// Otherwise an identity patch could race the revision check and unlink.
let avatarMutation: Promise<unknown> = Promise.resolve();
function withAvatarMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = avatarMutation.then(operation);
  avatarMutation = result.catch(() => undefined);
  return result;
}
sessionService.subscribe((event) => {
  if (event.type === "shutdown") {
    artifactBridges.releaseSession(event.sessionId);
    artifactDerivations.releaseSession(event.sessionId);
    mockPromptCorrelations.delete(event.sessionKey);
    mockPromptCorrelations.delete(event.sessionFile);
    mockPromptCorrelations.delete(event.sessionId);
  }
  handleSessionServiceEvent(event);
  if (event.type === "settlement_dependencies") {
    settlementTracker.report(event.sessionId, event.childIds);
    broadcast({ type: "settlement_dependencies_changed", sessionId: event.sessionId, childIds: event.childIds });
  }
  if (event.type === 'wire' && event.value && typeof event.value === 'object' && !Array.isArray(event.value) && event.value.type === 'state_changed' && typeof event.value.sessionId === 'string') settlementTracker.noteRuntimeChanged(event.value.sessionId);
  const settlementRelevant = event.type === "runtime" || event.type === "state"
    || (event.type === "agent" && [
      "agent_start", "agent_settled", "compaction_start", "compaction_end",
      "auto_retry_start", "auto_retry_end", "queue_update",
    ].includes(event.event?.type));
  if (settlementRelevant && "sessionId" in event && typeof event.sessionId === "string") {
    settlementTracker.noteRuntimeChanged(event.sessionId);
  }
});

await ensurePiWebStorage();
await sessionService.initialize();

let viteDevServer: ViteDevServer | undefined;

// Owns ALL access-log concerns for a request and hands the handler a pre-parsed
// URL. This keeps the URL parse inside a guard (a malformed Host header threw
// and crashed the process when it was hoisted above the try/catch) and removes
// the per-request write/end monkeypatching: response byte counts come from
// `socket.bytesWritten` deltas, which are correct under HTTP/1.1 keep-alive
// because responses on one socket are sequential.
//
// `finish` fires only on a completed response; a client timeout/disconnect (the
// #112 symptom: `curl --max-time 10` giving up on /api/sessions) emits `close`
// WITHOUT `finish`, so we log once on whichever comes first, marking aborts.
function withAccessLog(
  handler: (req: IncomingMessage, res: ServerResponse, url: URL) => void | Promise<void>,
) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const start = performance.now();
    const socket = req.socket;
    const startBytes = socket.bytesWritten; // counts everything, headers included
    const method = req.method || "GET";
    let pathname = "(malformed)";
    let logged = false;
    const log = (aborted: boolean) => {
      if (logged) return;
      logged = true;
      logRequest(
        method,
        pathname,
        res.statusCode,
        performance.now() - start,
        Math.max(0, socket.bytesWritten - startBytes),
        aborted,
        extensionHttp.caller(req),
      );
    };
    res.on("finish", () => log(false));
    res.on("close", () => log(!res.writableFinished));
    let url: URL;
    try {
      url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      pathname = url.pathname;
    } catch {
      res.statusCode = 400;
      res.end("Bad Request"); // hostile Host header -> 400, never a crash
      return;
    }
    return handler(req, res, url);
  };
}

import { browserMutationFailure, isAmbientBrowserAuth } from "./server/auth/admission.js";
import { createOriginRejectionReporter, trustedOrigin, originFailureHint } from "./server/auth/origin.js";

async function loginPresentation() {
  const settings = await settingsStore.read();
  const uploaded = settings.identity.avatar.type === "custom" ? await readAvatar(settingsStore.file, settings.identity.avatar.assetId) : undefined;
  return { name: settings.identity.name, assets: publicIdentityAssets(settings, uploaded) };
}

const server = createServer(withAccessLog(async (req, res, url) => {
  const method = req.method || "GET";
  try {
    if (method === "GET" && ["/manifest.webmanifest", "/identity/config.json", "/identity/avatar.png", "/identity/icon.png", "/identity/fab.png", "/identity/new-session.apng"].includes(url.pathname)) {
      res.setHeader("cache-control", "no-store");
      const settings = await settingsStore.read();
      if (url.pathname === "/manifest.webmanifest") {
        res.setHeader("content-type", "application/manifest+json");
        res.end(JSON.stringify(identityManifest(settings, settings.identity.avatar.type === "custom" ? await readAvatar(settingsStore.file, settings.identity.avatar.assetId, "icon") : undefined))); return;
      }
      const roles: Record<string, "still" | "icon" | "fab" | "newSession"> = { "/identity/icon.png": "icon", "/identity/fab.png": "fab", "/identity/new-session.apng": "newSession" };
      const role = roles[url.pathname] ?? "still";
      let png = settings.identity.avatar.type === "custom" ? await readAvatar(settingsStore.file, settings.identity.avatar.assetId, role) : undefined;
      // Legacy/static packages need no separate FAB: reuse their still without
      // synthesizing an optional asset in exports or changing the saved names.
      if (!png && role === "fab" && settings.identity.avatar.type === "custom") png = await readAvatar(settingsStore.file, settings.identity.avatar.assetId);
      // A removed or unavailable upload must not leave the public login page
      // with broken artwork or send the icon endpoint into a redirect loop.
      const assets = publicIdentityAssets(settings, png);
      if (url.pathname === "/identity/config.json") return sendJson(res, 200, { ...settings.identity, ...(settings.identity.avatar.type === "custom" && !png ? { avatar: { type: "preset", id: "current-pi" } } : {}), assets });
      if (settings.identity.avatar.type === "custom" && png) {
        res.setHeader("content-type", url.pathname === "/identity/new-session.apng" ? "image/apng" : "image/png");
        res.end(png); return;
      }
      if (url.pathname === "/identity/icon.png" || url.pathname === "/identity/avatar.png" || url.pathname === "/identity/fab.png") {
        res.statusCode = 302;
        res.setHeader("location", url.pathname === "/identity/icon.png" ? assets.icon : url.pathname === "/identity/fab.png" ? assets.fab : assets.still);
        res.end(); return;
      }
      return sendJson(res, 404, { error: "Avatar not found" });
    }

    if (url.pathname.startsWith("/api/")) {
      // Scoped credentials must be checked before even public auth routes: no
      // alternate resolver, open-policy fallback, or credential-management path.
      const extensionAuth = hasExtensionCredential(req) ? await authKernel.gate(req) : undefined;
      if (extensionAuth && !extensionAuth.ok) return sendJson(res, extensionAuth.status || 401, { ok: false, error: "Extension API authorization failed" });
      if (!extensionAuth) await authKernel.refreshConfig();
      const publicAuthMutation = method === "POST" && [
        "/api/auth/device/redeem",
        "/api/auth/password/login",
        "/api/auth/password/bootstrap",
        "/api/auth/external/login",
        "/api/auth/passkey/options",
        "/api/auth/passkey/verify",
        "/api/auth/bootstrap/options",
        "/api/auth/bootstrap/verify",
      ].includes(url.pathname);
      if (publicAuthMutation && !trustedOrigin(req, authOrigin)) {
        reportOriginRejection(req);
        return sendJson(res, 403, { error: originFailureHint });
      }
      if (await handlePublicDeviceGrant(req, res, url, authKernel, authStore, passkeyConfig)) return;
      if (method === "GET" && ["/api/auth/login", "/api/auth/challenge", "/api/auth/bootstrap"].includes(url.pathname)) {
        if (url.pathname.endsWith("challenge")) return sendJson(res, 200, { mode: "redirect", url: "/api/auth/login" });
        passwordLoginPage(res, url.pathname.endsWith("bootstrap") ? ["password", "passkey"] : await authKernel.readyMethods(), url.pathname.endsWith("bootstrap") ? url.searchParams.get("token") || "" : undefined, await loginPresentation()); return;
      }
      if (await handlePasswordLogin(req, res, url, authKernel, authStore, authOrigin)) return;
      if (await handlePasskeyRoute(req, res, url, authKernel, authStore, passkeyConfig, loginPresentation)) return;
      if (method === "POST" && url.pathname === "/api/auth/logout") {
        const failure = browserMutationFailure(req, "session", authOrigin, mockMode);
        if (failure) {
          if (failure === "origin") reportOriginRejection(req);
          return sendJson(res, 403, { error: failure === "origin" ? originFailureHint : "CSRF validation failed" });
        }
        await authKernel.revokeSession(req);
        authKernel.clearSession(res, req);
        return sendJson(res, 200, { ok: true });
      }
      const auth = extensionAuth || await authKernel.gate(req);
      if (!auth.ok) return auth.hostRejected ? sendJson(res, 403, { ok: false, error: hostNotAllowedMessage }) : unauthorized(res);
      if (auth.via === "external" && method === "GET" && url.pathname === "/api/state" && req.headers["x-pi-web-client-id"]) {
        await authKernel.establishSession(res, auth.identity, auth.via, req);
      }
      const failure = browserMutationFailure(req, auth.via, authOrigin, mockMode, url);
      if (failure) {
        if (failure === "origin") reportOriginRejection(req);
        return sendJson(res, 403, { ok: false, error: failure === "origin" ? originFailureHint : "CSRF validation failed" });
      }
      if (method === "POST" && url.pathname === "/api/auth/authorize") return sendJson(res, 200, { ok: true });
      if (await handleSecurityRoute(req, res, url, auth, authKernel, authStore, passkeyConfig)) return;
      if (loadedHarnesses.store && await handleWorkspaceExtensionTrustRoute(req, res, url, auth, {
        trust: loadedHarnesses.store.trust,
        sessions: loadedHarnesses.store.sessions,
        readBody,
        broadcast,
      })) return;
      if (method === "POST" && url.pathname === "/api/ws-ticket") return sendJson(res, 201, { ticket: authKernel.mintWsTicket(auth), expiresIn: 30 });
      if (method === "GET" && url.pathname === "/api/connected-clients") {
        return sendJson(res, 200, { ok: true, clients: connectedClients.snapshot(clientIdFromRequest(req), id => sessionService.store?.viewerSession(id) ?? null) });
      }

      if (method === "GET" && url.pathname.startsWith("/api/session-artifacts/")) {
        return await serveArtifact(req, res, true);
      }
      if (method === "GET" && url.pathname.startsWith("/api/artifacts/")) {
        return await serveArtifact(req, res);
      }

      if (mockHarness && method === "POST" && url.pathname === "/api/mock/reset") {
        const body = await readBody(req) as { websiteWorkflowExtension?: unknown; recommendedAddonsExtension?: unknown };
        await sessionService.disposeAll("reset");
        mockPromptCorrelations.clear();
        mockStateOverrides = {};
        mockHarness.setWebsiteWorkflowExtensionEnabled(body.websiteWorkflowExtension === true);
        mockHarness.setRecommendedAddonsExtensionEnabled(body.recommendedAddonsExtension === true);
        mockHarness.resetMockSessions();
        settlementTracker.reset();
        const resetUiState = await sessionUiStateStore.reset();
        await sessionService.initialize();
        broadcast({ type: "session_ui_state_changed", sessionUiState: resetUiState });
        broadcast({ type: "state_changed", ...currentState() });
        return sendJson(res, 200, { ok: true });
      }

      if (mockMode && method === "POST" && url.pathname === "/api/mock/state") {
        const body = await readBody(req);
        mockStateOverrides = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
        const state = currentState();
        broadcast({ type: "state_changed", ...state });
        return sendJson(res, 200, { ok: true, ...state });
      }

      if (mockMode && method === "POST" && url.pathname === "/api/mock/event") {
        const maxMockEventBytes = 64 * 1024;
        const declaredBytes = Number(req.headers["content-length"]);
        if (Number.isFinite(declaredBytes) && declaredBytes > maxMockEventBytes) {
          throw new HttpError("Request body is too large", 413);
        }
        const raw = await readBytes(req, maxMockEventBytes);
        const text = raw.toString("utf-8");
        const body = text ? JSON.parse(text) : {};
        if (!body || typeof body !== "object" || Array.isArray(body) || typeof (body as any).type !== "string") {
          return sendJson(res, 400, { ok: false, error: "Mock event requires a type" });
        }
        if ((body as any).type === "settlement_dependencies_changed") {
          settlementTracker.report(String((body as any).sessionId || ""), Array.isArray((body as any).childIds) ? (body as any).childIds : []);
        }
        broadcast(body);
        return sendJson(res, 200, { ok: true });
      }

      if (mockHarness && method === "GET" && url.pathname === "/api/mock/live-sessions") {
        return sendJson(res, 200, { ok: true, ...sessionService.lifecycleSnapshot(), lifecycle: mockHarness.getMockLifecycle() });
      }

      if (method === "GET" && url.pathname === "/api/fs/dirs") {
        try {
          return sendJson(res, 200, await listDirectories(url.searchParams.get("path") || piCwd, piCwd));
        } catch (error) {
          return sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "POST" && url.pathname === "/api/fs/dirs") {
        const body = await readBody(req) as { parent?: unknown; name?: unknown };
        try {
          return sendJson(res, 201, await createDirectory(String(body.parent || piCwd), String(body.name || ""), piCwd));
        } catch (error) {
          return sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "GET" && url.pathname === "/api/files/tree") {
        try {
          const cwd = await requestCwdFromSessionId(url.searchParams.get("sessionId"));
          return sendJson(res, 200, await listWorkspaceDirectory(cwd, url.searchParams.get("path") || "", url.searchParams.get("hidden") === "1"));
        } catch (error) {
          return sendJson(res, error instanceof WorkspaceFileError ? error.status : 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "GET" && url.pathname === "/api/files/read") {
        try {
          const cwd = await requestCwdFromSessionId(url.searchParams.get("sessionId"));
          return sendJson(res, 200, await readWorkspaceFile(cwd, url.searchParams.get("path") || ""));
        } catch (error) {
          return sendJson(res, error instanceof WorkspaceFileError ? error.status : 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "GET" && url.pathname === "/api/files/image") {
        try {
          const cwd = await requestCwdFromSessionId(url.searchParams.get("sessionId"));
          const image = await readWorkspaceImage(cwd, url.searchParams.get("path") || "");
          res.writeHead(200, { "content-type": image.mimeType, "content-length": image.data.length, "cache-control": "no-store" });
          res.end(image.data);
          return;
        } catch (error) {
          return sendJson(res, error instanceof WorkspaceFileError ? error.status : 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "PUT" && url.pathname === "/api/files/write") {
        const body = await readBody(req) as { sessionId?: unknown; path?: unknown; content?: unknown; expectedRevision?: unknown };
        try {
          const cwd = await requestCwdFromSessionId(typeof body.sessionId === "string" ? body.sessionId : null);
          return sendJson(res, 200, await writeWorkspaceFile(cwd, body.path, body.content, body.expectedRevision));
        } catch (error) {
          return sendJson(res, error instanceof WorkspaceFileError ? error.status : 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "GET" && url.pathname === "/api/git/repos") {
        return sendJson(res, 200, await listGitRepos(await requestCwdFromSessionId(url.searchParams.get("sessionId"))));
      }

      if (method === "GET" && url.pathname === "/api/git/status") {
        try {
          const baseCwd = await requestCwdFromSessionId(url.searchParams.get("sessionId"));
          return sendJson(res, 200, await gitStatus(await gitCwdFromRepoParam(url.searchParams.get("repo"), baseCwd), url.searchParams.get("fetch") === "1"));
        } catch (error) {
          return sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "GET" && url.pathname === "/api/git/log") {
        try {
          const baseCwd = await requestCwdFromSessionId(url.searchParams.get("sessionId"));
          return sendJson(res, 200, await gitLog(await gitCwdFromRepoParam(url.searchParams.get("repo"), baseCwd)));
        } catch (error) {
          return sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "GET" && url.pathname === "/api/git/commit") {
        try {
          const baseCwd = await requestCwdFromSessionId(url.searchParams.get("sessionId"));
          return sendJson(res, 200, await gitCommitDetails(url.searchParams.get("hash") || "", await gitCwdFromRepoParam(url.searchParams.get("repo"), baseCwd)));
        } catch (error) {
          return sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "GET" && url.pathname === "/api/git/diff") {
        try {
          const baseCwd = await requestCwdFromSessionId(url.searchParams.get("sessionId"));
          const cwd = await gitCwdFromRepoParam(url.searchParams.get("repo"), baseCwd);
          if (!await isGitRepo(cwd)) return sendJson(res, 404, { ok: false, error: "Not a Git repository" });
          return sendJson(res, 200, await gitDiff({
            cwd,
            path: url.searchParams.get("path") || "",
            staged: url.searchParams.get("staged") === "1",
          }));
        } catch (error) {
          return sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "GET" && url.pathname === "/api/git/image") {
        try {
          const baseCwd = await requestCwdFromSessionId(url.searchParams.get("sessionId"));
          const cwd = await gitCwdFromRepoParam(url.searchParams.get("repo"), baseCwd);
          if (!await isGitRepo(cwd)) return sendJson(res, 404, { ok: false, error: "Not a Git repository" });
          const image = await readGitImage({
            cwd,
            path: url.searchParams.get("path") || "",
            oldPath: url.searchParams.get("oldPath") || undefined,
            version: url.searchParams.get("version") || "",
            staged: url.searchParams.get("staged") === "1",
          });
          if (!image) return sendJson(res, 415, { ok: false, error: "Not an image file" });
          res.writeHead(200, {
            "content-type": contentTypes[extname(image.displayPath).toLowerCase()] || "application/octet-stream",
            "cache-control": "no-store",
          });
          if ("file" in image && typeof image.file === "string") pipeReadStream(res, image.file);
          else res.end(image.data);
          return;
        } catch (error) {
          return sendJson(res, 404, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "POST" && url.pathname === "/api/git/sync") {
        try {
          const baseCwd = await requestCwdFromSessionId(url.searchParams.get("sessionId"));
          const cwd = await gitCwdFromRepoParam(url.searchParams.get("repo"), baseCwd);
          if (!await isGitRepo(cwd)) return sendJson(res, 404, { ok: false, error: "Not a Git repository" });
          return sendJson(res, 200, await gitSync(cwd));
        } catch (error) {
          return sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "GET" && url.pathname === "/api/push/status") {
        return sendJson(res, 200, { ok: true, vapidPublicKey: await pushNotifications.publicKey() });
      }

      if (method === "POST" && url.pathname === "/api/push/subscribe") {
        const body = await readBody(req) as { installationId?: unknown; subscription?: unknown };
        try {
          return sendJson(res, 200, { ok: true, ...await pushNotifications.subscribe(body.installationId, body.subscription) });
        } catch (error) {
          return sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "DELETE" && url.pathname === "/api/push/subscribe") {
        const body = await readBody(req) as { installationId?: unknown; endpoint?: unknown };
        try {
          await pushNotifications.unsubscribe(body.installationId, body.endpoint);
          return sendJson(res, 200, { ok: true });
        } catch (error) {
          return sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "GET" && url.pathname === "/api/system-info") {
        return sendJson(res, 200, { ok: true, system: systemInfoSnapshot() });
      }

      if (method === 'GET' && url.pathname === '/api/harnesses') return sendJson(res, 200, { ok: true, ...sessionService.catalog() });
      if (method === 'GET' && url.pathname === '/api/interactions') return sendJson(res, 200, { ok: true, interactions: await sessionService.interactions(resolveSessionId(url.searchParams.get('sessionId'))) });

      const sessionStatusMatch = method === "GET" ? url.pathname.match(/^\/api\/sessions\/([^/]+)\/status$/) : null;
      if (sessionStatusMatch) {
        const requestedSessionId = decodeURIComponent(sessionStatusMatch[1]);
        await sessionService.identity(requestedSessionId);
        return sendJson(res, 200, { ok: true, ...await settlementTracker.status(requestedSessionId) });
      }

      if (method === "GET" && url.pathname === "/api/state") {
        const requestedSessionId = resolveSessionId(url.searchParams.get("sessionId"));
        noteViewerLeaseFromRequest(req, await sessionService.identity(requestedSessionId), url.searchParams.get("clientId"));
        return sendJson(res, 200, {
          ok: true,
          ...await decorateServiceState(await (url.searchParams.has('sessionId') && req.headers['x-pi-web-client-id'] && url.searchParams.get('includeSessionUiState') !== 'false'
            ? sessionService.view(requestedSessionId) : sessionService.state(requestedSessionId))),
          // Candidate validation only needs the session snapshot. Keep the full
          // response as the default for existing API consumers and bootstrap.
          ...(url.searchParams.get("includeSessionUiState") === "false" ? {} : await readOptionalSessionUiState()),
        });
      }

      if (method === "POST" && url.pathname === "/api/web-captures") {
        const sessionId = resolveSessionId(url.searchParams.get("sessionId"));
        const key = url.searchParams.get("key") || "";
        const registrationId = url.searchParams.get("registrationId") || "";
        const durationMs = Number(url.searchParams.get("durationMs"));
        const mimeType = String(req.headers["content-type"] || "");
        const rawLength = req.headers["content-length"];
        const declaredLength = typeof rawLength === "string" && rawLength !== "" ? Number(rawLength) : undefined;
        const upload = captureUploadLimiter.begin(declaredLength);
        try {
          // The service applies the contribution-specific limit again after this
          // coarse global request bound.
          const bytes = await readBytes(req, 25_000_000, upload.add);
          const capture = await sessionService.features(sessionId).storeCapture(sessionId, key, registrationId, { durationMs, mimeType, bytes });
          return sendJson(res, 201, { ok: true, captureId: capture.id, expiresAt: capture.expiresAt });
        } finally {
          upload.release();
        }
      }

      if (await handleArtifactDerivedRoute(req, res, url, {
        derivations: artifactDerivations, readBody, resolveSessionId,
        invoke: (sessionId, selection, options) => sessionService.features(sessionId).deriveArtifactPreview(sessionId, selection, options),
      })) return;

      if (method === "POST" && url.pathname === "/api/web-contributions/invoke") {
        const body = await readBody(req) as { sessionId?: unknown } & Record<string, unknown>;
        const controller = new AbortController();
        const abort = () => controller.abort();
        req.once("aborted", abort);
        res.once("close", () => { if (!res.writableEnded) abort(); });
        const timeout = setTimeout(abort, 3 * 60_000);
        timeout.unref?.();
        try {
          const sessionId = resolveSessionId(body.sessionId);
          const preview = invokeArtifactBridge(artifactBridges, auth.identity.id, sessionId, body, controller.signal);
          if (preview) return sendJson(res, 200, { ok: true, ...await preview });
          const result = await sessionService.features(sessionId).invokeContribution(sessionId, body, controller.signal) as Record<string, unknown>;
          mintArtifactDerivedSelection(artifactDerivations, sessionId, body, result, auth.identity.id);
          return sendJson(res, 200, { ok: true, ...result });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const status = error instanceof SessionServiceError || error instanceof HttpError ? error.status
            : message === "key is required" || message.includes("returned no") || message.includes("returned unknown panel") || message === "Contribution is not invokable" ? 400
            : message.includes("not found") ? 404
            : 500;
          return sendJson(res, status, { ok: false, error: message });
        } finally {
          clearTimeout(timeout);
          req.off("aborted", abort);
        }
      }

      if (method === "POST" && url.pathname === "/api/web-header-action/invoke") {
        const body = await readBody(req) as { sessionId?: unknown; key?: unknown };
        try {
          const id = resolveSessionId(body.sessionId);
          return sendJson(res, 200, { ok: true, ...await sessionService.features(id).invokeHeaderAction(id, body.key) });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const status = error instanceof SessionServiceError ? error.status
            : message === "key is required" || message === "Header action returned no markdown" || message === "Header action returned no result" || message.includes("Header action returned unknown panel") ? 400
            : message === "Header action not found" ? 404
            : 500;
          return sendJson(res, status, { ok: false, error: message });
        }
      }

      if (method === "POST" && url.pathname === "/api/web-artifact-action/invoke") {
        const body = await readBody(req) as { sessionId?: unknown } & Record<string, unknown>;
        try {
          const id = resolveSessionId(body.sessionId);
          return sendJson(res, 200, { ok: true, ...await sessionService.features(id).invokeArtifactAction(id, body) });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const status = error instanceof SessionServiceError ? error.status : message === "Artifact action not found" ? 404 : message === "Invalid artifact context" || message === "Artifact action does not match this artifact" || message === "key is required" || message === "Artifact action returned no result" ? 400 : 500;
          return sendJson(res, status, { ok: false, error: message });
        }
      }

      if (method === "POST" && url.pathname === "/api/web-git-tab/invoke") {
        const body = await readBody(req) as { sessionId?: unknown; key?: unknown; action?: unknown; payload?: unknown; repo?: unknown };
        try {
          const id = resolveSessionId(body.sessionId);
          return sendJson(res, 200, { ok: true, ...await sessionService.features(id).invokeGitTab(id, body) });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const status = error instanceof SessionServiceError ? error.status : message === "key is required" || message === "Git tab returned no HTML or composer context" ? 400 : message === "Git tab not found" ? 404 : 500;
          return sendJson(res, status, { ok: false, error: message });
        }
      }

      if (method === "POST" && url.pathname === "/api/web-panel/invoke") {
        const body = await readBody(req) as { sessionId?: unknown; key?: unknown; action?: unknown; payload?: unknown; fields?: unknown };
        try {
          const id = resolveSessionId(body.sessionId);
          return sendJson(res, 200, { ok: true, ...await sessionService.features(id).invokePanel(id, body) });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const status = error instanceof SessionServiceError ? error.status : message === "key is required" || message === "Panel returned no HTML" ? 400 : message === "Panel not found" ? 404 : 500;
          return sendJson(res, status, { ok: false, error: message });
        }
      }

      if (method === "GET" && url.pathname === "/api/session/lifecycle") {
        return sendJson(res, 200, { ok: true, ...sessionService.lifecycleSnapshot() });
      }

      if (method === "GET" && url.pathname === "/api/session/stats") {
        return sendJson(res, 200, { ok: true, ...await sessionService.stats(resolveSessionId(url.searchParams.get("sessionId"))) });
      }

      if (method === "GET" && url.pathname === "/api/session/context") {
        const id = resolveSessionId(url.searchParams.get('sessionId'));
        return sendJson(res, 200, { ok: true, ...await sessionService.features(id).context(id) });
      }

      if (method === "GET" && url.pathname === "/api/session/tree") {
        const id = resolveSessionId(url.searchParams.get('sessionId'));
        return sendJson(res, 200, await sessionService.features(id).tree(id));
      }

      if (method === "GET" && url.pathname === "/api/session/tree/edit") {
        const id = resolveSessionId(url.searchParams.get('sessionId'));
        const entryId = url.searchParams.get('entryId') || '';
        return sendJson(res, 200, await sessionService.features(id).branchEdit(id, entryId));
      }

      if (method === "POST" && url.pathname === "/api/session/tree/navigate") {
        const body = await readBody(req) as { sessionId?: unknown; targetId?: unknown; summarize?: unknown; customInstructions?: unknown; replaceInstructions?: unknown; label?: unknown };
        const requestedSessionId = resolveSessionId(body.sessionId);
        await sessionService.features(requestedSessionId).require(requestedSessionId);
        const targetId = String(body.targetId || "").trim();
        if (!targetId) return sendJson(res, 400, { ok: false, error: "targetId is required" });
        const { state: baseState, ...result } = await sessionService.navigate(requestedSessionId, targetId, {
          summarize: Boolean(body.summarize),
          customInstructions: typeof body.customInstructions === "string" && body.customInstructions.trim() ? body.customInstructions.trim() : undefined,
          replaceInstructions: Boolean(body.replaceInstructions),
          label: typeof body.label === "string" && body.label.trim() ? body.label.trim() : undefined,
        });
        const state = await decorateServiceState(baseState);
        return sendJson(res, 200, { ok: true, ...result, state });
      }

      if (method === "POST" && url.pathname === "/api/session/tree/abort-summary") {
        const body = await readBody(req) as { sessionId?: unknown };
        const id = resolveSessionId(body.sessionId);
        return sendJson(res, 202, { ok: true, ...await sessionService.features(id).abortBranchSummary(id) });
      }

      if (method === "GET" && url.pathname === "/api/messages") {
        const scopes = url.searchParams.getAll("scope");
        if (scopes.length > 1 || (scopes.length === 1 && scopes[0] !== "branch")) throw new SessionServiceError("scope must be branch");
        const scope = scopes.length ? "branch" as const : undefined;
        const requestedSessionId = resolveSessionId(url.searchParams.get("sessionId"));
        const target = await sessionService.identity(requestedSessionId);
        const messages = decorateMessages(await sessionService.messages(target.sessionId, scope), target.sessionFile);
        // Edit guards describe this snapshot, not the historical message. Keep
        // committed transcript rows stable when a later turn changes the guard.
        const editTargets = new Map<string, NonNullable<(typeof messages)[number]['editTarget']>>();
        for (const row of messages) if (row.entryId && row.editTarget) {
          editTargets.set(row.entryId, row.editTarget);
          delete row.editTarget;
        }
        // Explicit compatibility opt-in for API clients that consume embedded images.
        const wireMessages = url.searchParams.get("images") === "inline" ? messages : referenceTranscriptImages(messages, target.sessionId);
        // Notices are not transcript entries; each names the entry it follows.
        const notices = scope ? [] : await sessionService.notices(target.sessionId);
        return await sendNegotiatedJson(req, res, 200, { ok: true, messages: wireMessages, notices, ...(editTargets.size ? { editTargets: Object.fromEntries(editTargets) } : {}) });
      }

      if (method === "POST" && url.pathname === "/api/notices/dismiss") {
        const body = await readBody(req) as { sessionId?: unknown; id?: unknown };
        if (typeof body.id !== "string" || !body.id) return sendJson(res, 400, { ok: false, error: "id is required" });
        const id = resolveSessionId(body.sessionId);
        return sendJson(res, 200, { ok: true, ...await sessionService.features(id).dismissNotice(id, body.id) });
      }

      if (method === "GET" && url.pathname === "/api/messages/image") {
        const sessionId = url.searchParams.get("sessionId")?.trim();
        const imageId = url.searchParams.get("imageId") || "";
        if (!sessionId || !imageId) return sendJson(res, 400, { ok: false, error: "sessionId and imageId are required" });
        const image = await sessionService.features(sessionId).transcriptImage(sessionId, imageId);
        if (!image) return sendJson(res, 404, { ok: false, error: "Transcript image not found" });
        res.writeHead(200, {
          "content-type": image.mimeType,
          "content-length": image.data.length,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
        });
        res.end(image.data);
        return;
      }

      if (method === "GET" && url.pathname === "/api/session/reference") {
        const sessionId = url.searchParams.get("sessionId")?.trim() || "";
        const entryId = url.searchParams.get("entryId")?.trim() || "";
        // One exact entry, or the last `tail` entries of the session. An entry wins over a tail.
        const tailText = url.searchParams.get("tail");
        if (!sessionId || (!entryId && tailText === null)) return sendJson(res, 400, { ok: false, error: "sessionId and entryId or tail are required" });
        const tail = entryId ? 1 : parseReferenceTail(tailText);
        if (tail === undefined) return sendJson(res, 400, { ok: false, error: `tail must be a whole number from 1 to ${maxReferenceTail}` });
        return sendJson(res, 200, { ok: true, ...await sessionService.features(sessionId).readSession(entryId ? { sessionId, entryId } : { sessionId }, tail) });
      }

      if (method === "GET" && url.pathname === "/api/sessions/response-previews") {
        if ([...url.searchParams.keys()].some(key => key !== "id")) throw new PreviewRequestError("Invalid preview query");
        const controller = new AbortController();
        const abort = () => controller.abort(); res.once("close", abort);
        try {
          const seeds = await sessionService.store?.responsePreviews.read(url.searchParams.getAll("id"), {
            latest: () => realtimeHub.latestSeq,
            interval: (id, start) => realtimeHub.sessionUnchangedSince(id, start),
            context: value => {
              const runtime = sessionActivity.runtimeForPath(value.sessionFile);
              return { streaming: runtime.isStreaming, retrying: runtime.isRetrying, settled: !runtime.isRunning };
            },
          }, controller.signal);
          if (!res.destroyed) return sendJson(res, 200, { ok: true, ...seeds ?? { previews: {}, watermarks: {}, retryIds: [] } });
          return;
        } finally { res.off("close", abort); }
      }

      if (method === "GET" && url.pathname === "/api/sessions") {
        const extraCwds = url.searchParams.getAll("cwd");
        const sessions = decorateSessionInfos(await sessionService.list(extraCwds));
        const optionalUi = await readOptionalSessionUiState();
        return sendJson(res, 200, {
          ok: true,
          sessions: optionalUi.sessionUiState ? applySessionUnreadState(sessions, optionalUi.sessionUiState) : sessions,
          ...optionalUi,
        });
      }

      if (method === "GET" && url.pathname === "/api/session-ui-state") {
        return sendJson(res, 200, { ok: true, sessionUiState: await sessionUiStateStore.read() });
      }

      if (method === "PATCH" && url.pathname === "/api/session-ui-state") {
        try {
          const sessionUiState = await sessionUiStateStore.patch(await readBody(req));
          broadcast({ type: "session_ui_state_changed", sessionUiState });
          return sendJson(res, 200, { ok: true, sessionUiState });
        } catch (error) {
          if (error instanceof SessionUiStateConflictError) return sendJson(res, 409, { ok: false, error: error.message, revision: error.revision });
          if (error instanceof SessionUiStatePreconditionError) return sendJson(res, error.status, { ok: false, error: error.message });
          if (error instanceof SessionUiStateUnavailableError) return sendJson(res, 503, { ok: false, error: error.message });
          throw error;
        }
      }

      if (method === "POST" && (url.pathname === "/api/session-ui-state/read" || url.pathname === "/api/session-ui-state/unread")) {
        const body = await readBody(req) as { sessionId?: unknown };
        const sessionId = typeof body.sessionId === "string" && body.sessionId.trim() ? body.sessionId.trim() : sessionService.landingId;
        const sessionUiState = url.pathname.endsWith("/unread")
          ? await sessionUiStateStore.markUnread(sessionId)
          : await sessionUiStateStore.markRead(sessionId);
        broadcast({ type: "session_ui_state_changed", sessionUiState });
        return sendJson(res, 200, { ok: true, sessionUiState });
      }

      if (method === "POST" && url.pathname === "/api/sessions/delete") {
        const body = await readBody(req) as { sessionId?: unknown; id?: unknown; cwd?: unknown; activeSessionId?: unknown };
        const requestedId = typeof body.sessionId === "string" ? body.sessionId : typeof body.id === "string" ? body.id : "";
        const activeSessionId = typeof body.activeSessionId === "string" ? body.activeSessionId : "";
        if (!requestedId) return sendJson(res, 400, { ok: false, error: "sessionId is required" });
        if (activeSessionId && activeSessionId === requestedId) return sendJson(res, 409, { ok: false, error: "Switch to another session before deleting the current session." });
        try {
          const result = await sessionService.delete(requestedId, typeof body.cwd === "string" && body.cwd.trim() ? body.cwd : undefined) as { id: string; disposition: "trashed" | "deleted" };
          let sessionUiStateWarning: string | undefined;
          try {
            const sessionUiState = await sessionUiStateStore.removeSession(result.id);
            broadcast({ type: "session_ui_state_changed", sessionUiState });
          } catch (error) {
            sessionUiStateWarning = error instanceof Error ? error.message : String(error);
            console.warn(`Could not remove session UI metadata for ${result.id}:`, error);
          }
          settlementTracker.clear(result.id);
          broadcast({ type: "session_deleted", sessionId: result.id, disposition: result.disposition });
          return sendJson(res, 200, { ok: true, ...result, ...(sessionUiStateWarning ? { sessionUiStateWarning } : {}) });
        } catch (error: any) {
          return sendJson(res, Number(error?.status) || 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }


      if (method === "GET" && url.pathname === "/api/identity/avatar/package") {
        const format = url.searchParams.get("format") ?? "zip";
        if (!["zip", "json"].includes(format)) return sendJson(res, 400, { error: "Unsupported avatar export format" });
        // Snapshot and every role read share the mutation lock: reset/reclaim
        // cannot remove optional artwork while a portable package is assembled.
        return withAvatarMutation(async () => {
          const settings = await settingsStore.read();
          if (settings.identity.avatar.type !== "custom") return sendJson(res, 404, { error: "No custom avatar selected" });
          try {
            const data = await (format === "json" ? exportAvatarPackage : exportAvatarZip)(settingsStore.file, settings.identity.avatar.assetId);
            res.setHeader("content-type", format === "json" ? "application/json" : "application/zip");
            res.setHeader("content-disposition", `attachment; filename="custom-avatar.pi-avatar.${format}"`);
            res.setHeader("cache-control", "no-store"); res.end(data); return;
          } catch (error) { return sendJson(res, 404, { error: (error as Error).message }); }
        });
      }
      if (method === "POST" && ["/api/identity/avatar", "/api/identity/avatar/package"].includes(url.pathname)) {
        const isPackage = url.pathname.endsWith("/package");
        let body: Buffer | Awaited<ReturnType<typeof readAvatarPackageBody>>;
        try { body = isPackage ? await readAvatarPackageBody(req) : await readAvatarBody(req); }
        catch (error) { throw new HttpError((error as Error).message, 400); }
        const settings = await withAvatarMutation(async () => {
          const previous = (await settingsStore.read()).identity.avatar;
          let assetId: string;
          try { assetId = isPackage ? await storeAvatarPackage(body as Awaited<ReturnType<typeof readAvatarPackageBody>>, settingsStore.file) : await storeAvatar(body as Buffer, settingsStore.file); }
          catch (error) { throw new HttpError((error as Error).message, 400); }
          return commitAvatarGeneration(settingsStore.file, assetId, async () => {
            const animated = Boolean(await readAvatar(settingsStore.file, assetId, "newSession"));
            return settingsStore.patch({ identity: { avatar: { type: "custom", assetId, ...(animated ? { animated: true } : {}) } } });
          }, previous.type === "custom" ? previous.assetId : undefined);
        });
        broadcast({ type: "settings_updated", settings });
        return sendJson(res, 200, { ok: true, settings });
      }
      if (method === "DELETE" && url.pathname === "/api/identity/avatar") {
        const expectedRevision = Number(url.searchParams.get("revision"));
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !url.searchParams.has("revision"))
          return sendJson(res, 400, { ok: false, error: "A saved identity revision is required" });
        return withAvatarMutation(async () => {
          const { identity } = await settingsStore.read();
          if (identity.revision !== expectedRevision || identity.avatar.type !== "preset" || identity.avatar.id !== "current-pi")
            return sendJson(res, 409, { ok: false, error: "Identity changed; uploaded avatar was not deleted" });
          // Only this exact settings file owns this directory. Legacy files may
          // be shared by older instances and must not be deleted here.
          await rm(avatarDirectory(settingsStore.file), { recursive: true, force: true });
          return sendJson(res, 200, { ok: true });
        });
      }
      if (method === "GET" && url.pathname === "/api/settings") {
        return sendJson(res, 200, { ok: true, settings: await settingsStore.read(), webSettingsSchemas: sessionService.store?.settingsSchemas() ?? [] });
      }

      if (method === "PATCH" && url.pathname === "/api/settings") {
        const patch = await readBody(req);
        const settings = await withAvatarMutation(async () => {
          const avatar = (patch as { identity?: { avatar?: { type?: unknown; assetId?: unknown } } } | null)?.identity?.avatar;
          // A stale settings form must not resurrect a reclaimed generation.
          // Serialize the reference check with imports/reset and settings writes.
          if (avatar?.type === "custom" && avatar.assetId !== undefined && (typeof avatar.assetId !== "string" || !await readAvatar(settingsStore.file, avatar.assetId) || !await readAvatar(settingsStore.file, avatar.assetId, "icon")))
            throw new HttpError("Custom avatar package is unavailable; import it again before saving", 400);
          return settingsStore.patch(patch);
        });
        broadcast({ type: "settings_updated", settings });
        return sendJson(res, 200, { ok: true, settings });
      }

      if (method === "GET" && url.pathname === "/api/extensions/status") {
        const id = resolveSessionId(url.searchParams.get('sessionId'));
        return sendJson(res, 200, { ok: true, status: sessionService.features(id).extensionStatus(id) });
      }

      if (method === "POST" && url.pathname === "/api/extensions/reload") {
        const body = await readBody(req) as { sessionId?: unknown };
        const id = resolveSessionId(body.sessionId);
        return sendJson(res, 200, { ok: true, status: await sessionService.features(id).reloadExtensions(id) });
      }

      if (url.pathname.startsWith("/api/settings/extensions/")) {
        const rest = url.pathname.slice("/api/settings/extensions/".length);
        const isReset = rest.endsWith("/reset");
        let ownerId: string;
        try {
          ownerId = decodeURIComponent(isReset ? rest.slice(0, -"/reset".length) : rest);
        } catch {
          return sendJson(res, 400, { ok: false, error: "malformed owner id" });
        }
        const entry = sessionService.store?.settingsSchemaEntry(ownerId);
        // Reset only needs stored data, not a live schema, so configuration for
        // an unloaded extension can still be cleared. Editing needs the schema.
        const storedOwner = (await settingsStore.read()).extensions?.[ownerId];
        if (!entry && !(isReset && storedOwner)) {
          return sendJson(res, 409, { ok: false, error: "extension not loaded" });
        }

        if (method === "POST" && isReset) {
          const body = await readBody(req) as { expectedRevision?: unknown };
          if (typeof body?.expectedRevision !== "number" || !Number.isInteger(body.expectedRevision) || body.expectedRevision < 0) {
            return sendJson(res, 400, { ok: false, error: "expectedRevision must be a non-negative integer" });
          }
          try {
            const settings = await settingsStore.resetExtension(ownerId, body.expectedRevision);
            broadcast({ type: "settings_updated", settings });
            if (entry) sessionService.store?.notifySettingsChanged(ownerId, defaultSettingsValues(entry.schema));
            return sendJson(res, 200, { ok: true, settings });
          } catch (error) {
            if (error instanceof ExtensionRevisionConflictError) {
              return sendJson(res, 409, { ok: false, error: "revision conflict", actualRevision: error.actualRevision });
            }
            throw error;
          }
        }

        if (method === "PATCH" && !isReset) {
          if (!entry) return sendJson(res, 409, { ok: false, error: "extension not loaded" });
          const body = await readBody(req) as { values?: unknown; expectedRevision?: unknown };
          if (typeof body?.expectedRevision !== "number" || !Number.isInteger(body.expectedRevision) || body.expectedRevision < 0) {
            return sendJson(res, 400, { ok: false, error: "expectedRevision must be a non-negative integer" });
          }
          const { values, errors } = validateSettingsValues(entry.schema, body?.values, { modelOptions: sessionService.features().modelOptionTokens() });
          if (errors.length) return sendJson(res, 422, { ok: false, errors });
          try {
            const settings = await settingsStore.patchExtension(ownerId, values, {
              schemaVersion: entry.schema.schemaVersion,
              expectedRevision: body.expectedRevision,
            });
            broadcast({ type: "settings_updated", settings });
            sessionService.store?.notifySettingsChanged(ownerId, values);
            return sendJson(res, 200, { ok: true, settings, revision: settings.extensions?.[ownerId]?.revision ?? 0 });
          } catch (error) {
            if (error instanceof ExtensionRevisionConflictError) {
              return sendJson(res, 409, { ok: false, error: "revision conflict", actualRevision: error.actualRevision });
            }
            if (error instanceof ExtensionSettingsBoundsError) {
              return sendJson(res, 413, { ok: false, error: error.message });
            }
            throw error;
          }
        }

        return sendJson(res, 405, { ok: false, error: "method not allowed" });
      }

      if (method === "GET" && url.pathname === "/api/commands") {
        return sendJson(res, 200, { ok: true, commands: await sessionService.commands(resolveSessionId(url.searchParams.get("sessionId"))) });
      }

      if (method === "GET" && url.pathname === "/api/models") {
        return sendJson(res, 200, { ok: true, ...await sessionService.models(resolveSessionId(url.searchParams.get("sessionId")), {
          refresh: url.searchParams.get("refresh") === "1",
          force: url.searchParams.get("force") === "1",
        }) });
      }

      if (method === 'POST' && url.pathname === '/api/session/approval-mode') {
        const body = await readBody(req) as Record<string, unknown>;
        if (!body || typeof body.sessionId !== 'string' || !body.sessionId.trim() || typeof body.revision !== 'string' || !body.revision || body.revision.length > 128 ||
            typeof body.mode !== 'string' || !body.mode || body.mode.length > 128 || Object.keys(body).some(k => !['sessionId', 'revision', 'mode'].includes(k))) throw new SessionServiceError('A session, current revision and advertised approval mode are required', 400);
        const state = await decorateServiceState(await sessionService.setApprovalMode(body.sessionId, body.revision, body.mode));
        broadcast({ type: 'state_changed', ...state });
        return sendJson(res, 200, { ok: true, ...state });
      }

      if (method === 'POST' && url.pathname === '/api/session/prepare-models') {
        const body = await readBody(req) as { sessionId?: unknown; creationRevision?: unknown; cancel?: unknown };
        if (!Number.isSafeInteger(body.creationRevision) || Number(body.creationRevision) < 0 || (body.cancel !== undefined && typeof body.cancel !== 'boolean')) throw new SessionServiceError('A current draft revision is required', 400);
        const state = await decorateServiceState(await sessionService.prepareModels(resolveSessionId(body.sessionId), Number(body.creationRevision), body.cancel === true));
        broadcast({ type: 'state_changed', ...state });
        return sendJson(res, 200, { ok: true, ...state });
      }

      if (method === "POST" && url.pathname === "/api/model") {
        const body = await readBody(req) as { sessionId?: unknown; provider?: unknown; id?: unknown; thinkingLevel?: unknown; creationRevision?: unknown };
        const provider = String(body.provider || "").trim();
        const id = String(body.id || "").trim();
        if (!provider || !id) return sendJson(res, 400, { ok: false, error: "provider and id are required" });
        const state = await decorateServiceState(await sessionService.setModel(resolveSessionId(body.sessionId), provider, id, typeof body.thinkingLevel === "string" ? body.thinkingLevel : undefined, typeof body.creationRevision === 'number' ? body.creationRevision : undefined));
        broadcast({ type: "state_changed", ...state });
        return sendJson(res, 200, { ok: true, ...state });
      }

      if (method === "POST" && url.pathname === "/api/command") {
        const body = await readBody(req) as { sessionId?: unknown; command?: unknown };
        const command = String(body.command || "").trim();
        if (!command.startsWith("/")) return sendJson(res, 400, { ok: false, error: "Slash command is required" });

        const id = resolveSessionId(body.sessionId);
        const target = await sessionService.features(id).require(id);
        const result = await sessionService.features(id).executeCommand(target.sessionId, command);
        const created = result.state.sessionId !== target.sessionId;
        const decorated = await decorateServiceState(result.state);
        let state: typeof decorated & { sessionUiState?: Awaited<ReturnType<typeof sessionUiStateStore.read>> } = decorated;
        let sessionUiStateWarning = created ? takeCreatedSessionUiWarning(decorated.sessionId) : undefined;
        if (created && /^\/+clear(?:\s|$)/i.test(command)) {
          try {
            state = { ...decorated, sessionUiState: await transferCurrentTabUiState(target.sessionId, decorated.sessionId, decorated.sessionTitle || "New session", decorated.cwd) };
          } catch (error) {
            sessionUiStateWarning = error instanceof Error ? error.message : String(error);
            console.warn(`Could not transfer session UI metadata for ${decorated.sessionId}:`, error);
          }
        }
        noteViewerLeaseFromRequest(req, await sessionService.identity(state.sessionId));
        return sendJson(res, 200, { ok: true, message: result.message, state, ...(sessionUiStateWarning ? { sessionUiStateWarning } : {}) });
      }

      if (method === "POST" && url.pathname === "/api/shell") {
        const body = await readBody(req) as { sessionId?: unknown; command?: unknown; excludeFromContext?: unknown };
        const command = String(body.command || "").trim();
        if (!command) return sendJson(res, 400, { ok: false, error: "command is required" });
        const id = resolveSessionId(body.sessionId);
        return sendJson(res, 200, { ok: true, ...await sessionService.features(id).executeShell(id, command, Boolean(body.excludeFromContext)) });
      }

      if (method === "POST" && url.pathname === "/api/interactions/respond") {
        const body = await readBody(req) as { id?: unknown } & Record<string, unknown>;
        if (typeof body?.id !== 'string' || !body.id || body.id.length > 512 ||
            (body.sessionId !== undefined && (typeof body.sessionId !== 'string' || !body.sessionId || body.sessionId.length > 512))) {
          return sendJson(res, 400, { ok: false, error: 'Invalid interaction identity' });
        }
        const response = body as InteractionResponseDto;
        if (!sessionService.respondInteraction(response)) return sendJson(res, 404, { ok: false, error: "Interaction request not found" });
        return sendJson(res, 200, { ok: true });
      }

      if (method === "GET" && url.pathname.startsWith("/api/attachments/")) {
        const parts = url.pathname.slice("/api/attachments/".length).split("/");
        if (parts.length !== 2) return sendJson(res, 400, { ok: false, error: "Invalid attachment path" });
        const id = decodeURIComponent(parts[0] || "");
        const name = decodeURIComponent(parts[1] || "");
        const roots = new Set([piCwd, ...knownCwds, ...(sessionService.store?.knownCwds() ?? [])]);
        const file = resolveAttachmentFile(roots, id, name);
        if (!file) return sendJson(res, 410, { ok: false, error: "Attachment unavailable" });
        res.writeHead(200, {
          "content-type": contentTypes[extname(file).toLowerCase()] || "application/octet-stream",
          "content-length": statSync(file).size,
          "cache-control": "private, no-store",
          "content-disposition": `inline; filename="${name.replaceAll('"', "")}"`,
        });
        pipeReadStream(res, file);
        return;
      }

      if (method === "POST" && url.pathname === "/api/attachments") {
        const sessionId = url.searchParams.get("sessionId");
        const target = await sessionService.features(resolveSessionId(sessionId)).require(resolveSessionId(sessionId));
        const name = url.searchParams.get("name") || "attachment";
        const requestedMediaType = url.searchParams.get("mediaType") || "";
        const mediaType = requestedMediaType && requestedMediaType.length <= 160 ? requestedMediaType : "application/octet-stream";
        const bytes = await readBytes(req);
        const attachment = await storeAttachment(sessionService.features(target.sessionId).cwdForSession(target), { name, mediaType, bytes });
        return sendJson(res, 201, { ok: true, attachment });
      }

      if (method === "POST" && (url.pathname === "/api/prompt" || url.pathname === "/api/prompt/edit")) {
        const body = await readBody(req) as { sessionId?: unknown; clientMessageId?: unknown; message?: unknown; mode?: unknown; attachments?: unknown; images?: unknown; waitFor?: unknown; commandEcho?: unknown; creationRevision?: unknown; expectedExecutionId?: unknown; editTarget?: unknown };
        // Older servers must reject replacement requests, never treat them as appends.
        const editTarget = parseEditTarget(url.pathname === '/api/prompt/edit', body);
        if (body.waitFor !== undefined && body.waitFor !== "admission") throw new SessionServiceError("waitFor must be admission");
        const message = String(body.message || "").trim();
        const target = await sessionService.identity(resolveSessionId(body.sessionId));
        const attachments = normalizeSubmittedAttachments(target.cwd, body.attachments);
        if (!message && attachments.length === 0) return sendJson(res, 400, { ok: false, error: "message or attachment is required" });
        const clientMessageId = cleanClientId(body.clientMessageId);
        const sourceClientId = clientIdFromRequest(req);
        if (mockMode && clientMessageId && sourceClientId) {
          const key = target.sessionFile || target.sessionId;
          const pending = mockPromptCorrelations.get(key) || [];
          pending.push({ clientMessageId, sourceClientId });
          mockPromptCorrelations.set(key, pending);
        }
        const result = await sessionService.prompt(target.sessionId, {
          message,
          ...(editTarget ? { editTarget } : {}),
          mode: body.mode === "followUp" ? "followUp" : "steer",
          ...(typeof body.expectedExecutionId === 'string' ? { expectedExecutionId: body.expectedExecutionId } : {}),
          attachments,
          clientMessageId,
          sourceClientId,
          ...(typeof body.creationRevision === 'number' ? { creationRevision: body.creationRevision } : {}),
          ...(body.waitFor === "admission" ? { waitFor: "admission" as const } : {}),
          ...(body.commandEcho === true && message.startsWith("/") && attachments.length === 0 ? { commandEcho: true as const } : {}),
        });
        return sendJson(res, result.admission === "confirmed" ? 200 : 202, { ok: true, ...result });
      }

      if (method === "POST" && url.pathname === "/api/session/message") {
        const sender = extensionHttp.senderSessionId(req);
        if (!sender) return sendJson(res, 403, { ok: false, error: "Typed agent messages require an authenticated extension client" });
        const body = parseAgentMessageRequest(await readBody(req));
        if (!body) {
          return sendJson(res, 400, { ok: false, error: "Expected sessionId, deliveryId, label, literal message (1–100000 characters) and wake; no additional fields" });
        }
        try {
          return sendJson(res, 202, { ok: true, ...await sessionService.features(body.sessionId).sendAgentMessage(body.sessionId, sender, {
            deliveryId: body.deliveryId, label: body.label, message: body.message, wake: body.wake,
          }) });
        } catch (error) {
          // These service rejections occur before SDK invocation. No generic
          // transport failure or SDK error is ever advertised as not submitted.
          if (error instanceof SessionServiceError && [404, 409, 501].includes(error.status)) return sendJson(res, error.status, { ok: false, submitted: false, error: error.message });
          throw error;
        }
      }

      if (method === "POST" && url.pathname === "/api/session/retry") {
        const body = await readBody(req) as { sessionId?: unknown };
        const id = resolveSessionId(body.sessionId);
        return sendJson(res, 202, { ok: true, ...await sessionService.features(id).retry(id) });
      }

      if (method === "POST" && url.pathname === "/api/abort") {
        const body = await readBody(req) as { sessionId?: unknown; waitFor?: unknown; expectedExecutionId?: unknown };
        if (body.waitFor !== undefined && body.waitFor !== "idle") throw new SessionServiceError("waitFor must be idle");
        return sendJson(res, body.waitFor === "idle" ? 200 : 202, { ok: true, ...await sessionService.abort(resolveSessionId(body.sessionId), body.waitFor, typeof body.expectedExecutionId === 'string' ? body.expectedExecutionId : undefined) });
      }

      if (method === "POST" && url.pathname === "/api/compaction/abort") {
        const body = await readBody(req) as { sessionId?: unknown };
        const id = resolveSessionId(body.sessionId);
        return sendJson(res, 202, { ok: true, ...await sessionService.features(id).abortCompaction(id) });
      }

      if (method === "POST" && url.pathname === "/api/session/name") {
        const body = await readBody(req) as { sessionId?: unknown; name?: unknown };
        const name = String(body.name || "").trim();
        const state = await decorateServiceState(await sessionService.rename(resolveSessionId(body.sessionId), name));
        return sendJson(res, 200, { ok: true, ...state });
      }

      if (method === 'POST' && url.pathname === '/api/session/selection') {
        const body = await readBody(req) as { sessionId?: unknown; harnessId?: unknown; cwd?: unknown; creationRevision?: unknown };
        if (typeof body.harnessId !== 'string' || !body.harnessId || typeof body.cwd !== 'string' || !body.cwd) throw new SessionServiceError('harnessId and cwd are required', 400);
        const sourceId = resolveSessionId(body.sessionId);
        const state = await decorateServiceState(await sessionService.configureEmpty(sourceId, body.harnessId, body.cwd, typeof body.creationRevision === 'number' ? body.creationRevision : undefined));
        noteViewerLeaseFromRequest(req, await sessionService.identity(state.sessionId));
        let sessionUiState: Awaited<ReturnType<typeof sessionUiStateStore.read>> | undefined;
        if (state.sessionId !== sourceId) { try { sessionUiState = await transferCurrentTabUiState(sourceId, state.sessionId, state.sessionTitle, state.cwd); } catch { /* Empty configuration succeeded; never hide its identity after a metadata warning. */ } }
        return sendJson(res, 200, { ok: true, ...state, ...(sessionUiState ? { sessionUiState } : {}) });
      }

      if (method === "POST" && (url.pathname === "/api/new-chat" || url.pathname === "/api/sessions/new")) {
        const body = await readBody(req) as { cwd?: unknown; sessionId?: unknown; origin?: unknown; harnessId?: unknown; deferred?: unknown };
        if (body.harnessId !== undefined && (typeof body.harnessId !== 'string' || !body.harnessId.trim())) throw new SessionServiceError('harnessId must be a nonempty registration ID', 400);
        const baseState = await sessionService.create(resolveSessionId(body.sessionId), typeof body.cwd === "string" ? body.cwd : undefined, typeof body.harnessId === 'string' ? body.harnessId : undefined, body.deferred === true);
        extensionHttp.recordCreatedSession(req, baseState.sessionId);
        const state = await decorateServiceState(baseState);
        noteViewerLeaseFromRequest(req, await sessionService.identity(state.sessionId));
        const origin = body.origin && typeof body.origin === "object" ? body.origin as { sessionId?: unknown; kind?: unknown } : undefined;
        let originWarning: string | undefined;
        if (origin && typeof origin.sessionId === "string" && origin.sessionId.trim() && state.sessionId) {
          // Lineage is best-effort metadata: the session already exists, so a
          // failure here must not fail the request (that would hide the new
          // session's id from the caller and leak an unreachable session).
          try {
            const sessionUiState = await sessionUiStateStore.setSessionOrigin(
              state.sessionId,
              origin.sessionId.trim(),
              typeof origin.kind === "string" && origin.kind.trim() ? origin.kind.trim() : "spawn",
            );
            broadcast({ type: "session_ui_state_changed", sessionUiState });
          } catch (error) {
            originWarning = error instanceof Error ? error.message : String(error);
            console.warn(`Could not record session origin for ${state.sessionId}:`, error);
          }
        }
        broadcast({ type: "state_changed", ...state });
        const sessionUiStateWarning = takeCreatedSessionUiWarning(state.sessionId);
        return sendJson(res, 200, { ok: true, ...state, ...(originWarning ? { originWarning } : {}), ...(sessionUiStateWarning ? { sessionUiStateWarning } : {}) });
      }

      if (method === "POST" && url.pathname === "/api/session/cwd") {
        const body = await readBody(req) as { sessionId?: unknown; cwd?: unknown };
        const cwd = String(body.cwd || "").trim();
        if (!cwd) return sendJson(res, 400, { ok: false, error: "cwd is required" });
        try {
          const previousSessionId = resolveSessionId(body.sessionId);
          const baseState = await sessionService.switchCwd(previousSessionId, cwd);
          const decorated = await decorateServiceState(baseState);
          let state: typeof decorated & { sessionUiState?: Awaited<ReturnType<typeof sessionUiStateStore.read>> } = decorated;
          let sessionUiStateWarning = state.sessionId !== previousSessionId ? takeCreatedSessionUiWarning(state.sessionId) : undefined;
          if (state.sessionId !== previousSessionId) {
            // Like /clear, changing folders replaces the current tab, not its
            // canonical placement. Publish the committed projection to all clients.
            try {
              const sessionUiState = await transferCurrentTabUiState(previousSessionId, state.sessionId, state.sessionTitle || "New session", state.cwd);
              state = { ...state, sessionUiState };
            } catch (error) {
              // The replacement already exists: keep it reachable and report the
              // metadata failure instead of encouraging a duplicate retry.
              sessionUiStateWarning = error instanceof Error ? error.message : String(error);
              console.warn(`Could not transfer session UI metadata for ${state.sessionId}:`, error);
            }
          }
          noteViewerLeaseFromRequest(req, await sessionService.identity(state.sessionId));
          broadcast({ type: "state_changed", ...state });
          return sendJson(res, 200, { ok: true, ...state, ...(sessionUiStateWarning ? { sessionUiStateWarning } : {}) });
        } catch (error) {
          const status = error instanceof SessionServiceError ? error.status : 400;
          return sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      }

      if (method === "POST" && url.pathname === "/api/sessions/open") {
        const body = await readBody(req) as { id?: unknown; sessionId?: unknown; cwd?: unknown; clientId?: unknown };
        const requestedId = typeof body.sessionId === "string" ? body.sessionId : typeof body.id === "string" ? body.id : "";
        if (!requestedId) return sendJson(res, 400, { ok: false, error: "sessionId is required" });

        const state = await decorateServiceState(await sessionService.open(requestedId, typeof body.cwd === "string" && body.cwd.trim() ? body.cwd : undefined));
        noteViewerLeaseFromRequest(req, await sessionService.identity(requestedId), body.clientId);
        return sendJson(res, 200, { ok: true, ...state });
      }

      return sendJson(res, 404, { ok: false, error: "Unknown API route" });
    }

    if (viteDevServer) {
      await serveAuthenticatedViteRequest(viteDevServer, authKernel, {
        publicDir,
        hostPolicy,
        contentType: (extension) => contentTypes[extension],
      }, req, res);
      return;
    }

    serveStatic(req, res);
  } catch (error) {
    const status = error instanceof SessionUiStateUnavailableError || error instanceof AuthStoreBusyError ? 503 : error instanceof SessionServiceError || error instanceof HttpError || error instanceof PreviewRequestError ? error.status : 500;
    if (status === 429) res.setHeader("retry-after", "1");
    sendJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error), ...(error instanceof PromptNotSubmittedError ? { submitted: false } : {}) });
  }
}));

const wss = new WebSocketServer({ noServer: true });
const webSocketRevocation = new WebSocketRevocation(authStore, authKernel);
// Vite owns this non-listening server and may replace its upgrade listener on
// restart. The public server always keeps the stable authenticated listener.
const viteHmrServer = createServer();
const viteUpgrades = new AuthenticatedViteUpgrades(authKernel, authOrigin, viteHmrServer, hostPolicy);
const applicationUpgradeListener = (req: IncomingMessage, socket: import("node:net").Socket, head: Buffer) => {
  let url: URL;
  try {
    url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  } catch {
    // Malformed Host header must not crash the process (#112 review follow-up:
    // same hostile-input class as the request-path guard this PR added).
    socket.destroy();
    return;
  }
  if (url.pathname !== "/ws") {
    const protocol = req.headers["sec-websocket-protocol"];
    if (isDev && url.pathname === "/" && (protocol === "vite-hmr" || protocol === "vite-ping")) {
      viteUpgrades.handle(req, socket, head);
    } else {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    }
    return;
  }

  void (async () => {
    const ticket = authKernel.redeemWsTicket(url.searchParams.get("ticket") || "");
    if (!ticket) { socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); socket.destroy(); return; }
    const identity = ticket.identity;
    if (!(await webSocketRevocation.validForUpgrade(ticket))) { socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); socket.destroy(); return; }
    if (isAmbientBrowserAuth(ticket.via) && !trustedOrigin(req, authOrigin)) { reportOriginRejection(req); socket.write(`HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(originFailureHint)}\r\n\r\n${originFailureHint}`); socket.destroy(); return; }
    (req as IncomingMessage & { authIdentity?: typeof identity; authTicket?: WsTicket }).authIdentity = identity;
    (req as IncomingMessage & { authTicket?: WsTicket }).authTicket = ticket;
    wss.handleUpgrade(req, socket, head, (ws) => { webSocketRevocation.enroll(ws, ticket); wss.emit("connection", ws, req, url); });
  })().catch(() => socket.destroy());
};
server.on("upgrade", applicationUpgradeListener);

wss.on("connection", async (ws, req, urlParam?: URL) => {
  const wsStart = performance.now();
  const realtimeWs = ws;
  const url = urlParam ?? new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  logWebSocket(url.pathname, "open");
  ws.on("close", () => logWebSocket(url.pathname, "close", performance.now() - wsStart));
  const lastSeq = Number(url.searchParams.get("lastSeq") || 0);
  const latestSeq = realtimeHub.attach(realtimeWs, lastSeq);
  const authenticated = req as IncomingMessage & { authIdentity?: WsTicket["identity"]; authTicket?: WsTicket };
  const identity = authenticated.authIdentity;
  const ticket = authenticated.authTicket;
  const clientId = cleanClientId(url.searchParams.get("clientId") || "");
  connectedClients.attach(realtimeWs, {
    clientId,
    // The same public ids the Security page already lists, so it can group connections under a sign-in or token.
    ...(ticket?.via === "session" && ticket.sessionHash ? { loginId: hashSecret(ticket.sessionHash) } : {}),
    ...(ticket?.via === "token" && identity?.id.startsWith("token:") ? { tokenId: identity.id.slice("token:".length) } : {}),
    userAgent: String(req.headers["user-agent"] || "").slice(0, 200),
  });
  const artifactBridgeSocket = identity ? realtimeHub.bindTarget(realtimeWs, identity.id) : undefined;

  const requestedSessionId = resolveSessionId(url.searchParams.get('sessionId'));
  let helloState: WireSessionState;
  try {
    const current = sessionService.store?.sessionForId(sessionService.landingId);
    if (current && !sessionService.isManaged(requestedSessionId)) {
      const target = await resolveWebSocketHelloSession(requestedSessionId, current, (id) => sessionService.features(id).find(id));
      helloState = currentState(target ?? current);
    } else {
      helloState = await decorateServiceState(await sessionService.open(requestedSessionId), false);
    }
  } catch {
    realtimeWs.close(1011, "Could not open requested session");
    return;
  }
  // The socket can close while resolving a session. Do not recreate a stale lease.
  if (realtimeWs.readyState !== realtimeWs.OPEN) return;
  if (clientId) {
    if (!sessionService.isManaged(helloState.sessionId)) sessionService.store?.acquireViewer(helloState.sessionId, clientId, parseViewerSeq(url.searchParams.get("viewerSeq")));
    bindViewerSocket(clientId, realtimeWs);
  }
  realtimeWs.send(JSON.stringify({
    type: "hello",
    artifactBridgeSocket,
    seq: latestSeq,
    ...helloState,
  }));
});

if (isDev) {
  // Production never loads Vite: the import happens only in explicit dev mode.
  const { createServer: createViteServer } = await import("vite");
  viteDevServer = await createViteServer({
    appType: "spa",
    server: {
      // No listener of its own: every request and HMR upgrade reaches Vite
      // through the authenticated pi-web server above.
      middlewareMode: true,
      hmr: { server: viteHmrServer },
      allowedHosts: viteAllowedHosts(hostPolicy),
    },
  });
  if (!isLoopbackAddress(host) && host !== "localhost") {
    console.warn(`Development mode is listening on ${host}. Vite's dev middleware stays behind pi-web authentication, but prefer HOST=127.0.0.1 with an HTTPS proxy such as Tailscale Serve.`);
  }
}

startEventLoopTelemetry();

extensionHttpServer = server;
server.headersTimeout = 30_000;
server.listen(port, host, () => {
  console.log(`pi-web listening on http://${host}:${port}`);
  console.log(`Workspace: ${piCwd}`);
  console.log(isDev ? "Mode: development (Vite HMR enabled)" : "Mode: production");
  console.log(`Auth policy: ${authKernel.policy}; methods: ${[...authKernel.methods].join(", ") || "none configured"}`);
  if (authMode === "passkey") console.log(`Passkey origin: ${authOrigin}`);
});
