import { sessionMarkerColors, type SessionLaneId, type SessionMarkerColorId } from "../app/types.js";

export const overviewPreferencesKey = "pi-web.session-overview.v1";
export const overviewCardSizes = [
  { label: "Compact", width: 220 },
  { label: "Comfortable", width: 280 },
  { label: "Large", width: 340 },
  { label: "Extra large", width: 400 },
] as const;
export type OverviewLayout = "cards" | "list" | "board";
export interface OverviewPreferences {
  cardSize?: number;
  lane: SessionLaneId | "all";
  layout: OverviewLayout;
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
      lane: typeof value.lane === "string" && value.lane.length <= 128 ? value.lane : "all",
      layout: value.layout === "list" || value.layout === "board" ? value.layout : "cards",
      cardSize: Number.isInteger(value.cardSize) && value.cardSize >= 0 && value.cardSize < overviewCardSizes.length ? value.cardSize : 1,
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

/** First-use cues for touch gestures. Each is shown until the gesture is used or the cue dismissed. */
export type OverviewHint = "drag" | "swipe";
const overviewHintsKey = "pi-web.session-overview.hints.v1";
function readOverviewHints(): string[] {
  try { const value = JSON.parse(localStorage.getItem(overviewHintsKey) || "[]"); return Array.isArray(value) ? value.filter(item => typeof item === "string") : []; } catch { return []; }
}
export function overviewHintSeen(hint: OverviewHint) { return readOverviewHints().includes(hint); }
export function markOverviewHintSeen(hint: OverviewHint) {
  try { localStorage.setItem(overviewHintsKey, JSON.stringify([...new Set([...readOverviewHints(), hint])])); } catch { /* Optional browser-local state. */ }
}
