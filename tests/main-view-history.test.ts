import { afterEach, describe, expect, it, vi } from "vitest";
import { readMainViewFromHistoryState, writeActiveSessionIdToUrl, writeOverviewToHistory, writeSessionCitationToUrl } from "../src/app/types.js";

afterEach(() => vi.unstubAllGlobals());
function browser(href = "https://example.test/?sessionId=A", initial: unknown = { piWebSessionId: "A" }) {
  let url = new URL(href);
  const location = { get href() { return url.href; }, get search() { return url.search; }, get origin() { return url.origin; } };
  const history = {
    state: initial,
    pushState: vi.fn((state: unknown, _title: string, next?: string) => { history.state = state; if (next) url = new URL(next, url); }),
    replaceState: vi.fn((state: unknown, _title: string, next?: string) => { history.state = state; if (next) url = new URL(next, url); }),
  };
  vi.stubGlobal("location", location); vi.stubGlobal("history", history);
  return { history, location };
}
const overview = (id = "A") => ({ piWebSessionId: id, piWebMainView: { kind: "overview", returnSessionId: id } });

describe("main-view history", () => {
  it("keeps ordinary same-session navigation a no-op", () => {
    const { history } = browser();
    writeActiveSessionIdToUrl("A");
    expect(history.pushState).not.toHaveBeenCalled(); expect(history.replaceState).not.toHaveBeenCalled();
    expect(readMainViewFromHistoryState()).toEqual({ kind: "conversation" });
  });
  it("can explicitly record one same-session entry before closing a Recents overlay", () => {
    const { history } = browser(undefined, { piWebSessionId: "A", piWebPanels: ["sessions"] });
    writeActiveSessionIdToUrl("A", "push", true);
    expect(history.pushState).toHaveBeenCalledTimes(1);
    expect(history.state).toEqual({ piWebSessionId: "A", piWebPanels: ["sessions"], piWebMainView: { kind: "conversation" } });
  });
  it("merges overview entry with unrelated panel/artifact/workspace state", () => {
    const scoped = { piWebSessionId: "A", piWebPanels: ["files"], piWebArtifactView: { view: "gallery" }, piWebWorkspaceView: { view: "editor" }, extension: 7 };
    const { history } = browser(undefined, scoped);
    writeOverviewToHistory("A");
    expect(history.state).toEqual({ ...scoped, ...overview() });
    expect(history.pushState).toHaveBeenCalledTimes(1);
    expect(readMainViewFromHistoryState()).toEqual({ kind: "overview", returnSessionId: "A" });
  });
  it("opens the same conversation from overview even at an identical URL", () => {
    const { history } = browser(undefined, { ...overview(), piWebArtifactView: { view: "gallery" } });
    writeActiveSessionIdToUrl("A");
    expect(history.pushState).toHaveBeenCalledTimes(1);
    expect(history.state).toMatchObject({ piWebSessionId: "A", piWebMainView: { kind: "conversation" }, piWebArtifactView: { view: "gallery" } });
    expect(readMainViewFromHistoryState()).toEqual({ kind: "conversation" });
  });
  it("preserves same-session scoped state when overview return removes a citation", () => {
    const scoped = { piWebArtifactView: { view: "gallery" }, piWebWorkspaceView: { view: "editor" } };
    const { history, location } = browser("https://example.test/?sessionId=A&entryId=e", { ...overview(), ...scoped });
    writeActiveSessionIdToUrl("A");
    expect(location.search).toBe("?sessionId=A"); expect(history.state).toMatchObject(scoped);
  });
  it("clears old session scope when overview's return reference changes", () => {
    const { history } = browser(undefined, { piWebSessionId: "A", piWebArtifactView: {}, piWebWorkspaceView: {}, piWebPanels: ["files"] });
    writeOverviewToHistory("B");
    expect(history.state).toEqual({ ...overview("B"), piWebPanels: ["files"] });
  });
  it("retains deliberate citation-navigation scope reset", () => {
    const { history } = browser(undefined, { piWebSessionId: "A", piWebArtifactView: {}, piWebWorkspaceView: {} });
    writeSessionCitationToUrl({ sessionId: "A", entryId: "e" });
    expect(history.state).toEqual({ piWebSessionId: "A", piWebMainView: { kind: "conversation" } });
  });
  it("allows replacement on traversal/rollback without adding an entry", () => {
    const { history } = browser(undefined, overview());
    writeActiveSessionIdToUrl("A", "replace");
    expect(history.replaceState).toHaveBeenCalledTimes(1); expect(history.pushState).not.toHaveBeenCalled();
    writeOverviewToHistory("A", "replace");
    expect(history.replaceState).toHaveBeenCalledTimes(2); expect(readMainViewFromHistoryState()).toEqual({ kind: "overview", returnSessionId: "A" });
  });
  it("rejects stale overview state masking a fresh session URL", () => {
    browser("https://example.test/?sessionId=B", overview());
    expect(readMainViewFromHistoryState()).toEqual({ kind: "conversation" });
  });
  it("rejects malformed or internally inconsistent records", () => {
    browser();
    for (const value of [null, [], { piWebMainView: { kind: "overview", returnSessionId: "A" } }, overview(" B "), { ...overview(), piWebSessionId: "B" }, { ...overview(), piWebMainView: { kind: "overview", returnSessionId: 42 } }]) {
      expect(readMainViewFromHistoryState(value)).toEqual({ kind: "conversation" });
    }
  });
  it("keeps an empty return reference explicit instead of inventing a session", () => {
    const { location } = browser("https://example.test/", {});
    writeOverviewToHistory("");
    expect(readMainViewFromHistoryState()).toEqual({ kind: "overview", returnSessionId: "" }); expect(location.search).toBe("");
  });
  it("canonicalizes a default-session return URL without retaining an unrelated citation", () => {
    const { location } = browser("https://example.test/?entryId=old", {});
    writeOverviewToHistory("A");
    expect(location.search).toBe("?sessionId=A"); expect(readMainViewFromHistoryState()).toEqual({ kind: "overview", returnSessionId: "A" });
  });
  it("preserves existing session-scoped resets when navigating to a different session", () => {
    const { history } = browser(undefined, { ...overview(), piWebArtifactView: {}, piWebWorkspaceView: {}, piWebPanels: ["files"] });
    writeActiveSessionIdToUrl("B");
    expect(history.state).toEqual({ piWebSessionId: "B", piWebMainView: { kind: "conversation" }, piWebPanels: ["files"] });
  });
  it("explicit same-URL citation navigation selects conversation rather than overview", () => {
    const { history } = browser("https://example.test/?sessionId=A&entryId=e", overview());
    writeSessionCitationToUrl({ sessionId: "A", entryId: "e" });
    expect(history.pushState).toHaveBeenCalledTimes(1); expect(readMainViewFromHistoryState()).toEqual({ kind: "conversation" });
  });
});
