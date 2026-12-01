import { describe, expect, it, vi } from "vitest";
import { createSessionOverview, matchesOverviewItem, type OverviewItem } from "../src/sessions/sessionOverview.js";
const item: OverviewItem = { id: "session", title: "Title", firstMessage: "First metadata", note: "Note", stale: false, marker: "blue", unread: false, indicator: { kind: "none" } };
describe("overview canonical metadata membership", () => {
  it("closed patches do not acquire domain snapshots", () => {
    const snapshot = vi.fn();
    const overview = createSessionOverview({ snapshot, loadMetadata: vi.fn(), conversationRevealed: vi.fn(), openSession: vi.fn(), openRecents: vi.fn(), switchLane: vi.fn(), attachInspector: vi.fn(), inspect: vi.fn(), reorder: vi.fn() }, false);
    overview.patch(); overview.patch();
    expect(snapshot).not.toHaveBeenCalled();
  });
  it("current exemption affects read only, never explicit search or bucket", () => {
    expect(matchesOverviewItem(item, item.id, { search: "", showRead: false })).toBe(true);
    expect(matchesOverviewItem(item, item.id, { search: "absent", showRead: false })).toBe(false);
    expect(matchesOverviewItem(item, item.id, { search: "", showRead: false, bucket: "red" })).toBe(false);
  });
  it("search covers the same complete metadata in either layout without viewport hydration", () => {
    for (const search of ["title", " FIRST metadata ", "note"]) expect(matchesOverviewItem(item, "other", { search, showRead: true })).toBe(true);
    expect(matchesOverviewItem(item, "other", { search: "response content", showRead: true })).toBe(false);
  });
  it("marker/read/activity changes are evaluated freshly on every patch", () => {
    const filter = { search: "", showRead: false, bucket: "red" as const };
    expect(matchesOverviewItem(item, "other", filter)).toBe(false);
    expect(matchesOverviewItem({ ...item, marker: "red", unread: true }, "other", filter)).toBe(true);
    expect(matchesOverviewItem({ ...item, marker: "red", indicator: { kind: "running" } }, "other", filter)).toBe(true);
    expect(matchesOverviewItem({ ...item, marker: "red" }, "other", filter)).toBe(false);
  });
});
