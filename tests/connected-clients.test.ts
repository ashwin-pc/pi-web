import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { WebSocket } from "ws";
import { ConnectedClients } from "../server/connectedClients.js";
import { deviceKind, deviceName } from "../src/app/deviceName.js";
import { deviceCountLabel, deviceListModel, lastSeenLabel } from "../src/settings/deviceList.js";

class TestSocket extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  get socket() { return this as unknown as WebSocket; }
}
const metadata = { userAgent: "Linux Chrome/1" };

describe("live connected clients", () => {
  it("groups live sockets by client id and joins only the current viewer session", () => {
    const registry = new ConnectedClients();
    const a = new TestSocket(), b = new TestSocket(), c = new TestSocket();
    registry.attach(a.socket, { ...metadata, clientId: "tab-a", loginId: "login-1" }, 100);
    registry.attach(b.socket, { ...metadata, clientId: "tab-a", loginId: "login-1" }, 200);
    registry.attach(c.socket, { ...metadata, clientId: "api", tokenId: "token-1" }, 300);
    let title = "First session";
    const snapshot = () => registry.snapshot("tab-a", id => id === "tab-a" ? { id: "session-a", title, since: 250 } : null);
    expect(snapshot()).toEqual([
      { ...metadata, clientId: "tab-a", loginId: "login-1", connectedAt: 100, activeAt: 250, session: { id: "session-a", title }, thisTab: true },
      { ...metadata, clientId: "api", tokenId: "token-1", connectedAt: 300, activeAt: 300, session: null, thisTab: false },
    ]);
    title = "Renamed session";
    expect(snapshot()[0].session?.title).toBe(title);
    a.emit("close");
    expect(snapshot()[0]).toMatchObject({ connectedAt: 200 });
    b.readyState = 2;
    expect(snapshot()).toHaveLength(1);
    c.emit("close");
    // A viewer callback that still knows a session cannot manufacture presence.
    expect(snapshot()).toEqual([]);
  });

  it("keeps unidentified API sockets distinct and strips undeclared metadata", () => {
    const registry = new ConnectedClients();
    const a = new TestSocket(), b = new TestSocket();
    const unsafe = { ...metadata, sessionHash: "secret", ticket: "secret", identity: { id: "private" }, address: "198.51.100.1" };
    registry.attach(a.socket, unsafe, 100);
    registry.attach(b.socket, metadata, 100);
    const result = registry.snapshot("", () => null);
    expect(new Set(result.map(entry => entry.clientId)).size).toBe(2);
    expect(result.every(entry => !entry.thisTab && entry.loginId === undefined && entry.tokenId === undefined)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/secret|sessionHash|ticket|identity|198\.51/);
  });
});

describe("device names", () => {
  it("shares device naming with the Security page", () => {
    expect(deviceName("Mozilla Macintosh Chrome/1 Safari/1")).toBe("Mac · Chrome");
    expect(deviceName("Android Firefox/1")).toBe("Android · Firefox");
    expect(deviceName()).toBe("Unknown browser");
  });
  it("picks an icon for the kind of device", () => {
    expect(deviceKind("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131 Safari/537")).toBe("laptop");
    expect(deviceKind("Mozilla/5.0 (Linux; Android 15; Pixel Fold) Chrome/131 Mobile Safari/537")).toBe("smartphone");
    expect(deviceKind("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Mobile/15E148 Safari/604")).toBe("smartphone");
    expect(deviceKind("Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) Mobile/15E148 Safari/604")).toBe("tablet");
    expect(deviceKind("Mozilla/5.0 (Linux; Android 15; SM-X910) Chrome/131 Safari/537")).toBe("tablet");
    expect(deviceKind()).toBe("laptop");
  });
});

describe("device list", () => {
  const mac = "Mozilla/5.0 (Macintosh) Chrome/131 Safari/537", android = "Mozilla/5.0 (Linux; Android 15) Chrome/131 Mobile Safari/537";
  const signIns = [
    { id: "mac", device: mac, lastSeenAt: 5_000, current: true },
    { id: "fold", device: android, lastSeenAt: 4_000, current: false },
    { id: "old", device: mac, lastSeenAt: 1_000, current: false },
  ];
  const client = (clientId: string, extra: Partial<Parameters<typeof deviceListModel>[1] extends readonly (infer C)[] | undefined ? C : never>) =>
    ({ clientId, userAgent: mac, connectedAt: 100, activeAt: 100, session: null, thisTab: false, ...extra });

  it("shows one row per sign-in, with the session of its most recently used window", () => {
    const model = deviceListModel(signIns, [
      client("here", { loginId: "mac", thisTab: true, activeAt: 100, session: { id: "a", title: "Session A" } }),
      client("other-window", { loginId: "mac", activeAt: 900, session: { id: "b", title: "Session B" } }),
      client("fold-old", { loginId: "fold", activeAt: 200, session: { id: "c", title: "Session C" } }),
      client("fold-new", { loginId: "fold", activeAt: 300, session: { id: "d", title: "Session D" } }),
      client("fold-overview", { loginId: "fold", activeAt: 999 }),
      client("script", { tokenId: "token-1" }),
      client("script-again", { tokenId: "token-1" }),
    ]);
    expect(model.rows.map(row => [row.name, row.connected, row.session?.title, row.session?.here])).toEqual([
      // The window showing the list wins on its own device, even when another window is newer.
      ["Mac · Chrome", true, "Session A", true],
      ["Android · Chrome", true, "Session D", false],
      ["Mac · Chrome", false, undefined, undefined],
    ]);
    expect(model.rows.map(row => row.kind)).toEqual(["laptop", "smartphone", "laptop"]);
    expect(model.rows.every(row => row.signIn)).toBe(true);
    expect(model).toMatchObject({ unit: "devices", connected: 2, known: true, connectedTokens: 1 });
    expect(deviceCountLabel(model)).toBe("2 of 3 connected");
  });

  it("does not claim that nobody is connected before the server has answered", () => {
    const model = deviceListModel(signIns, undefined);
    expect(model).toMatchObject({ known: false, connected: 0 });
    expect(deviceCountLabel(model)).toBe("3");
    expect(deviceCountLabel(deviceListModel(signIns.slice(0, 1), [client("here", { loginId: "mac", thisTab: true })]))).toBe("1 connected");
  });

  it("lists connections one by one when there are no sign-ins to group them", () => {
    const model = deviceListModel([], [
      client("here", { thisTab: true, session: { id: "a", title: "Session A" } }),
      client("phone", { userAgent: android, session: { id: "b", title: "Session B" } }),
      client("script", { tokenId: "token-1" }),
    ]);
    expect(model.rows.map(row => [row.name, row.current, row.session?.title, Boolean(row.signIn)])).toEqual([
      ["Mac · Chrome", true, "Session A", false],
      ["Android · Chrome", false, "Session B", false],
    ]);
    expect(model.unit).toBe("connections");
    expect(deviceCountLabel(model)).toBe("2 connections");
    expect(deviceCountLabel(deviceListModel([], [client("here", { thisTab: true })]))).toBe("1 connection");
  });

  it("writes recent visits as an age and older ones as a date", () => {
    const now = new Date(2026, 11, 16, 12, 0, 0).getTime();
    expect(lastSeenLabel(now - 20_000, now)).toBe("just now");
    expect(lastSeenLabel(now - 5 * 60_000, now)).toBe("5m ago");
    expect(lastSeenLabel(now - 2 * 3_600_000, now)).toBe("2h ago");
    expect(lastSeenLabel(now + 60_000, now)).toBe("just now");
    expect(lastSeenLabel(new Date(2026, 11, 10).getTime(), now)).toBe(new Date(2026, 11, 10).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
    expect(lastSeenLabel(new Date(2025, 11, 10).getTime(), now)).toContain("2025");
  });
});
