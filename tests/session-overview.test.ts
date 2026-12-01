import { describe, expect, it, vi } from "vitest";
import { createSessionOverview, matchesOverviewItem, type OverviewItem } from "../src/sessions/sessionOverview.js";
const item: OverviewItem = { id: "session", title: "Title", firstMessage: "First metadata", note: "Note", stale: false, marker: "blue", unread: false, indicator: { kind: "none" } };
describe("overview canonical metadata membership", () => {
  it("closed patches do not acquire domain snapshots", () => {
    const snapshot = vi.fn();
    const overview = createSessionOverview({ snapshot, loadMetadata: vi.fn(), close: vi.fn(), openSession: vi.fn(), openRecents: vi.fn(), switchLane: vi.fn(), attachInspector: vi.fn(), inspect: vi.fn(), reorder: vi.fn() });
    overview.patch(); overview.patch(); expect(snapshot).not.toHaveBeenCalled();
  });
  it("exempts only the display return reference from the read gate, never explicit filters", () => {
    expect(matchesOverviewItem(item, { search: "", showRead: false })).toBe(false);
    expect(matchesOverviewItem(item, { search: "", showRead: false, returnSessionId: item.id })).toBe(true);
    expect(matchesOverviewItem(item, { search: "", showRead: false, returnSessionId: "other" })).toBe(false);
    expect(matchesOverviewItem(item, { search: "absent", showRead: false, returnSessionId: item.id })).toBe(false);
    expect(matchesOverviewItem(item, { search: "", showRead: false, bucket: "red", returnSessionId: item.id })).toBe(false);
  });
  it("search covers complete metadata in either layout without viewport hydration", () => {
    for (const search of ["title", " FIRST metadata ", "note"]) expect(matchesOverviewItem(item, { search, showRead: true })).toBe(true);
    expect(matchesOverviewItem(item, { search: "response content", showRead: true })).toBe(false);
  });
  it("marker/read/activity changes are evaluated freshly on every patch", () => {
    const filter = { search: "", showRead: false, bucket: "red" as const };
    expect(matchesOverviewItem(item, filter)).toBe(false);
    expect(matchesOverviewItem({ ...item, marker: "red", unread: true }, filter)).toBe(true);
    expect(matchesOverviewItem({ ...item, marker: "red", indicator: { kind: "running" } }, filter)).toBe(true);
    expect(matchesOverviewItem({ ...item, marker: "red" }, filter)).toBe(false);
  });
});
