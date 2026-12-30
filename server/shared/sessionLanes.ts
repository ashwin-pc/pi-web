/** Pure window ("lane") contract shared by persistence and browser; windows never own runtimes. */
export type SessionLaneId = string;
/** The icons a window can carry. The browser's icon registry has every one of them. */
export const sessionLaneIcons = ["app-window", "pin", "pause", "bookmark", "star", "flag", "bell", "heart", "zap", "rocket", "brain", "flask-conical", "code", "book-open", "archive", "search",
  "inbox", "clock", "bug", "wrench", "terminal", "git-branch", "message-circle", "lightbulb"] as const;
export type SessionLaneIcon = typeof sessionLaneIcons[number];
export type SessionLaneDefinition = { id: SessionLaneId; name: string; icon?: SessionLaneIcon };
/**
 * Format version of the window list. Version 4 required Pinned, Parked and Bookmarks to come
 * first, unchanged. Version 5 makes them ordinary windows and adds icons.
 */
export const sessionLaneSchemaVersion = 5;
/**
 * The windows a new installation starts with. They are ordinary: each can be renamed, given
 * another icon, or deleted. Their ids predate generated ids and stay valid.
 */
const starterLanes: readonly (SessionLaneDefinition & { icon: SessionLaneIcon })[] = [
  { id: "pinned", name: "Pinned", icon: "pin" }, { id: "parked", name: "Parked", icon: "pause" }, { id: "bookmarks", name: "Bookmarks", icon: "bookmark" },
];
const generatedId = /^lane-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const laneName = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  return name.length > 0 && name.length <= 40 && !/[\x00-\x1f\x7f]/.test(name) ? name : undefined;
};
/** A window that was never given an icon shows its starter icon, or the plain window icon. */
export const laneIcon = (lane: SessionLaneDefinition | undefined): SessionLaneIcon =>
  lane?.icon ?? starterLanes.find((starter) => starter.id === lane?.id)?.icon ?? "app-window";
/** Duplicate display names are allowed; identity is always the opaque ID. At least one window always exists. */
export function sessionLaneDefinitions(value: unknown): SessionLaneDefinition[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32) throw new Error("Lane definitions must be an array of 1 to 32 windows");
  const seen = new Set<string>();
  return value.map((item: unknown) => {
    if (!item || typeof item !== "object") throw new Error("Invalid lane definition");
    const { id, name, icon } = item as Record<string, unknown>;
    if (typeof id !== "string" || (!starterLanes.some((starter) => starter.id === id) && !generatedId.test(id)) || seen.has(id) || laneName(name) !== name) throw new Error("Invalid lane ID or name");
    if (icon !== undefined && !sessionLaneIcons.includes(icon as SessionLaneIcon)) throw new Error("Invalid lane icon");
    seen.add(id);
    return { id, name: name as string, ...(icon === undefined ? {} : { icon: icon as SessionLaneIcon }) };
  });
}
export function defaultLaneDefinitions(): SessionLaneDefinition[] { return starterLanes.map(({ id, name }) => ({ id, name })); }
/**
 * Whether a client that speaks the given format version can read this window list in full, and
 * may therefore move sessions in it. Version 4 needs the three starter windows first, with their
 * original names, and no icons. A client older than that also knows no other window.
 */
export function laneListReadableBy(definitions: readonly SessionLaneDefinition[], version: unknown) {
  if (version === sessionLaneSchemaVersion) return true;
  const startersIntact = definitions.length >= starterLanes.length && definitions.every((lane) => lane.icon === undefined)
    && starterLanes.every((starter, index) => definitions[index].id === starter.id && definitions[index].name === starter.name);
  return startersIntact && (version === 4 || definitions.length === starterLanes.length);
}
