import { randomUUID } from "node:crypto";
import type { InteractionRequestDto } from "../session/views.js";
import { DEFAULT_APPROVAL_TIMEOUT_MS } from "../session/native/dto.js";
import { toInteractionRequest, parseDialogResponse, validDialogResponseEnvelope, type DialogMethod, type DialogPayload, type PendingDialog } from "./dialogInteractions.js";
import { artifactFilterCanMatch, artifactKinds, artifactMatches, normalizeArtifactFilter } from "../shared/artifactMatching.js";
import type { ExtensionUIDialogOptions, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { PiWebArtifactDeriveOptions, PiWebArtifactAction, PiWebArtifactPreview, PiWebContribution, PiWebFabAction, PiWebFooter, PiWebGitTab, PiWebHeaderAction, PiWebPanel, PiWebRegisterSettingsResult, PiWebSettingsRegistration, PiWebStoredSettings, PiWebTitleBarItem, PiWebUi } from "../../src/extensions.js";
import { BAR_ACTION_EFFECTS, normalizeBarActionResult } from "../shared/barActions.js";
import { isTitleBarEffect, normalizeTitleBarItem, type TitleBarEffect, type TitleBarItemShape } from "../shared/titleBarItems.js";
import type { createSettingsStore } from "../settings.js";
import type { AudioCapturePolicy, ValidatedAudioCapture } from "./captureStore.js";
import { MAX_CAPTURE_BYTES, MAX_CAPTURE_SECONDS } from "./captureStore.js";
import { HttpError } from "../shared/httpError.js";
import { normalizeContributionShortcuts } from "../shared/contributionShortcuts.js";
import { runActivityAction } from "./activityAction.js";
import { normalizeToolActionTools, runToolAction, TOOL_ACTION_MARKDOWN_LIMIT } from "./toolAction.js";
import { ExtensionRevisionConflictError, isValidExtensionOwnerId } from "../settings.js";
import { canonicalSchemaKey, defaultSettingsValues, normalizeSettingsPlacement, validateSettingsValues } from "../extensionSettings.js";

const previewRegistrations = new WeakMap<object, string>();
function previewRegistration(source: object) {
  let id = previewRegistrations.get(source);
  if (!id) { id = randomUUID(); previewRegistrations.set(source, id); }
  return id;
}

export interface WebUiBridgeDependencies {
  extensionHttp?: Pick<import("../auth/extensionHttp.js").ExtensionHttpRegistry, "createClient" | "revokeOwner">;
  emit(value: unknown): void;
  invalidateArtifactPreview?(sessionId: string, key?: string): void;
  clientCount(): number;
  withWorkLease<T>(session: any, label: string, operation: () => Promise<T>): Promise<T>;
  createNewSession(cwd: string, previousSessionFile?: string): Promise<any>;
  sessionCwd(session: any): string;
  state(session: any): Record<string, unknown>;
  settingsStore: Pick<ReturnType<typeof createSettingsStore>, 'read' | 'patchExtension'>;
  /** Allowed model tokens ("<provider>:<id>") for `optionsSource: "models"` fields. */
  modelOptions(): Set<string>;
  /** Ask the helper model on behalf of a session's extension. */
  helper?(session: any, request: import("../../src/extensions.js").PiWebHelperRequest): Promise<import("../../src/extensions.js").PiWebHelperAnswer>;
  captureStore?: {
    consume(id: string, owner: { sessionId: string; contributionKey: string; registrationId: string }, policy: AudioCapturePolicy): Promise<ValidatedAudioCapture>;
    releasePath(path: string): Promise<void>;
    releaseOwner?(sessionId: string): Promise<void>;
  };
}

export function createWebUiBridge(deps: WebUiBridgeDependencies) {
const plainExtensionTheme = {
  fg: (_color: string, text: string) => text,
  bg: (_color: string, text: string) => text,
  bold: (text: string) => text,
  italic: (text: string) => text,
  underline: (text: string) => text,
  inverse: (text: string) => text,
  strikethrough: (text: string) => text,
  getFgAnsi: () => "",
  getBgAnsi: () => "",
  getColorMode: () => "truecolor",
  getThinkingBorderColor: () => (text: string) => text,
  getBashModeBorderColor: () => (text: string) => text,
  // pi 1.x theme members. The browser renders plain text, so styling is a
  // no-op and every token resolves to one neutral color.
  style: (text: string) => text,
  appearance: "dark",
  colors: new Proxy({}, { get: (_tokens, token) => typeof token === "string" ? { kind: "rgb", r: 128, g: 128, b: 128 } : undefined }),
};

type PendingInteractionRequest = PendingDialog & {
  resolve: (response: Record<string, unknown>) => void;
  cleanup: () => void;
};
const pendingInteractionRequests = new Map<string, PendingInteractionRequest>();

type WebContribution =
  | { version: 1; key: string; slot: "footer"; kind: "static"; view: PiWebFooter }
  | { version: 1; key: string; slot: "header-action"; kind: "rendered"; source: PiWebHeaderAction }
  | { version: 1; key: string; slot: "title-bar"; kind: "static"; item: TitleBarItemShape; opens?: string; effect?: TitleBarEffect; source: PiWebTitleBarItem }
  | { version: 1; key: string; slot: "artifact-action"; kind: "rendered"; source: PiWebArtifactAction }
  | { version: 1; key: string; slot: "artifact-preview"; kind: "rendered"; source: PiWebArtifactPreview }
  | { version: 1; key: string; slot: "git-tab"; kind: "rendered"; source: PiWebGitTab }
  | { version: 1; key: string; slot: "panel"; kind: "rendered"; source: PiWebPanel }
  | { version: 1; key: string; slot: "system-info"; kind: "rendered"; source: PiWebPanel }
  | { version: 1; key: string; slot: "composer-suggestion"; kind: "rendered"; source: Extract<PiWebContribution, { slot: "composer-suggestion" }> }
  | { version: 1; key: string; slot: "tool-action"; kind: "rendered"; source: Extract<PiWebContribution, { slot: "tool-action" }>; tools: string[] }
  | { version: 1; key: string; slot: "activity-action"; kind: "rendered"; source: Extract<PiWebContribution, { slot: "activity-action" }> }
  | { version: 1; key: string; slot: "fab"; kind: "static"; source: PiWebFabAction }
  | { version: 1; key: string; slot: "composer-input"; kind: "capture"; source: Extract<PiWebContribution, { slot: "composer-input" }>; policy: AudioCapturePolicy; registrationId: string };

/** Canonical per-runtime registry. Legacy surfaces below are wire adapters over it. */
const webContributionStates = new WeakMap<object, Map<string, WebContribution>>();
type ExtensionRuntimeError = { path: string; event: string; error: string; timestamp: string };
const extensionRuntimeErrors = new WeakMap<object, ExtensionRuntimeError[]>();

function recordExtensionRuntimeError(session: object, input: any) {
  const errors = extensionRuntimeErrors.get(session) || [];
  errors.push({
    path: String(input?.extensionPath || input?.path || "unknown extension"),
    event: String(input?.event?.type || input?.eventName || input?.hook || input?.event || "unknown event"),
    error: input?.error instanceof Error ? input.error.message : String(input?.error || input),
    timestamp: new Date().toISOString(),
  });
  if (errors.length > 20) errors.splice(0, errors.length - 20);
  extensionRuntimeErrors.set(session, errors);
}

function contributionId(slot: WebContribution["slot"], key: string) {
  return `${slot}\0${key}`;
}

function contributionState(value: any) {
  const session = value as object;
  let state = webContributionStates.get(session);
  if (!state) {
    state = new Map();
    webContributionStates.set(session, state);
  }
  return state;
}

function contributionsFor<S extends WebContribution["slot"]>(value: any, slot: S) {
  return Array.from(contributionState(value).values()).filter(
    (entry): entry is Extract<WebContribution, { slot: S }> => entry.slot === slot,
  );
}

// Process-global extension-settings schema registry: decoupled from any one
// session. Values live in settingsStore (global). A schema stays registered
// while at least one live session registers it, and every live registrant is
// notified of changes with its own callback.
type SettingsRegistrant = { schema: PiWebSettingsRegistration; sessionId: string };
type RegisteredSettingsSchema = {
  /** Canonical (first) registrant's schema: used for validation + transport. */
  schema: PiWebSettingsRegistration;
  canonicalKey: string;
  registrants: Map<object, SettingsRegistrant>;
  /** Shared so concurrent first registrations migrate exactly once. */
  migration: Promise<{ migrated: boolean; usedBackup: boolean; error?: string }>;
  /** Registrations awaiting migration; the entry must not be dropped under them. */
  pending: number;
  /** Only exposed once migration settled, so nothing validates mid-migration. */
  ready: boolean;
  migrationError?: string;
};
const activeSettingsSchemas = new Map<string, RegisteredSettingsSchema>();
// Sessions that shut down; a registration awaiting migration must not complete.
const disposedSettingsSessions = new WeakSet<object>();

const settingsFieldTypes = new Set(["toggle", "text", "textarea", "number", "select", "list"]);
const settingsFieldKeyPattern = /^[A-Za-z0-9_]{1,64}$/;

/** Structural validation of a contributed descriptor, before anything is reserved. */
function settingsSchemaProblem(schema: PiWebSettingsRegistration, depth = 0, fields = schema?.fields): string | undefined {
  if (depth === 0) {
    if (!schema || typeof schema !== "object") return "schema must be an object";
    if (!isValidExtensionOwnerId(schema.id)) return `settings id "${String(schema.id)}" must be namespaced as <extension>.<schema>`;
    if (typeof schema.title !== "string" || !schema.title.trim()) return "schema.title is required";
    if (!Number.isInteger(schema.schemaVersion) || schema.schemaVersion < 1) return "schema.schemaVersion must be a positive integer";
  }
  if (depth > 2) return "schema nesting is too deep";
  if (!Array.isArray(fields) || fields.length === 0) return "schema.fields must be a non-empty array";
  if (fields.length > 64) return "schema.fields has too many entries (max 64)";
  const keys = new Set<string>();
  for (const field of fields) {
    if (!field || typeof field !== "object") return "each field must be an object";
    if (!settingsFieldKeyPattern.test(String(field.key))) return `invalid field key "${String(field.key)}"`;
    if (keys.has(field.key)) return `duplicate field key "${field.key}"`;
    keys.add(field.key);
    if (!settingsFieldTypes.has(String(field.type))) return `unsupported field type "${String(field.type)}" on "${field.key}"`;
    if (typeof field.label !== "string" || !field.label.trim()) return `field "${field.key}" needs a label`;
    if (field.type === "list") {
      if (depth > 0) return `field "${field.key}": nested list fields are not supported`;
      const nested = settingsSchemaProblem(schema, depth + 1, field.itemFields);
      if (nested) return nested;
    }
    if (field.optionsFromField !== undefined) {
      const [listKey, itemKey] = String(field.optionsFromField).split(".");
      if (!listKey || !itemKey) return `field "${field.key}" has a malformed optionsFromField`;
    }
  }
  return undefined;
}

function serializableSettingsSchema(entry: RegisteredSettingsSchema) {
  const { migrate: _migrate, onChange: _onChange, ...rest } = entry.schema;
  return entry.migrationError ? { ...rest, migrationError: entry.migrationError } : rest;
}

function activeSettingsSchemaList() {
  return Array.from(activeSettingsSchemas.values())
    .filter((entry) => entry.ready && entry.registrants.size > 0)
    .map(serializableSettingsSchema);
}

function settingsSchemaListKey() {
  return JSON.stringify(activeSettingsSchemaList());
}

function broadcastSettingsSchemasIfChanged(previousKey: string) {
  const webSettingsSchemas = activeSettingsSchemaList();
  if (JSON.stringify(webSettingsSchemas) === previousKey) return;
  deps.emit({ type: "web_settings_schemas_changed", webSettingsSchemas });
}

/**
 * Migrate stored values for one owner. NEVER rejects: a store failure resolves
 * with an `error` instead, because this promise is shared by every concurrent
 * registration of the id — a rejection would poison the id until restart.
 */
async function migrateStoredSettings(
  schema: PiWebSettingsRegistration,
): Promise<{ migrated: boolean; usedBackup: boolean; error?: string }> {
  const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));
  try {
    const settings = await deps.settingsStore.read();
    const stored = settings.extensions?.[schema.id];
    if (!stored || stored.schemaVersion >= schema.schemaVersion) {
      return { migrated: false, usedBackup: false };
    }
    const backup = { schemaVersion: stored.schemaVersion, values: stored.values };
    const defaults = defaultSettingsValues(schema);
    if (typeof schema.migrate === "function") {
      let migratedValues: Record<string, unknown> | undefined;
      let migrateError: string | undefined;
      try {
        migratedValues = await schema.migrate(stored.values, stored.schemaVersion);
      } catch (error) {
        migrateError = describe(error);
      }
      if (migrateError === undefined && migratedValues !== undefined) {
        const { values, errors } = validateSettingsValues(schema, migratedValues, { modelOptions: deps.modelOptions() });
        if (errors.length === 0) {
          await deps.settingsStore.patchExtension(schema.id, values, {
            schemaVersion: schema.schemaVersion,
            expectedRevision: stored.revision,
            backup,
          });
          return { migrated: true, usedBackup: false };
        }
        migrateError = `migration produced invalid values (${errors.length})`;
      }
      await deps.settingsStore.patchExtension(schema.id, defaults, {
        schemaVersion: schema.schemaVersion,
        expectedRevision: stored.revision,
        backup,
      });
      return { migrated: false, usedBackup: true, error: migrateError };
    }
    // No migrate() provided: reset to defaults, keep a one-slot backup.
    await deps.settingsStore.patchExtension(schema.id, defaults, {
      schemaVersion: schema.schemaVersion,
      expectedRevision: stored.revision,
      backup,
    });
    return { migrated: false, usedBackup: true };
  } catch (error) {
    const message = describe(error);
    if (error instanceof ExtensionRevisionConflictError) {
      return {
        migrated: false,
        usedBackup: false,
        error: `migration skipped because settings changed concurrently: ${message}`,
      };
    }
    return { migrated: false, usedBackup: false, error: message };
  }
}

async function registerSessionSettings(
  value: any,
  schema: PiWebSettingsRegistration,
): Promise<PiWebRegisterSettingsResult> {
  const problem = settingsSchemaProblem(schema);
  if (problem) {
    console.warn(`pi-web: rejected settings registration: ${problem}`);
    return { registered: false, migrated: false, usedBackup: false, error: problem };
  }
  const placement = normalizeSettingsPlacement(schema.placement);
  if (schema.placement !== undefined && !placement) {
    console.warn(`pi-web: settings "${schema.id}" has an invalid or unknown placement page "${String(schema.placement?.page)}"; using its own Preferences entry.`);
  }
  // Canonical identity and transport use the same normalized descriptor.
  schema = { ...schema, placement };
  const id = schema.id;
  const canonical = canonicalSchemaKey(schema);
  const session = value as object;

  // Reserve the id SYNCHRONOUSLY (before any await) so concurrent first
  // registrations cannot both migrate or both claim the id.
  let entry = activeSettingsSchemas.get(id);
  if (entry && entry.canonicalKey !== canonical) {
    const error = `settings id "${id}" is already registered with a different schema`;
    console.warn(`pi-web: ${error}; rejecting new registration.`);
    return { registered: false, migrated: false, usedBackup: false, error };
  }
  if (!entry) {
    entry = {
      schema,
      canonicalKey: canonical,
      registrants: new Map(),
      migration: migrateStoredSettings(schema),
      pending: 0,
      ready: false,
    };
    activeSettingsSchemas.set(id, entry);
  }

  let result: { migrated: boolean; usedBackup: boolean; error?: string };
  while (true) {
    // Count ourselves as in-flight BEFORE awaiting, so releasing the last
    // registrant cannot drop this entry while this registration can still use it.
    entry.pending += 1;
    try {
      result = await entry.migration;
    } catch (error) {
      // migrateStoredSettings is written not to reject; treat a rejection as a
      // failed registration and release the reservation so the id stays usable.
      const message = error instanceof Error ? error.message : String(error);
      entry.pending -= 1;
      if (entry.registrants.size === 0 && entry.pending === 0 && activeSettingsSchemas.get(id) === entry) {
        activeSettingsSchemas.delete(id);
      }
      return { registered: false, migrated: false, usedBackup: false, error: message };
    }
    entry.pending -= 1;
    entry.ready = true;
    if (result.error) {
      entry.migrationError = result.error;
      console.warn(`pi-web: settings migration for "${id}" did not complete: ${result.error}`);
    }

    // The session may have shut down while migration was in flight; never
    // register a dead session (and drop a reservation nobody else is claiming).
    if (disposedSettingsSessions.has(session)) {
      if (entry.registrants.size === 0 && entry.pending === 0 && activeSettingsSchemas.get(id) === entry) {
        activeSettingsSchemas.delete(id);
      }
      return { registered: false, migrated: result.migrated, usedBackup: result.usedBackup, error: "session shut down during registration" };
    }

    const current = activeSettingsSchemas.get(id);
    if (!current) {
      // The id is still unclaimed, so this completed reservation may publish.
      activeSettingsSchemas.set(id, entry);
      break;
    }
    if (current === entry) break;
    if (current.canonicalKey !== canonical) {
      const error = `settings id "${id}" is now registered with a different schema`;
      console.warn(`pi-web: ${error}; rejecting registration completed against a stale reservation.`);
      return { registered: false, migrated: result.migrated, usedBackup: result.usedBackup, error };
    }

    // Another equivalent entry became canonical while this migration awaited.
    // Join it (and await its shared migration) instead of overwriting it.
    entry = current;
  }

  const previousSchemaList = settingsSchemaListKey();
  entry.registrants.set(session, { schema, sessionId: String(value?.sessionId || "") });
  broadcastSettingsSchemasIfChanged(previousSchemaList);
  return { registered: true, migrated: result.migrated, usedBackup: result.usedBackup, error: result.error };
}

/** Notify every live registrant, each with its own callback and session id. */
function notifySettingsChanged(id: string, values: Record<string, unknown>) {
  const entry = activeSettingsSchemas.get(id);
  if (!entry) return;
  for (const registrant of entry.registrants.values()) {
    try {
      registrant.schema.onChange?.(values, { sessionId: registrant.sessionId });
    } catch (error) {
      console.warn(`pi-web: settings onChange for "${id}" threw:`, error);
    }
  }
}

function releaseSessionSettings(value: any) {
  const session = value as object;
  disposedSettingsSessions.add(session);
  deps.invalidateArtifactPreview?.(value.sessionId);
  deps.extensionHttp?.revokeOwner(session);
  if (value?.sessionId) void deps.captureStore?.releaseOwner?.(String(value.sessionId));
  const previousSchemaList = settingsSchemaListKey();
  for (const [id, entry] of activeSettingsSchemas) {
    if (!entry.registrants.delete(session)) continue;
    if (entry.registrants.size === 0 && entry.pending === 0) activeSettingsSchemas.delete(id);
  }
  broadcastSettingsSchemasIfChanged(previousSchemaList);
}

async function getExtensionSettings(id: string): Promise<PiWebStoredSettings> {
  const settings = await deps.settingsStore.read();
  const stored = settings.extensions?.[id];
  if (stored) return { schemaVersion: stored.schemaVersion, values: stored.values };
  const entry = activeSettingsSchemas.get(id);
  if (entry) return { schemaVersion: entry.schema.schemaVersion, values: defaultSettingsValues(entry.schema) };
  return { schemaVersion: 0, values: {} };
}

function cleanContributionKey(value: unknown) {
  if (typeof value !== "string") return undefined;
  const cleaned = value.trim().slice(0, 80).replace(/[^a-zA-Z0-9_.:-]/g, "-");
  return cleaned || undefined;
}

function cleanHeaderActionText(value: unknown, maxLength = 200) {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  return cleaned ? cleaned.slice(0, maxLength) : undefined;
}

function cleanFooterText(value: unknown, maxLength = 2_000) {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trimEnd();
  return cleaned ? cleaned.slice(0, maxLength) : undefined;
}

function normalizeTextLines(value: unknown) {
  const rawLines = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  const lines = rawLines.slice(0, 8).map((line) => cleanFooterText(line)).filter((line): line is string => Boolean(line));
  return lines.length ? { kind: "text" as const, lines } : undefined;
}

function normalizePiWebFooter(value: unknown): PiWebFooter | undefined {
  if (typeof value === "string" || Array.isArray(value)) return normalizeTextLines(value);
  if (!value || typeof value !== "object") return undefined;
  const footer = value as Record<string, unknown>;
  if (footer.kind === "text") return normalizeTextLines(footer.lines);
  if (footer.kind === "html") {
    const html = cleanFooterText(footer.html, contributionPolicies.footer.viewBudget);
    return html ? { kind: "html", html } : undefined;
  }
  return undefined;
}

const cleanIcon = (value: unknown) => cleanHeaderActionText(value, 80);

function normalizeAudioMimeTypes(value: unknown): string[] {
  if (!Array.isArray(value)) throw new TypeError("capture.mimeTypes must be a non-empty array");
  if (value.length === 0 || value.length > 20) throw new TypeError("capture.mimeTypes must contain between 1 and 20 entries");
  const normalized = value.map((item) => {
    const mime = typeof item === "string" ? item.split(";", 1)[0]?.trim().toLowerCase() : "";
    const subtype = mime.startsWith("audio/") ? mime.slice("audio/".length) : "";
    // RFC 6838 restricted-name: an alphanumeric first character followed by
    // at most 126 alphanumeric or !#$&-^_.+ characters. The final character
    // is not separately restricted by the ABNF.
    if (!subtype || subtype.length > 127 || !/^[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(subtype)) {
      throw new TypeError("capture.mimeTypes entries must be valid audio MIME types");
    }
    return mime;
  });
  return [...new Set(normalized)];
}

function normalizeAudioCapturePolicy(value: unknown): AudioCapturePolicy {
  if (!value || typeof value !== "object" || (value as Record<string, unknown>).media !== "audio") {
    throw new TypeError("Composer capture contribution requires capture.media=audio");
  }
  const capture = value as Record<string, unknown>;
  const maxSeconds = capture.maxSeconds === undefined ? MAX_CAPTURE_SECONDS : Number(capture.maxSeconds);
  const maxBytes = capture.maxBytes === undefined ? MAX_CAPTURE_BYTES : Number(capture.maxBytes);
  if (!Number.isFinite(maxSeconds) || maxSeconds < 1) throw new TypeError("capture.maxSeconds must be positive");
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError("capture.maxBytes must be a positive integer");
  const mimeTypes = Object.prototype.hasOwnProperty.call(capture, "mimeTypes")
    ? normalizeAudioMimeTypes(capture.mimeTypes)
    : undefined;
  return { media: "audio", maxSeconds: Math.min(maxSeconds, MAX_CAPTURE_SECONDS), maxBytes: Math.min(maxBytes, MAX_CAPTURE_BYTES), ...(mimeTypes ? { mimeTypes } : {}) };
}

// `allowedKinds`, budgets, and field limits are executable guards. `viewFields`
// and `effects` document each slot's output contract; the slot-specific
// sanitizers below enforce those structural shapes.
const contributionPolicies = {
  footer: {
    allowedKinds: ["static"], viewFields: ["view"], viewBudget: 20_000,
    descriptor: (entry: Extract<WebContribution, { slot: "footer" }>) => ({ view: entry.view }),
  },
  "title-bar": {
    allowedKinds: ["static"], viewFields: ["view", "markdown", "menu", "html"], effects: BAR_ACTION_EFFECTS, viewBudget: 200_000, maxFields: 128,
    descriptor: (entry: Extract<WebContribution, { slot: "title-bar" }>) => ({
      // The normalized shape replaces the raw title and icon published for every slot.
      ...entry.item,
      ...(entry.opens ? { opens: entry.opens } : {}),
      ...(entry.effect ? { effect: entry.effect } : {}),
      invokes: typeof entry.source.invoke === "function",
    }),
  },
  "header-action": {
    allowedKinds: ["rendered"], viewFields: ["markdown", "menu", "html"], effects: BAR_ACTION_EFFECTS, viewBudget: 200_000, maxFields: 128,
    descriptor: (_entry: Extract<WebContribution, { slot: "header-action" }>) => ({}),
  },
  "artifact-action": {
    allowedKinds: ["rendered"], viewFields: ["markdown", "message", "download"], viewBudget: 200_000,
    descriptor: (entry: Extract<WebContribution, { slot: "artifact-action" }>) => ({ match: normalizeArtifactFilter(entry.source) }),
  },
  "artifact-preview": {
    allowedKinds: ["rendered"], viewFields: ["html"], viewBudget: 1_000_000,
    descriptor: (entry: Extract<WebContribution, { slot: "artifact-preview" }>) => ({ match: normalizeArtifactFilter(entry.source) }),
  },
  "git-tab": {
    allowedKinds: ["rendered"], viewFields: ["html", "composerContext"], viewBudget: 500_000,
    descriptor: (_entry: Extract<WebContribution, { slot: "git-tab" }>) => ({}),
  },
  panel: {
    allowedKinds: ["rendered"], viewFields: ["html"], viewBudget: 500_000, maxFields: 128,
    descriptor: (_entry: Extract<WebContribution, { slot: "panel" }>) => ({}),
  },
  "system-info": {
    allowedKinds: ["rendered"], viewFields: ["html"], viewBudget: 500_000,
    descriptor: (_entry: Extract<WebContribution, { slot: "system-info" }>) => ({}),
  },
  fab: {
    allowedKinds: ["static"], viewFields: [], viewBudget: 0,
    descriptor: (entry: Extract<WebContribution, { slot: "fab" }>) => ({ opens: cleanContributionKey(entry.source.opens) }),
  },
  "composer-suggestion": {
    allowedKinds: ["rendered"], viewFields: ["suggestions"], viewBudget: 8_000,
    descriptor: (_entry: Extract<WebContribution, { slot: "composer-suggestion" }>) => ({}),
  },
  "tool-action": {
    allowedKinds: ["rendered"], viewFields: ["markdown", "annotations"], viewBudget: TOOL_ACTION_MARKDOWN_LIMIT,
    // An empty list means every tool, so it is left out of the descriptor.
    descriptor: (entry: Extract<WebContribution, { slot: "tool-action" }>) => (entry.tools.length ? { match: { tools: entry.tools } } : {}),
  },
  "activity-action": {
    allowedKinds: ["rendered"], viewFields: ["markdown", "annotations"], viewBudget: TOOL_ACTION_MARKDOWN_LIMIT,
    descriptor: (_entry: Extract<WebContribution, { slot: "activity-action" }>) => ({}),
  },
  "composer-input": {
    allowedKinds: ["capture"], viewFields: [], effects: ["insert-composer-text"], viewBudget: 100_000,
    descriptor: (entry: Extract<WebContribution, { slot: "composer-input" }>) => ({ capture: { ...entry.policy, registrationId: entry.registrationId } }),
  },
} as const;

type ContributionSlot = keyof typeof contributionPolicies;

const webCapabilities = Object.freeze({
  apiVersion: 1 as const,
  slots: Object.freeze(Object.keys(contributionPolicies)),
  kinds: Object.freeze([...new Set(Object.values(contributionPolicies).flatMap((policy) => [...policy.allowedKinds]))]),
  effects: Object.freeze([...new Set(Object.values(contributionPolicies).flatMap((policy) => "effects" in policy ? [...policy.effects] : []))]),
});

function webContributionEntries(value: any) {
  return Array.from(contributionState(value).values()).flatMap((entry) => {
    const source = "source" in entry ? entry.source : undefined;
    // Older clients interpret [] as a wildcard; do not publish impossible filters.
    // Direct invocations still pass through the same canonical matcher.
    if ((entry.slot === "artifact-action" || entry.slot === "artifact-preview") && !artifactFilterCanMatch(entry.source)) return [];
    const descriptor = contributionPolicies[entry.slot].descriptor(entry as never);
    if (entry.slot === "fab" && !(descriptor as { opens?: string }).opens) return [];
    // Validated when the contribution was registered; only these slots have an action a key can run.
    const shortcuts = entry.slot === "panel" || entry.slot === "composer-input"
      ? normalizeContributionShortcuts((entry.source as { shortcut?: unknown }).shortcut) : [];
    return [{
      version: entry.version,
      key: entry.key,
      slot: entry.slot,
      kind: entry.kind,
      ...(source && "title" in source ? { title: cleanHeaderActionText(source.title) || entry.key } : {}),
      ...(source && "label" in source ? { label: cleanHeaderActionText(source.label, 80) } : {}),
      ...(entry.slot !== "composer-suggestion" && source && "icon" in source ? { icon: cleanIcon(source.icon) } : {}),
      ...descriptor,
      ...(shortcuts.length ? { shortcuts } : {}),
    }];
  });
}

function broadcastContributions(value: any) {
  const webContributions = webContributionEntries(value);
  deps.emit({ type: "web_contributions_changed", sessionId: value.sessionId, sessionFile: value.sessionFile, webContributions });
  return webContributions;
}

function setContribution(
  value: any,
  slot: ContributionSlot,
  keyValue: unknown,
  create: (key: string) => WebContribution | undefined,
) {
  const key = cleanContributionKey(keyValue);
  if (!key) return;
  const contribution = create(key);
  const id = contributionId(slot, key);
  if (slot === "artifact-preview") deps.invalidateArtifactPreview?.(value.sessionId, key);
  if (contribution) contributionState(value).set(id, contribution);
  else contributionState(value).delete(id);
  broadcastContributions(value);
}

function normalizedPublicContribution(key: string, spec: PiWebContribution): WebContribution {
  if (!spec || typeof spec !== "object") throw new TypeError("Contribution must be an object");
  const delivery = spec as PiWebContribution & { view?: unknown; render?: unknown; entry?: unknown };
  const deliveryFields = [delivery.view !== undefined, delivery.render !== undefined, delivery.entry !== undefined].filter(Boolean).length;
  if (delivery.entry !== undefined) throw new TypeError("Webview contributions are not supported yet");
  const expectedDeliveryFields = spec.slot === "fab" || spec.slot === "composer-input" ? 0 : 1;
  // A title bar button is an icon with no view; its own checks say what is missing.
  const viewIsOptional = spec.slot === "title-bar" && delivery.render === undefined;
  if (deliveryFields !== expectedDeliveryFields && !(viewIsOptional && deliveryFields === 0)) throw new TypeError("Contribution has conflicting or missing delivery fields");
  const policy = contributionPolicies[spec.slot as ContributionSlot];
  if (!policy || !(policy.allowedKinds as readonly string[]).includes(spec.kind)) {
    throw new TypeError(`Unsupported contribution slot/kind: ${String(spec.slot)}/${String(spec.kind)}`);
  }
  if (spec.slot === "footer" && spec.kind === "static") {
    const view = normalizePiWebFooter(spec.view);
    if (!view) throw new TypeError("Footer contribution requires a valid view");
    return { version: 1, key, slot: "footer", kind: "static", view };
  }
  if (spec.slot === "title-bar" && spec.kind === "static") {
    const item = normalizeTitleBarItem(spec);
    const opens = spec.opens === undefined ? undefined : cleanContributionKey(spec.opens);
    if (spec.opens !== undefined && !opens) throw new TypeError("Title bar contribution has an invalid panel key in opens");
    if (spec.invoke !== undefined && typeof spec.invoke !== "function") throw new TypeError("Title bar contribution invoke must be a function");
    if (spec.effect !== undefined && !isTitleBarEffect(spec.effect)) throw new TypeError("Title bar contribution has an unsupported effect");
    const effect = spec.effect ? { type: spec.effect.type } : undefined;
    return { version: 1, key, slot: "title-bar", kind: "static", item, ...(opens ? { opens } : {}), ...(effect ? { effect } : {}), source: spec };
  }
  if (spec.slot === "fab" && spec.kind === "static") {
    if (!cleanContributionKey(spec.opens)) throw new TypeError("FAB contribution requires a valid panel key in opens");
    return { version: 1, key, slot: "fab", kind: "static", source: spec };
  }
  // Reject an unusable key when it is declared, not each time the contribution is published.
  if (spec.slot === "panel" || spec.slot === "composer-input") normalizeContributionShortcuts((spec as { shortcut?: unknown }).shortcut);
  if (spec.slot === "composer-input" && spec.kind === "capture" && typeof spec.invoke === "function") {
    return { version: 1, key, slot: "composer-input", kind: "capture", source: spec, policy: normalizeAudioCapturePolicy(spec.capture), registrationId: randomUUID() };
  }
  if (spec.slot === "composer-suggestion" && spec.kind === "rendered" && typeof spec.render === "function") {
    return { version: 1, key, slot: "composer-suggestion", kind: "rendered", source: spec };
  }
  if (spec.slot === "tool-action" && spec.kind === "rendered" && typeof spec.render === "function") {
    if (!cleanHeaderActionText(spec.title)) throw new TypeError("Tool action requires a title");
    return { version: 1, key, slot: "tool-action", kind: "rendered", source: spec, tools: normalizeToolActionTools(spec.match) };
  }
  if (spec.slot === "activity-action" && spec.kind === "rendered" && typeof spec.render === "function") {
    if (!cleanHeaderActionText(spec.title)) throw new TypeError("Activity action requires a title");
    return { version: 1, key, slot: "activity-action", kind: "rendered", source: spec };
  }
  if ((spec.slot === "header-action" || spec.slot === "artifact-action" || spec.slot === "artifact-preview" || spec.slot === "git-tab" || spec.slot === "panel" || spec.slot === "system-info")
    && spec.kind === "rendered" && typeof spec.render === "function") {
    if (spec.slot === "header-action") return {
      version: 1, key, slot: spec.slot, kind: "rendered",
      source: { ...spec, invoke: (event) => spec.render(event) },
    };
    if (spec.slot === "artifact-action") return {
      version: 1, key, slot: spec.slot, kind: "rendered",
      source: { ...spec, kinds: spec.match?.kinds, extensions: spec.match?.extensions, invoke: (artifact) => spec.render({ context: artifact }) },
    };
    if (spec.slot === "artifact-preview") return {
      version: 1, key, slot: spec.slot, kind: "rendered",
      source: { ...spec, kinds: spec.match?.kinds, extensions: spec.match?.extensions, render: (artifact) => spec.render({ context: artifact }) },
    };
    if (spec.slot === "git-tab") return {
      version: 1, key, slot: spec.slot, kind: "rendered",
      source: { ...spec, render: (event) => spec.render({ action: event?.action, payload: event?.payload, context: event?.repo }) },
    };
    if (spec.slot === "system-info") return {
      version: 1, key, slot: spec.slot, kind: "rendered",
      source: { ...spec, render: (event) => spec.render({ action: event?.action, payload: event?.payload, fields: event?.fields }) } as PiWebPanel,
    };
    return {
      version: 1, key, slot: spec.slot, kind: "rendered",
      source: { ...spec, render: spec.render } as PiWebPanel,
    };
  }
  throw new TypeError(`Unsupported contribution slot/kind: ${String((spec as any).slot)}/${String((spec as any).kind)}`);
}

function createPiWebUi(value: any): PiWebUi {
  const contributeForSlot = (keyValue: unknown, slot: ContributionSlot, spec: PiWebContribution | undefined) => {
    setContribution(value, slot, keyValue, (key) => spec ? normalizedPublicContribution(key, spec) : undefined);
  };
  return {
    capabilities: webCapabilities,
    ...(deps.helper ? { helper: { complete: (request: import("../../src/extensions.js").PiWebHelperRequest) => deps.helper!(value, request) } } : {}),
    ...(deps.extensionHttp ? { createApiClient: (options: import("../../src/extensionHttp.js").PiWebHttpClientOptions) => {
      const runtime = value.extensionRunner;
      return deps.extensionHttp!.createClient(value, value.sessionId,
        () => !disposedSettingsSessions.has(value) && value.extensionRunner === runtime, options);
    } } : {}),
    contribute(keyValue, spec) {
      const key = cleanContributionKey(keyValue);
      if (!key) throw new TypeError("Contribution key is required");
      if (!spec) {
        deps.invalidateArtifactPreview?.(value.sessionId, key);
        for (const slot of Object.keys(contributionPolicies) as ContributionSlot[]) contributionState(value).delete(contributionId(slot, key));
        broadcastContributions(value);
        return;
      }
      const contribution = normalizedPublicContribution(key, spec);
      deps.invalidateArtifactPreview?.(value.sessionId, key);
      for (const slot of Object.keys(contributionPolicies) as ContributionSlot[]) contributionState(value).delete(contributionId(slot, key));
      contributionState(value).set(contributionId(contribution.slot, key), contribution);
      broadcastContributions(value);
    },
    update(keyValue) {
      const key = cleanContributionKey(keyValue);
      if (!key || !Array.from(contributionState(value).values()).some((entry) => entry.key === key)) return;
      deps.emit({ type: "web_contribution_updated", sessionId: value.sessionId, sessionFile: value.sessionFile, key });
    },
    setFooter: (key, footer) => contributeForSlot(key, "footer", footer === undefined ? undefined : { slot: "footer", kind: "static", view: footer }),
    setHeaderAction: (key, action) => contributeForSlot(key, "header-action", action === undefined ? undefined : { slot: "header-action", kind: "rendered", ...action, render: async (event) => await action.invoke(event) || {} }),
    setArtifactAction: (key, action) => contributeForSlot(key, "artifact-action", action === undefined ? undefined : { slot: "artifact-action", kind: "rendered", title: action.title, label: action.label, match: { kinds: action.kinds, extensions: action.extensions }, render: (event) => action.invoke(event?.context as any) }),
    setArtifactPreview: (key, preview) => contributeForSlot(key, "artifact-preview", preview === undefined ? undefined : { slot: "artifact-preview", kind: "rendered", title: preview.title, label: preview.label, match: { kinds: preview.kinds, extensions: preview.extensions }, derive: preview.derive, connect: preview.connect, render: (event) => preview.render(event?.context as any) }),
    setGitTab: (key, tab) => contributeForSlot(key, "git-tab", tab === undefined ? undefined : { slot: "git-tab", kind: "rendered", title: tab.title, label: tab.label, render: (event) => tab.render({ action: event?.action, payload: event?.payload, repo: event?.context }) }),
    setPanel: (key, panel) => contributeForSlot(key, "panel", panel === undefined ? undefined : { slot: "panel", kind: "rendered", ...panel }),
    setSystemInfo: (key, panel) => contributeForSlot(key, "system-info", panel === undefined ? undefined : { slot: "system-info", kind: "rendered", ...panel }),
    setFabAction: (key, action) => contributeForSlot(key, "fab", action === undefined ? undefined : { slot: "fab", kind: "static", ...action }),
    async registerSettings(schema) { return registerSessionSettings(value, schema); },
    async getSettings(id) { return getExtensionSettings(id); },
    reportSettlementDependencies(dependencies) {
      const parentId = String(value?.sessionId || "").trim();
      if (!parentId) return;
      const childIds = Array.from(new Set(
        (Array.isArray(dependencies?.sessionIds) ? dependencies.sessionIds : [])
          .map((id) => typeof id === "string" ? id.trim() : "")
          .filter((id) => id && id !== parentId),
      ));
      deps.emit({ type: "settlement_dependencies", sessionId: parentId, childIds });
    },
  };
}

function broadcastInteractionRequest(value: any, method: string, payload: Record<string, unknown>) {
  const id = randomUUID();
  deps.emit({
    type: "interaction_effect",
    id,
    source: "extension",
    kind: method,
    payload,
    sessionId: value.sessionId,
    sessionFile: value.sessionFile,
  });
  return id;
}

function requestInteraction<T>(
  value: any,
  method: DialogMethod,
  payload: DialogPayload,
  opts: ExtensionUIDialogOptions | undefined,
  defaultValue: T,
  parse: (response: Record<string, unknown>) => T,
): Promise<T> {
  if (opts?.signal?.aborted || deps.clientCount() === 0 || (opts?.blockedKind === "permission" && method !== "select" && method !== "confirm")) return Promise.resolve(defaultValue);

  return deps.withWorkLease(value, `extension-interaction:${method}`, () => new Promise<T>((resolvePromise) => {
    const id = randomUUID();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const approval = method === "confirm" || (method === "select" && opts?.blockedKind === "permission");
    const timeoutMs = opts?.timeout ?? (approval ? DEFAULT_APPROVAL_TIMEOUT_MS : 120_000);
    const request = toInteractionRequest(method, payload, opts, {
      id, sessionId: value.sessionId, sessionFile: value.sessionFile,
      timeout: timeoutMs, expiresAt: new Date(Date.now() + timeoutMs).toISOString(),
    });
    let settled = false;

    const cleanup = () => {
      if (timeoutId) clearTimeout(timeoutId);
      opts?.signal?.removeEventListener("abort", onAbort);
      pendingInteractionRequests.delete(id);
    };
    const finish = (result: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      deps.emit({ type: "interactions_changed", sessionId: value.sessionId });
      resolvePromise(result);
    };
    const onAbort = () => finish(defaultValue);

    opts?.signal?.addEventListener("abort", onAbort, { once: true });
    timeoutId = setTimeout(() => finish(defaultValue), timeoutMs);
    timeoutId.unref?.();

    pendingInteractionRequests.set(id, {
      request, method, payload,
      cleanup,
      resolve: (response) => finish(parse(response)),
    });

    deps.emit({
      type: "interaction_request",
      id,
      source: "extension",
      kind: method,
      payload,
      sessionId: value.sessionId,
      sessionFile: value.sessionFile,
      timeout: timeoutMs,
    });
  }));
}

function createWebExtensionUiContext(value: any): ExtensionUIContext & { web: PiWebUi } {
  return {
    web: createPiWebUi(value),
    select: (title, options, opts) => requestInteraction(
      value,
      "select",
      { title, options },
      opts,
      undefined,
      (response) => response.cancelled ? undefined : typeof response.value === "string" ? response.value : undefined,
    ),
    confirm: (title, message, opts) => requestInteraction(
      value,
      "confirm",
      { title, message },
      opts,
      false,
      (response) => response.cancelled ? false : Boolean(response.confirmed),
    ),
    input: (title, placeholder, opts) => requestInteraction(
      value,
      "input",
      { title, placeholder },
      opts,
      undefined,
      (response) => response.cancelled ? undefined : typeof response.value === "string" ? response.value : undefined,
    ),
    notify(message, type = "info") {
      broadcastInteractionRequest(value, "notify", { message, notifyType: type });
    },
    onTerminalInput: () => () => undefined,
    setStatus(key, text) {
      broadcastInteractionRequest(value, "setStatus", { statusKey: key, statusText: text });
    },
    setWorkingMessage: () => undefined,
    setWorkingVisible: () => undefined,
    setWorkingIndicator: () => undefined,
    setHiddenThinkingLabel: () => undefined,
    setWidget(key, content, options) {
      if (content === undefined || Array.isArray(content)) {
        broadcastInteractionRequest(value, "setWidget", { widgetKey: key, widgetLines: content, widgetPlacement: options?.placement });
      }
    },
    setFooter: () => undefined,
    setHeader: () => undefined,
    setTitle(title) {
      broadcastInteractionRequest(value, "setTitle", { title });
    },
    async custom() {
      return undefined as never;
    },
    pasteToEditor(text) {
      this.setEditorText(text);
    },
    setEditorText(text) {
      broadcastInteractionRequest(value, "set_editor_text", { text });
    },
    getEditorText: () => "",
    editor: (title, prefill) => requestInteraction(
      value,
      "editor",
      { title, prefill },
      undefined,
      undefined,
      (response) => response.cancelled ? undefined : typeof response.value === "string" ? response.value : undefined,
    ),
    addAutocompleteProvider: () => undefined,
    setEditorComponent: () => undefined,
    getEditorComponent: () => undefined,
    theme: plainExtensionTheme as any,
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false, error: "Theme switching is not supported in pi-web yet" }),
    getToolsExpanded: () => false,
    setToolsExpanded: () => undefined,
  };
}

async function bindWebExtensions(value: any) {
  if (typeof value.bindExtensions !== "function") return;
  await value.bindExtensions({
    uiContext: createWebExtensionUiContext(value),
    commandContextActions: {
      waitForIdle: () => value.agent.waitForIdle(),
      newSession: async () => {
        const newSession = await deps.createNewSession(deps.sessionCwd(value), value.sessionFile);
        const state = deps.state(newSession);
        deps.emit({ type: "state_changed", ...state });
        return { cancelled: false };
      },
      fork: async () => {
        throw new Error("Extension-initiated fork is not supported in pi-web yet.");
      },
      navigateTree: async (targetId: string, options: any) => {
        const result = await value.navigateTree(targetId, options);
        return { cancelled: Boolean(result?.cancelled) };
      },
      switchSession: async () => {
        throw new Error("Extension-initiated session switching is not supported in pi-web yet.");
      },
      reload: async () => {
        await value.reload?.();
      },
    },
    shutdownHandler: () => {
      deps.emit({ type: "server_error", sessionId: value.sessionId, sessionFile: value.sessionFile, error: "An extension requested shutdown; pi-web ignored the request." });
    },
    onError: (error: any) => {
      recordExtensionRuntimeError(value, error);
      deps.emit({ type: "server_error", sessionId: value.sessionId, sessionFile: value.sessionFile, error: `Extension error (${error.extensionPath}): ${error.error}` });
    },
  });
}


  function renderedContribution<S extends "header-action" | "artifact-action" | "artifact-preview" | "git-tab" | "panel" | "system-info">(value: any, slot: S, keyValue: unknown) {
    const key = cleanContributionKey(keyValue);
    if (!key) throw new Error("key is required");
    const contribution = contributionState(value).get(contributionId(slot, key));
    return { key, contribution: contribution?.slot === slot ? contribution as Extract<WebContribution, { slot: S }> : undefined };
  }

  /** Form fields a browser sent with an action: bounded in number, name and length. */
  function cleanEventFields(value: unknown, maxFields: number) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const cleanFieldValue = (field: string) => field
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
      .slice(0, 100_000);
    return Object.entries(value as Record<string, unknown>).slice(0, maxFields).reduce<Record<string, string | string[]>>((cleaned, [name, field]) => {
      const cleanName = cleanHeaderActionText(name, 200);
      if (!cleanName) return cleaned;
      if (typeof field === "string") cleaned[cleanName] = cleanFieldValue(field);
      else if (Array.isArray(field)) cleaned[cleanName] = field.flatMap((item) => typeof item === "string" ? [cleanFieldValue(item)] : []).slice(0, 100);
      return cleaned;
    }, {});
  }

  /**
   * A bar action: a status bar header action or a title bar item. A click, a
   * pick from its menu and an action in its HTML all call its extension the
   * same way and answer with the same result, checked in one place
   * (server/shared/barActions.ts).
   */
  async function invokeBarAction(value: any, slot: "header-action" | "title-bar", input: { key?: unknown; action?: unknown; payload?: unknown; fields?: unknown }) {
    const key = cleanContributionKey(input.key);
    if (!key) throw new Error("key is required");
    const name = slot === "header-action" ? "Header action" : "Title bar item";
    const contribution = contributionState(value).get(contributionId(slot, key));
    const invoke = contribution?.slot === slot ? contribution.source.invoke : undefined;
    if (contribution?.slot !== slot || typeof invoke !== "function") throw new Error(`${name} not found`);
    const policy = contributionPolicies[slot];
    const action = cleanHeaderActionText(input.action, 200);
    const event = action ? { action, payload: input.payload, fields: cleanEventFields(input.fields, policy.maxFields) } : undefined;
    const result = normalizeBarActionResult(await invoke.call(contribution.source, event), {
      name,
      budget: policy.viewBudget,
      text: cleanFooterText,
      key: cleanContributionKey,
      panelExists: (panel) => contributionState(value).has(contributionId("panel", panel)),
    }, Boolean(event));
    const label = contribution.slot === "title-bar"
      ? contribution.item.title
      : cleanHeaderActionText(contribution.source.label) || cleanHeaderActionText(contribution.source.title) || key;
    return { label, ...result };
  }

  const invokeHeaderAction = (value: any, keyValue: unknown) => invokeBarAction(value, "header-action", { key: keyValue });

  function cleanArtifactContext(input: { name?: unknown; path?: unknown; kind?: unknown }, sessionId: string) {
    const name = cleanHeaderActionText(input.name, 500);
    const path = typeof input.path === "string" && input.path.length <= 2_000 ? input.path : undefined;
    const kind = artifactKinds.includes(input.kind as typeof artifactKinds[number])
      ? input.kind as typeof artifactKinds[number]
      : undefined;
    let pathName: string | undefined;
    try {
      if (!path || path !== path.trim() || path.includes("?") || path.includes("#")) throw new Error("invalid path");
      let encodedPath: string | undefined;
      if (path.startsWith("/api/artifacts/")) {
        encodedPath = path.slice("/api/artifacts/".length);
      } else if (path.startsWith("/api/session-artifacts/")) {
        const scopedPath = path.slice("/api/session-artifacts/".length);
        const separator = scopedPath.indexOf("/");
        if (separator < 1 || decodeURIComponent(scopedPath.slice(0, separator)) !== sessionId) throw new Error("invalid session");
        encodedPath = scopedPath.slice(separator + 1);
      }
      const segments = encodedPath?.split("/").map(decodeURIComponent);
      if (!segments?.length || segments.some(segment =>
        !segment || segment === "." || segment === ".." || /[\/\\\u0000-\u001F\u007F]/.test(segment)
      )) throw new Error("invalid segments");
      pathName = segments.at(-1);
    } catch { /* invalid encoded artifact path */ }
    if (!name || !path || !kind || pathName !== name) throw new Error("Invalid artifact context");
    return { name, path, kind };
  }

  async function invokeArtifactAction(value: any, input: { key?: unknown; name?: unknown; path?: unknown; kind?: unknown }) {
    const { key, contribution } = renderedContribution(value, "artifact-action", input.key);
    if (!contribution) throw new Error("Artifact action not found");
    const action = contribution.source;
    const artifact = cleanArtifactContext(input, String(value.sessionId || ""));
    if (!artifactMatches(action, artifact)) throw new Error("Artifact action does not match this artifact");
    const result = await action.invoke(artifact);
    const markdown = cleanFooterText(result?.markdown, contributionPolicies["artifact-action"].viewBudget);
    const message = cleanHeaderActionText(result?.message, 2_000);
    const download = result?.download && typeof result.download === "object" ? { path: artifact.path, filename: cleanHeaderActionText(result.download.filename, 500) || artifact.name } : undefined;
    if (!markdown && !message && !download) throw new Error("Artifact action returned no result");
    return {
      label: cleanHeaderActionText(action.label) || cleanHeaderActionText(action.title) || key,
      ...(markdown ? { markdown } : {}),
      ...(message ? { message } : {}),
      ...(download ? { download } : {}),
    };
  }

  async function invokeArtifactPreview(value: any, input: { key?: unknown; name?: unknown; path?: unknown; kind?: unknown }) {
    const { key, contribution } = renderedContribution(value, "artifact-preview", input.key);
    if (!contribution) throw new Error("Artifact preview not found");
    const preview = contribution.source;
    const artifact = cleanArtifactContext(input, String(value.sessionId || ""));
    if (!artifactMatches(preview, artifact)) throw new Error("Artifact preview does not match this artifact");
    const result = await preview.render(artifact);
    const html = cleanFooterText(result?.html, contributionPolicies["artifact-preview"].viewBudget);
    if (!html) throw new Error("Artifact preview returned no HTML");
    return { label: cleanHeaderActionText(preview.label) || cleanHeaderActionText(preview.title) || key, html,
      ...(result?.artifactBytes === true ? { artifactBytes: true } : {}),
      ...(result?.artifactBytes === true && result?.artifactDerived === true && typeof preview.derive === "function"
        ? { artifactDerived: true, registration: previewRegistration(preview) } : {}),
      ...(result?.artifactBridge === true && typeof preview.connect === "function"
        ? { artifactBridge: true, registration: previewRegistration(preview) } : {}) };
  }

  function connectArtifactPreview(value: any, input: { key: string; registration: string; artifact: { name: string; path: string; kind: string } }, options: Parameters<import("../../src/extensions.js").PiWebArtifactConnect>[1]) {
    const { contribution } = renderedContribution(value, "artifact-preview", input.key);
    if (!contribution || previewRegistration(contribution.source) !== input.registration || typeof contribution.source.connect !== "function") throw new Error("Artifact preview registration changed");
    const artifact = cleanArtifactContext(input.artifact, String(value.sessionId || ""));
    if (!artifactMatches(contribution.source, artifact)) throw new Error("Artifact preview does not match this artifact");
    return contribution.source.connect(artifact, options);
  }

  async function deriveArtifactPreview(value: any, input: { key: string; registration: string; artifact: { name: string; path: string; kind: string } }, options: PiWebArtifactDeriveOptions) {
    const { contribution } = renderedContribution(value, "artifact-preview", input.key);
    if (!contribution || previewRegistration(contribution.source) !== input.registration) throw new Error("Artifact preview registration changed");
    const artifact = cleanArtifactContext(input.artifact, String(value.sessionId || ""));
    if (!artifactMatches(contribution.source, artifact) || typeof contribution.source.derive !== "function") throw new Error("Artifact derivation unavailable");
    await contribution.source.derive(artifact, options);
  }

  async function invokeGitTab(value: any, input: { key?: unknown; action?: unknown; payload?: unknown; repo?: unknown }) {
    const { key, contribution } = renderedContribution(value, "git-tab", input.key);
    if (!contribution) throw new Error("Git tab not found");
    const tab = contribution.source;
    const repo = input.repo && typeof input.repo === "object" ? input.repo as Record<string, unknown> : undefined;
    const result = await tab.render({
      action: typeof input.action === "string" ? input.action : undefined,
      payload: input.payload,
      repo: repo ? {
        path: typeof repo.path === "string" ? repo.path : undefined,
        root: typeof repo.root === "string" ? repo.root : undefined,
        branch: typeof repo.branch === "string" ? repo.branch : undefined,
      } : undefined,
    });
    const html = cleanFooterText(result?.html, contributionPolicies["git-tab"].viewBudget);
    const rawContext = result?.composerContext && typeof result.composerContext === "object"
      ? result.composerContext as Record<string, unknown>
      : undefined;
    const contextLabel = cleanHeaderActionText(rawContext?.label, 200);
    const rawReference = rawContext?.reference && typeof rawContext.reference === "object"
      ? rawContext.reference as Record<string, unknown>
      : undefined;
    const repository = cleanHeaderActionText(rawReference?.repository, 300);
    const resource = rawReference?.resource === "issue" || rawReference?.resource === "pull-request" ? rawReference.resource : undefined;
    const number = typeof rawReference?.number === "number" && Number.isSafeInteger(rawReference.number) && rawReference.number > 0 ? rawReference.number : undefined;
    const expectedUrl = repository && resource && number
      ? `https://github.com/${repository}/${resource === "issue" ? "issues" : "pull"}/${number}`
      : undefined;
    const composerContext = rawContext?.type === "reference" && contextLabel && repository && resource && number && rawReference?.provider === "github" && rawReference.url === expectedUrl ? {
      type: "reference",
      id: cleanHeaderActionText(rawContext.id, 500) || `github:${repository}:${resource}:${number}`,
      label: contextLabel,
      ...(cleanHeaderActionText(rawContext.title, 500) ? { title: cleanHeaderActionText(rawContext.title, 500) } : {}),
      reference: { provider: "github", repository, resource, number, url: expectedUrl },
    } : undefined;
    if (!html && !composerContext) throw new Error("Git tab returned no HTML or composer context");
    return {
      title: cleanHeaderActionText(result?.title) || cleanHeaderActionText(tab.title) || key,
      ...(html ? { html } : {}),
      ...(composerContext ? { composerContext } : {}),
    };
  }

  async function invokePanel(value: any, input: { key?: unknown; action?: unknown; payload?: unknown; fields?: unknown }) {
    const { contribution } = renderedContribution(value, "panel", input.key);
    if (!contribution) throw new Error("Panel not found");
    const fields = cleanEventFields(input.fields, contributionPolicies.panel.maxFields);
    const result = await contribution.source.render({
      action: cleanHeaderActionText(input.action, 200),
      payload: input.payload,
      fields,
    });
    const html = cleanFooterText(result?.html, contributionPolicies.panel.viewBudget);
    if (!html) throw new Error("Panel returned no HTML");
    return { title: cleanHeaderActionText(result?.title), html };
  }

  function captureRegistration(value: any, keyValue: unknown, registrationValue?: unknown) {
    const key = cleanContributionKey(keyValue);
    if (!key) return undefined;
    const contribution = contributionState(value).get(contributionId("composer-input", key));
    if (contribution?.slot !== "composer-input") return undefined;
    if (registrationValue !== undefined && registrationValue !== contribution.registrationId) return undefined;
    return { key, policy: contribution.policy, registrationId: contribution.registrationId };
  }

  async function invokeComposerCapture(value: any, input: { key?: unknown; captureId?: unknown; signal?: AbortSignal }) {
    const key = cleanContributionKey(input.key);
    if (!key) throw new Error("key is required");
    const contribution = contributionState(value).get(contributionId("composer-input", key));
    if (!contribution || contribution.slot !== "composer-input") throw new Error("Composer capture contribution not found");
    const captureId = typeof input.captureId === "string" ? input.captureId : "";
    if (!captureId || !deps.captureStore) throw new Error("Audio capture is unavailable");
    const capture = await deps.captureStore.consume(captureId, {
      sessionId: String(value.sessionId), contributionKey: key, registrationId: contribution.registrationId,
    }, contribution.policy);
    try {
      const signal = input.signal ?? new AbortController().signal;
      if (signal.aborted) throw new HttpError("Composer capture invocation aborted", 408);
      const invocation = Promise.resolve().then(() => contribution.source.invoke({ capture, signal }));
      // Promise.race attaches handlers to invocation, so a late extension
      // rejection after abort cannot become unhandled.
      const aborted = new Promise<never>((_resolve, reject) => {
        const fail = () => reject(new HttpError("Composer capture invocation aborted", 408));
        if (signal.aborted) fail();
        else signal.addEventListener("abort", fail, { once: true });
      });
      const result = await Promise.race([invocation, aborted]);
      const rawEffects = Array.isArray(result?.effects) ? result.effects : [];
      const effects = rawEffects.flatMap((effect) => {
        if (effect?.type !== "insert-composer-text") return [];
        const text = cleanFooterText(effect.text, contributionPolicies["composer-input"].viewBudget);
        const placement = effect.placement === "cursor" || effect.placement === "end" ? effect.placement : "selection";
        return text ? [{ type: "insert-composer-text" as const, text, placement }] : [];
      }).slice(0, 1);
      if (!effects.length) throw new Error("Composer capture returned no supported effect");
      return { label: cleanHeaderActionText(contribution.source.label) || cleanHeaderActionText(contribution.source.title) || key, effects };
    } finally {
      await deps.captureStore.releasePath(capture.path);
    }
  }

  async function invokeSystemInfo(value: any, input: { key?: unknown; action?: unknown; payload?: unknown; fields?: unknown }) {
    const { key, contribution } = renderedContribution(value, "system-info", input.key);
    if (!contribution) throw new Error("System-info contribution not found");
    const rawFields = input.fields && typeof input.fields === "object" && !Array.isArray(input.fields)
      ? input.fields as Record<string, unknown>
      : undefined;
    const cleanFieldValue = (field: string) => field
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
      .slice(0, 100_000);
    const fields = rawFields ? Object.entries(rawFields).slice(0, contributionPolicies.panel.maxFields).reduce<Record<string, string | string[]>>((cleaned, [name, field]) => {
      const cleanName = cleanHeaderActionText(name, 200);
      if (!cleanName) return cleaned;
      if (typeof field === "string") cleaned[cleanName] = cleanFieldValue(field);
      else if (Array.isArray(field)) cleaned[cleanName] = field.flatMap((item) => typeof item === "string" ? [cleanFieldValue(item)] : []).slice(0, 100);
      return cleaned;
    }, {}) : undefined;
    const result = await contribution.source.render({
      action: cleanHeaderActionText(input.action, 200),
      payload: input.payload,
      fields,
    });
    const html = cleanFooterText(result?.html, contributionPolicies["system-info"].viewBudget);
    if (!html) throw new Error("System-info contribution returned no HTML");
    return { title: cleanHeaderActionText(result?.title), html };
  }

  async function invokeComposerSuggestions(value: any, keyValue: unknown) {
    const key = cleanContributionKey(keyValue);
    const contribution = key ? contributionState(value).get(contributionId("composer-suggestion", key)) : undefined;
    if (contribution?.slot !== "composer-suggestion") throw new HttpError("Composer suggestion contribution not found", 404);
    try {
      const result = await contribution.source.render({ action: "suggest" });
      const suggestions: Array<{ label: string; prompt: string }> = [];
      if (Array.isArray(result?.suggestions)) {
        for (const entry of result.suggestions) {
          if (!entry || typeof entry.label !== "string" || typeof entry.prompt !== "string") continue;
          const label = entry.label.replace(/\s+/g, " ").replace(/[\u0000-\u001F\u007F-\u009F]/g, "").trim().slice(0, 48);
          const prompt = entry.prompt.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "").trim().slice(0, 8_000);
          if (label && prompt) suggestions.push({ label, prompt });
          if (suggestions.length === 2) break;
        }
      }
      return { suggestions };
    } catch (error) {
      console.warn(`pi-web: composer suggestion "${key}" failed:`, error);
      return { suggestions: [] };
    }
  }

  async function invokeContribution(value: any, input: { slot?: unknown; key?: unknown; event?: unknown }, signal?: AbortSignal) {
    const slot = input.slot;
    const event = input.event && typeof input.event === "object" ? input.event as Record<string, unknown> : {};
    if (slot === "composer-suggestion") return invokeComposerSuggestions(value, input.key);
    if (slot === "tool-action") {
      const key = cleanContributionKey(input.key);
      const action = key ? contributionState(value).get(contributionId("tool-action", key)) : undefined;
      if (action?.slot !== "tool-action") throw new HttpError("Tool action not found", 404);
      return runToolAction(action, value?.sessionManager?.getBranch?.(), event.context, signal);
    }
    if (slot === "activity-action") {
      const key = cleanContributionKey(input.key);
      const action = key ? contributionState(value).get(contributionId("activity-action", key)) : undefined;
      if (action?.slot !== "activity-action") throw new HttpError("Activity action not found", 404);
      return runActivityAction(action, value?.sessionManager?.getBranch?.(), event.context, signal);
    }
    if (slot === "header-action" || slot === "title-bar") return invokeBarAction(value, slot, { key: input.key, action: event.action, payload: event.payload, fields: event.fields });
    if (slot === "artifact-action" || slot === "artifact-preview") {
      const context = event.context && typeof event.context === "object" ? event.context as Record<string, unknown> : {};
      return slot === "artifact-action"
        ? invokeArtifactAction(value, { ...context, key: input.key })
        : invokeArtifactPreview(value, { ...context, key: input.key });
    }
    if (slot === "git-tab") {
      return invokeGitTab(value, { key: input.key, action: event.action, payload: event.payload, repo: event.context });
    }
    if (slot === "panel") {
      return invokePanel(value, { key: input.key, action: event.action, payload: event.payload, fields: event.fields });
    }
    if (slot === "system-info") {
      return invokeSystemInfo(value, { key: input.key, action: event.action, payload: event.payload, fields: event.fields });
    }
    if (slot === "composer-input") return invokeComposerCapture(value, { key: input.key, captureId: event.captureId, signal });
    throw new Error("Contribution is not invokable");
  }

  function respond(id: string, response: Record<string, unknown>): boolean {
    const pending = pendingInteractionRequests.get(id);
    if (!pending) return false;
    if (!validDialogResponseEnvelope(pending, response)) return false;
    if (Date.parse(pending.request.expiresAt!) <= Date.now()) {
      pending.resolve({ cancelled: true });
      return false;
    }
    const parsed = parseDialogResponse(pending, response);
    if (!parsed.valid) return false;
    pending.resolve(parsed.response);
    return true;
  }

  function cancelPendingInteractions(sessionId?: string) {
    for (const pending of [...pendingInteractionRequests.values()]) {
      if (sessionId === undefined || pending.request.sessionId === sessionId) pending.resolve({ cancelled: true });
    }
  }

  function interactions(sessionId: string): InteractionRequestDto[] {
    return structuredClone([...pendingInteractionRequests.values()].filter((pending) => pending.request.sessionId === sessionId).map((pending) => pending.request));
  }

  return {
    bind: bindWebExtensions,
    entries: (value: any) => ({ webContributions: webContributionEntries(value) }),
    invokeContribution,
    connectArtifactPreview,
    deriveArtifactPreview,
    invokeHeaderAction,
    invokeArtifactAction,
    invokeGitTab,
    invokePanel,
    invokeSystemInfo,
    invokeComposerCapture,
    captureRegistration,
    respond,
    interactions,
    cancelPendingInteractions,
    runtimeErrors: (value: object) => [...(extensionRuntimeErrors.get(value) || [])],
    registerSettings: (session: any, schema: PiWebSettingsRegistration) => registerSessionSettings(session, schema),
    settingsSchemas: activeSettingsSchemaList,
    settingsSchemaEntry: (id: string) => {
      const entry = activeSettingsSchemas.get(id);
      return entry?.ready && entry.registrants.size > 0 ? entry : undefined;
    },
    notifySettingsChanged,
    releaseSessionSettings,
  };
}
