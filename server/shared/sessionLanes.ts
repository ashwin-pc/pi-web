/** Pure lane contract shared by persistence and browser; groups never own runtimes. */
export type SessionLaneId = string;
export type SessionLaneDefinition = { id: SessionLaneId; name: string };
export const builtinSessionLanes: readonly SessionLaneDefinition[] = [
  { id: "pinned", name: "Pinned" }, { id: "parked", name: "Parked" }, { id: "bookmarks", name: "Bookmarks" },
];
export const isBuiltinLane = (id: string) => builtinSessionLanes.some((lane) => lane.id === id);
export const laneName = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  return name.length > 0 && name.length <= 40 && !/[\x00-\x1f\x7f]/.test(name) ? name : undefined;
};
/** Duplicate display names are allowed; identity is always the opaque ID. */
export function sessionLaneDefinitions(value: unknown): SessionLaneDefinition[] {
  if (!Array.isArray(value) || value.length > 32) throw new Error("Lane definitions must be an array");
  const seen = new Set<string>();
  const definitions = value.map((item: unknown) => {
    if (!item || typeof item !== "object") throw new Error("Invalid lane definition");
    const { id, name } = item as Record<string, unknown>;
    if (typeof id !== "string" || (!isBuiltinLane(id) && !/^lane-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) || seen.has(id) || laneName(name) !== name) throw new Error("Invalid lane ID or name");
    seen.add(id);
    return { id, name: name as string };
  });
  if (!builtinSessionLanes.every((lane, index) => definitions[index]?.id === lane.id && definitions[index]?.name === lane.name)) throw new Error("Builtin lanes must retain their IDs, names and order");
  return definitions;
}
export function defaultLaneDefinitions(): SessionLaneDefinition[] { return builtinSessionLanes.map((lane) => ({ ...lane })); }
