import { sessionMarkerColors, type SessionMarkerColorId } from "../app/types.js";

export const overviewPreferencesKey = "pi-web.session-overview.v1";
export interface OverviewPreferences {
  open: boolean;
  lane: string;
  layout: "cards" | "list";
  showRead: boolean;
  search: string;
  bucket?: SessionMarkerColorId;
  scrollTop: number;
}
// One pending owner: explicit intent cancels startup, and settlement always
// releases its temporary read guard even when canonical initialization fails.
export function createOverviewRestoration(savedOpen: boolean) {
  let pending = savedOpen;
  return {
    get pending() { return pending; },
    cancel() { pending = false; },
    settle(ready: boolean, restore: () => void) {
      const shouldRestore = pending && ready;
      pending = false;
      if (shouldRestore) restore();
    },
  };
}
export function readOverviewPreferences(): OverviewPreferences | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(overviewPreferencesKey) || "null");
    if (!value || value.version !== 1) return;
    return {
      open: value.open === true,
      lane: typeof value.lane === "string" && value.lane.length <= 128 ? value.lane : "pinned",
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
