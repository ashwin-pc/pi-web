/** Keeps retained transcript nodes connected while history is rebuilt. */
export type ArtifactOwner = { fingerprint: string | undefined; nodes: HTMLElement[] };
export type MessageWithEntryId = { entryId?: string; role?: unknown; raw?: unknown; isError?: unknown; text?: unknown; block?: unknown };
type HistoryEntry = Readonly<{ entryId: string; fingerprint: string }>;
export type ArtifactOwnerRegistry = {
  readonly sessionId: string;
  readonly container: HTMLElement;
  entries: Map<string, ArtifactOwner>;
};

// Each message list owns its registry and one fixed transcript container.
// Snapshot JSON values, not DTO references: later edits cannot rewrite authority.
const histories = new WeakMap<ArtifactOwnerRegistry, readonly HistoryEntry[]>();
const roles = new Set(["user", "assistant", "system", "toolResult", "bashExecution", "compactionSummary", "branchSummary", "unknown", "custom"]);
const closedReasons = new Set(["stop", "length", "toolUse", "error", "aborted"]);

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/[\s\u0000-\u001f\u007f]/.test(value);
}
function captureHistory(history: readonly MessageWithEntryId[] | undefined): readonly HistoryEntry[] | undefined {
  if (!Array.isArray(history)) return undefined;
  const ids = new Set<string>();
  const captured: HistoryEntry[] = [];
  try {
    for (const message of history) {
      if (!object(message) || !validId(message.entryId) || ids.has(message.entryId) || typeof message.role !== "string" || !roles.has(message.role)) return undefined;
      if (message.role === "assistant" && (typeof message.isError !== "boolean" || !object(message.raw)
        || message.raw.role !== "assistant" || !closedReasons.has(String(message.raw.stopReason))
        || !(Array.isArray(message.raw.content) || typeof message.raw.content === "string"))) return undefined;
      const fingerprint = artifactFingerprint(message);
      if (fingerprint === undefined) return undefined;
      ids.add(message.entryId);
      captured.push({ entryId: message.entryId, fingerprint });
    }
    return captured;
  } catch {
    // Invalid direct callers cannot grant append authority.
    return undefined;
  }
}

/** A text block owns its preview, not the surrounding thinking/tool rendering.
 * Keep metadata in the fingerprint (timestamps, errors, etc.), but sibling content
 * and projected aggregate text must not invalidate an otherwise unchanged block.
 */
export function textBlockOwner(message: { entryId?: string; [key: string]: unknown }, block: string, text: string) {
  const { content: _content, text: _text, raw, ...metadata } = message;
  const { content: _rawContent, ...rawMetadata } = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  return {
    ...metadata,
    raw: rawMetadata,
    entryId: message.entryId ? JSON.stringify([message.entryId, block]) : undefined,
    block,
    text,
  };
}

export function createArtifactOwnerRegistry(container: HTMLElement, sessionId = "", history?: readonly MessageWithEntryId[]): ArtifactOwnerRegistry {
  const registry: ArtifactOwnerRegistry = { container, sessionId, entries: new Map() };
  const captured = captureHistory(history);
  if (captured && validId(sessionId)) histories.set(registry, captured);
  return registry;
}

/** Production inputs are parsed HTTP JSON and projections of those DTOs.
 * A different object key order conservatively rebuilds instead of retaining.
 * Encoding/comparison remains O(content); cyclic/bigint direct inputs fail closed.
 */
export function artifactFingerprint(message: unknown): string | undefined {
  try { return JSON.stringify(message); } catch { return undefined; }
}

export type RetentionPlan = {
  reusable: Map<string, ArtifactOwner>;
  retained: Set<HTMLElement>;
  appendOnly: boolean;
  nextRegistry: ArtifactOwnerRegistry;
};

/** Plain prose needs full-history authority, not just an unchanged projected block. */
function closedPlainBlock(block: MessageWithEntryId, history: ReadonlyMap<string, MessageWithEntryId>, priorIds: ReadonlySet<string>): boolean {
  if (!object(block) || typeof block.entryId !== "string" || typeof block.block !== "string" || typeof block.text !== "string") return false;
  let key: unknown;
  try { key = JSON.parse(block.entryId); } catch { return false; }
  if (!Array.isArray(key) || key.length !== 2 || !validId(key[0]) || key[1] !== block.block || !priorIds.has(key[0])) return false;
  const source = history.get(key[0]);
  if (!source || source.role !== "assistant" || source.isError !== false || !object(source.raw)
    || source.raw.role !== "assistant" || source.raw.stopReason !== "stop") return false;
  const content = source.raw.content;
  if (!Array.isArray(content)) return false;
  const index = /^part:(0|[1-9][0-9]*)$/.exec(block.block);
  if (!index || !Number.isSafeInteger(Number(index[1]))) return false;
  const part: unknown = content[Number(index[1])];
  if (!object(part) || part.type !== "text" || typeof part.text !== "string" || part.text !== block.text) return false;
  const fingerprint = artifactFingerprint(block);
  return fingerprint !== undefined && artifactFingerprint(textBlockOwner(source, block.block, block.text)) === fingerprint;
}

/** Select unchanged, registered, connected owners without moving them.
 * Artifact previews retain their legacy non-append policy. Closed plain text may
 * additionally survive only a validated same-session full-history append prefix.
 */
export function planRetention(
  messages: readonly MessageWithEntryId[],
  owners: ArtifactOwnerRegistry,
  sessionId: string,
  container: HTMLElement,
  history?: readonly MessageWithEntryId[],
): RetentionPlan {
  const reusable = new Map<string, ArtifactOwner>();
  const retained = new Set<HTMLElement>();
  const nextRegistry = createArtifactOwnerRegistry(container, sessionId, history);
  if (owners.sessionId !== sessionId || owners.container !== container) return { reusable, retained, appendOnly: false, nextRegistry };
  const previousHistory = histories.get(owners);
  const currentHistory = histories.get(nextRegistry);
  let appendOnly = !!previousHistory && !!currentHistory && previousHistory.length <= currentHistory.length
    && previousHistory.every((entry, index) => entry.entryId === currentHistory[index]?.entryId && entry.fingerprint === currentHistory[index]?.fingerprint);
  const priorIds = new Set(previousHistory?.map(entry => entry.entryId));
  const currentMessages = new Map<string, MessageWithEntryId>();
  if (appendOnly && history) for (const message of history) currentMessages.set(message.entryId!, message);
  const counts = new Map<string, number>();
  for (const message of messages) if (message.entryId) counts.set(message.entryId, (counts.get(message.entryId) || 0) + 1);

  for (const message of messages) {
    const entryId = message.entryId;
    const owner = entryId ? owners.entries.get(entryId) : undefined;
    if (!entryId || counts.get(entryId) !== 1 || !owner || owner.fingerprint === undefined
      || owner.fingerprint !== artifactFingerprint(message) || owner.nodes.length === 0) continue;
    if (!owner.nodes.every(node => node.parentElement === container && node.isConnected !== false)) continue;
    const preview = owner.nodes.some(node => node.querySelector(".artifactPreview"));
    if (!preview && !(appendOnly && closedPlainBlock(message, currentMessages, priorIds))) continue;
    reusable.set(entryId, owner);
    owner.nodes.forEach(node => retained.add(node));
  }

  // Never move retained iframe/prose owners into a new transcript order.
  const previous = Array.from(container.children).filter(node => retained.has(node as HTMLElement));
  const next = Array.from(reusable.values()).flatMap(owner => owner.nodes);
  if (previous.length !== next.length || previous.some((node, index) => node !== next[index])) {
    reusable.clear();
    retained.clear();
    appendOnly = false;
  }
  return { reusable, retained, appendOnly, nextRegistry };
}

/** Record nodes already collected from this message list's fixed container. */
export function recordOwner(registry: ArtifactOwnerRegistry, message: MessageWithEntryId, nodes: HTMLElement[]) {
  if (message.entryId && nodes.every(node => node.parentElement === registry.container && node.isConnected !== false)) {
    registry.entries.set(message.entryId, { fingerprint: artifactFingerprint(message), nodes: [...nodes] });
  }
}

/** Insert only fresh nodes; retained owners remain connected in their original place. */
export function placeNodes(container: HTMLElement, orderedNodes: readonly HTMLElement[], retained: ReadonlySet<HTMLElement>) {
  let cursor = container.firstElementChild;
  for (const node of orderedNodes) {
    if (node === cursor) cursor = cursor.nextElementSibling;
    else if (!retained.has(node)) container.insertBefore(node, cursor);
  }
}
