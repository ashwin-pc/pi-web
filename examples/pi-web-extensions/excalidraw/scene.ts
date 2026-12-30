import type { Scene } from "./store.js";

/**
 * A compact, line-per-element description of a scene for the model. It reads
 * both pi's shorthand ("skeleton") elements and full Excalidraw elements, so the
 * agent sees the same picture whether or not the browser has converted it yet.
 */

const round = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined);

function quoted(text: unknown) {
  if (typeof text !== "string" || !text) return "";
  const one = text.replace(/\s+/g, " ").trim();
  return ` "${one.length > 120 ? one.slice(0, 117) + "..." : one}"`;
}

export function isFullElement(element: Record<string, any>) {
  return typeof element.version === "number" && typeof element.seed === "number";
}

export function summarize(scene: Scene, options: { max?: number } = {}) {
  const elements = scene.elements.filter((element) => element && !element.isDeleted);
  const byId = new Map(elements.map((element) => [element.id, element]));
  const boundText = new Map<string, string>();
  for (const element of elements) {
    if (element.type === "text" && element.containerId && byId.has(element.containerId))
      boundText.set(element.containerId, element.text ?? element.originalText ?? "");
  }
  const lines: string[] = [];
  const max = options.max ?? 400;
  for (const element of elements) {
    if (element.type === "text" && element.containerId && byId.has(element.containerId)) continue;
    if (lines.length >= max) { lines.push(`... ${elements.length - max} more elements`); break; }
    const label = boundText.get(element.id) ?? element.label?.text ?? (element.type === "text" ? element.text : undefined);
    const parts = [`${element.type ?? "?"} ${element.id ?? "(no id)"}${quoted(label)}`];
    const x = round(element.x), y = round(element.y), w = round(element.width), h = round(element.height);
    if (x !== undefined && y !== undefined) parts.push(`at ${x},${y}`);
    if (w !== undefined && h !== undefined && element.type !== "text") parts.push(`size ${w}x${h}`);
    if (element.type === "arrow" || element.type === "line") {
      const from = element.startBinding?.elementId ?? element.start?.id;
      const to = element.endBinding?.elementId ?? element.end?.id;
      if (from || to) parts.push(`${from ?? "·"} -> ${to ?? "·"}`);
      if (Array.isArray(element.points) && element.points.length > 2) parts.push(`${element.points.length} points`);
    }
    if (element.strokeColor && element.strokeColor !== "#1e1e1e") parts.push(`stroke ${element.strokeColor}`);
    if (element.backgroundColor && element.backgroundColor !== "transparent") parts.push(`fill ${element.backgroundColor}`);
    if (element.groupIds?.length) parts.push(`group ${element.groupIds.join(",")}`);
    if (element.frameId) parts.push(`frame ${element.frameId}`);
    if (element.link) parts.push(`link ${element.link}`);
    lines.push(parts.join("  "));
  }
  return lines;
}

/** Apply the tool's incremental edits to a scene, in a fixed order: remove, patch, add. */
export function applyEdits(scene: Scene, edits: { remove?: string[]; patch?: Record<string, any>[]; add?: Record<string, any>[] }) {
  let elements = [...scene.elements];
  const notes: string[] = [];
  if (edits.remove?.length) {
    const gone = new Set(edits.remove);
    // Text that lives inside a removed shape goes with it.
    for (const element of elements) if (element.containerId && gone.has(element.containerId)) gone.add(element.id);
    const before = elements.length;
    elements = elements.filter((element) => !gone.has(element.id));
    const missing = edits.remove.filter((id) => !scene.elements.some((element) => element.id === id));
    if (missing.length) notes.push(`Not found for remove: ${missing.join(", ")}`);
    notes.push(`Removed ${before - elements.length} element(s).`);
  }
  for (const change of edits.patch ?? []) {
    const index = elements.findIndex((element) => element.id === change.id);
    if (index < 0) { notes.push(`Not found for patch: ${change.id}`); continue; }
    const { id: _id, label, text, ...rest } = change;
    const target = { ...elements[index], ...rest };
    if (isFullElement(target)) {
      target.version = (target.version ?? 1) + 1;
      target.versionNonce = Math.floor(Math.random() * 2 ** 31);
      target.updated = Date.now();
      if (typeof text === "string" && target.type === "text") Object.assign(target, { text, originalText: text });
      if (typeof (label?.text ?? label) === "string") {
        const value = label?.text ?? label;
        const bound = elements.findIndex((element) => element.type === "text" && element.containerId === target.id);
        if (bound >= 0) elements[bound] = { ...elements[bound], text: value, originalText: value, version: (elements[bound].version ?? 1) + 1 };
        else notes.push(`${target.id} has no text inside it; add a text element instead.`);
      }
    } else {
      if (typeof text === "string") target.text = text;
      if (label !== undefined) target.label = typeof label === "string" ? { ...(target.label ?? {}), text: label } : label;
    }
    elements[index] = target;
  }
  if (edits.add?.length) {
    const ids = new Set(elements.map((element) => element.id));
    for (const element of edits.add) {
      if (element.id && ids.has(element.id)) throw new Error(`Element id already exists: ${element.id}. Use patch to change it.`);
      if (element.id) ids.add(element.id);
    }
    elements.push(...edits.add);
    notes.push(`Added ${edits.add.length} element(s).`);
  }
  return { scene: { ...scene, elements }, notes };
}
