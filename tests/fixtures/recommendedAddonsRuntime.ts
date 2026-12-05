import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";
import { recommendedAddonTurn } from "./scriptedProviderRecommendedAddons.js";

// Registry-only placeholders: input/text require the actual startup-assigned scene below.
export const recommendedAddonsPlan = Object.freeze({ input: "", final: "" });
export interface RecommendedAddonsBootstrap { readonly version: 1; readonly nonce: string; readonly preset: "recommendedAddons" }
export function assertRecommendedAddonsBootstrap(value: unknown, nonce: string): void {
  if (!object(value) || Object.keys(value).sort().join(",") !== "nonce,preset,version" || value.version !== 1 || value.nonce !== nonce || value.preset !== "recommendedAddons") throw new Error("Recommended add-ons startup authority refused");
}
export function recommendedAddonName(index: number): string {
  recommendedAddonTurn(index); return index === 0 ? "Current mock session" : "Studio launch planning";
}
export function requiredRecommendedAddonTurn(index: number) {
  const turn = recommendedAddonTurn(index); if (!turn) throw new Error("Empty recommended add-ons role cannot prompt"); return turn;
}
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function entryId(value: unknown): value is string { return typeof value === "string" && /^[a-zA-Z0-9-]{1,128}$/.test(value); }
type Identity = { provider: string; model: string; api: string; tools: readonly string[] };
export function assertRecommendedAddonContributions(value: unknown): void {
  const expected = new Map([
    ["website-recap-preview", ["header-action", "rendered"]], ["artifact-reference", ["artifact-action", "rendered"]],
    ["global-notepad", ["panel", "rendered"]], ["global-notepad-launcher", ["fab", "static"]],
    ["github", ["git-tab", "rendered"]], ["local-git-footer", ["footer", "static"]],
  ]);
  if (!Array.isArray(value) || value.length !== expected.size) throw new Error("Recommended add-ons actual contribution closure refused");
  for (const row of value) {
    if (!object(row) || typeof row.key !== "string") throw new Error("Recommended add-ons descriptor missing");
    const shape = expected.get(row.key);
    if (!shape || row.version !== 1 || row.slot !== shape[0] || row.kind !== shape[1]) throw new Error("Recommended add-ons actual descriptor source refused");
    expected.delete(row.key);
  }
}
/** Validate raw/projected rows without logging private SDK system instructions. Returns the SDK statistics count. */
export function assertRecommendedAddonHistory(messages: readonly Record<string, unknown>[], index: number, identity: Identity): number {
  const turn = recommendedAddonTurn(index); const ids = new Set<string>();
  if (messages.length > 16) throw new Error("Recommended add-ons history bound refused");
  for (const row of messages) {
    if (!entryId(row.entryId) || ids.has(row.entryId) || !(row.parentEntryId === null || entryId(row.parentEntryId))) throw new Error("Recommended add-ons actual entry identity refused"); ids.add(row.entryId);
    if (row.role === "system") {
      assertImageArtifactSystem(row.raw);
      const raw = row.raw as Record<string, unknown>;
      for (const field of ["toolsAdded", "toolsRemoved"] as const) {
        const tools = raw[field];
        if (Array.isArray(tools) && tools.some(tool => !object(tool) || typeof tool.name !== "string" || !identity.tools.includes(tool.name))) throw new Error("Recommended add-ons system tool source refused");
      }
    }
  }
  const turns = messages.filter(row => row.role !== "system");
  if (!turn) { if (turns.length) throw new Error("Empty recommended add-ons role gained conversation"); return messages.length; }
  const user = turns[0]; const assistant = turns[1];
  if (turns.length !== 2 || user?.role !== "user" || !object(user.raw) || user.raw.role !== "user"
    || JSON.stringify(user.raw.content) !== JSON.stringify([{ type: "text", text: turn.input }])
    || assistant?.role !== "assistant" || !object(assistant.raw) || assistant.raw.role !== "assistant"
    || assistant.raw.provider !== identity.provider || assistant.raw.model !== identity.model || assistant.raw.api !== identity.api
    || assistant.raw.stopReason !== "stop" || assistant.raw.errorMessage !== undefined
    || JSON.stringify(assistant.raw.content) !== JSON.stringify([{ type: "text", text: turn.final }])) throw new Error("Recommended add-ons actual conversation/source bytes refused");
  return messages.length;
}
export function assertRecommendedAddonTree(sessionId: string, messages: readonly Record<string, unknown>[], tree: unknown, index: number): void {
  if (!object(tree) || tree.sessionId !== sessionId || !Array.isArray(tree.nodes) || tree.nodes.length > 64 || !entryId(tree.leafId)) throw new Error("Recommended add-ons actual tree identity refused");
  const nodes = tree.nodes;
  if (nodes.some(node => !object(node) || !entryId(node.id) || !["message", "session_info", "model_change", "thinking_level_change"].includes(String(node.type)))
    || new Set(nodes.map(node => node.id)).size !== nodes.length) throw new Error("Recommended add-ons tree node provenance refused");
  for (const row of messages) {
    const node = nodes.find(node => node.id === row.entryId);
    if (!node || node.type !== "message" || node.role !== row.role || node.parentId !== row.parentEntryId || node.isOnActivePath !== true) throw new Error("Recommended add-ons persisted entry/tree join refused");
  }
  if (nodes.filter(node => node.type === "message").length !== messages.length || nodes.filter(node => node.isCurrentLeaf === true).length !== 1
    || !nodes.some(node => node.id === tree.leafId && node.isCurrentLeaf === true && node.isOnActivePath === true)) throw new Error("Recommended add-ons tree hidden conversation/leaf refused");
  if (!recommendedAddonTurn(index)) return;
  const turns = messages.filter(row => row.role !== "system");
  if (tree.leafId !== turns[1]?.entryId) throw new Error("Recommended add-ons completion is not actual leaf");
  let parent = turns[1]?.parentEntryId; const seen = new Set<unknown>();
  while (parent !== turns[0]?.entryId) {
    if (!entryId(parent) || seen.has(parent) || seen.size >= nodes.length) throw new Error("Recommended add-ons user ancestry refused"); seen.add(parent);
    const node = nodes.find(node => node.id === parent);
    if (!node || node.isOnActivePath !== true || node.type === "message" && !messages.some(row => row.entryId === parent && row.role === "system")) throw new Error("Recommended add-ons foreign conversation ancestor");
    parent = node.parentId;
  }
}
