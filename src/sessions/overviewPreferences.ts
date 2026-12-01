import { sessionMarkerColors, type SessionLaneId, type SessionMarkerColorId } from "../app/types.js";

export const overviewPreferencesKey = "pi-web.session-overview.v1";
export interface OverviewPreferences {
  lane: SessionLaneId | "all";
  layout: "cards" | "list";
  showRead: boolean;
  search: string;
  bucket?: SessionMarkerColorId;
  scrollTop: number;
}
export function readOverviewPreferences(): OverviewPreferences | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(overviewPreferencesKey) || "null");
    if (!value || value.version !== 1) return;
    return {
      lane: ["all", "pinned", "parked", "bookmarks"].includes(value.lane) ? value.lane : "all",
      layout: value.layout === "list" ? "list" : "cards",
      showRead: value.showRead === true,
      search: typeof value.search === "string" ? value.search.slice(0, 512) : "",
      bucket: sessionMarkerColors.find(color => color.id === value.bucket)?.id,
      scrollTop: typeof value.scrollTop === "number" && Number.isFinite(value.scrollTop) ? Math.max(0, Math.min(value.scrollTop, 10_000_000)) : 0,
    };
  } catch { return; }
}
export function writeOverviewPreferences(value: OverviewPreferences) {
  try { localStorage.setItem(overviewPreferencesKey, JSON.stringify({ version: 1, ...value, search: value.search.slice(0, 512), lane: value.lane.slice(0, 128) })); } catch { /* Optional browser-local state. */ }
}
