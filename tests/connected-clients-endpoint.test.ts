import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { isolatedAuthEnv } from "./auth-isolation.js";
import type { ConnectedClient } from "../server/connectedClients.js";
import { AuthStore, hashSecret } from "../server/auth/kernel.js";

let child: ChildProcess | undefined;
let workspace: string;
let origin: string;
const sockets = new Set<WebSocket>();
const headers = { "x-test-user": "Owner", "x-pi-web-client-id": "endpoint-test" };
const apiSecret = "connected-clients-test-only-secret";
const loginSecret = "connected-clients-test-only-login";

beforeAll(async () => {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  const port = address.port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  workspace = await mkdtemp(join(tmpdir(), "connected-clients-test-"));
  origin = `http://127.0.0.1:${port}`;
  await new AuthStore(join(workspace, "auth.json")).update(state => {
    state.apiTokens.push({ id: "terminal", name: "Terminal", hash: hashSecret(apiSecret), createdAt: Date.now(), expiresAt: Date.now() + 60_000 });
    state.sessions.push({ hash: hashSecret(loginSecret), identity: { id: "owner", displayName: "Owner" }, method: "password", device: "Test browser", createdAt: Date.now(), lastSeenAt: Date.now(), expiresAt: Date.now() + 60_000 });
  });
  const output: string[] = [];
  child = spawn(process.execPath, ["--import", "tsx", "server.ts"], {
    cwd: process.env.PI_WEB_TEST_SOURCE_ROOT || new URL("..", import.meta.url).pathname,
    env: {
      ...isolatedAuthEnv(), PI_WEB_DEV: "0", NODE_ENV: "test", PI_WEB_MOCK: "1",
      HOST: "127.0.0.1", PORT: String(port), PI_WEB_CWD: workspace,
      PI_WEB_AUTH_MODE: "external", PI_WEB_AUTH_TRUSTED_HEADER: "x-test-user", PI_WEB_AUTH_ORIGIN: origin,
      PI_WEB_AUTH_STORE: join(workspace, "auth.json"),
      PI_WEB_SETTINGS_FILE: join(workspace, "settings.json"),
      PI_WEB_SESSION_UI_STATE_FILE: join(workspace, "ui.json"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", data => output.push(String(data)));
  child.stderr?.on("data", data => output.push(String(data)));
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(output.join(""));
    if (await fetch(`${origin}/api/connected-clients`, { headers }).then(response => response.ok).catch(() => false)) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`Server did not start: ${output.join("")}`);
}, 20_000);

afterAll(async () => {
  for (const socket of sockets) socket.terminate();
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await once(child, "exit");
  }
  if (workspace) await rm(workspace, { recursive: true, force: true });
});

async function connect(clientId?: string, sessionId = "mock-current", authHeaders: Record<string, string> = headers) {
  const response = await fetch(`${origin}/api/ws-ticket`, { method: "POST", headers: { ...authHeaders, ...(authHeaders.authorization ? {} : { origin }) } });
  expect(response.status).toBe(201);
  const { ticket } = await response.json() as { ticket: string };
  const query = new URLSearchParams({ ticket, sessionId, ...(clientId ? { clientId } : {}) });
  const socket = new WebSocket(`${origin.replace("http:", "ws:")}/ws?${query}`, { origin, headers: { "user-agent": "Test API client", "x-forwarded-for": "198.51.100.1" } });
  sockets.add(socket);
  await new Promise<void>((resolve, reject) => {
    socket.on("message", data => { if (JSON.parse(String(data)).type === "hello") resolve(); });
    socket.once("error", reject);
  });
  return socket;
}
const snapshot = async (id = "tab-a") => {
  const response = await fetch(`${origin}/api/connected-clients`, { headers: { ...headers, "x-pi-web-client-id": id } });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return await response.json() as { ok: boolean; clients: ConnectedClient[] };
};

describe("GET /api/connected-clients", () => {
  it("requires authentication", async () => {
    expect((await fetch(`${origin}/api/connected-clients`)).status).toBe(401);
    expect(await snapshot()).toEqual({ ok: true, clients: [] });
  });

  it("returns distinct clients, their sessions and the ids that link them to a sign-in or token, without credentials", async () => {
    const a = await connect("tab-a");
    const duplicate = await connect("tab-a");
    const b = await connect("tab-b", "mock-older");
    const api = await connect(undefined, "mock-current", { authorization: `Bearer ${apiSecret}` });
    const login = await connect("tab-login", "mock-current", { cookie: `pi_web_session=${loginSecret}`, "x-pi-web-client-id": "tab-login" });
    const data = await snapshot();
    expect(data.ok).toBe(true);
    expect(data.clients).toHaveLength(4);
    const tabA = data.clients.find(client => client.clientId === "tab-a")!;
    expect(tabA).toEqual({
      clientId: "tab-a", thisTab: true, userAgent: "Test API client", connectedAt: expect.any(Number), activeAt: expect.any(Number),
      session: { id: "mock-current", title: "Current mock session" },
    });
    expect(data.clients.find(client => client.clientId === "tab-b")).toMatchObject({ thisTab: false, session: { id: "mock-older", title: "Older mock session" } });
    expect(data.clients.find(client => client.clientId.startsWith("socket:"))).toMatchObject({ tokenId: "terminal", session: null, thisTab: false });
    // A browser sign-in carries the same id the Security page lists for it.
    const security = await (await fetch(`${origin}/api/auth/security`, { headers: { cookie: `pi_web_session=${loginSecret}` } })).json() as { sessions: Array<{ id: string; current: boolean }> };
    expect(security.sessions.filter(session => session.current)).toHaveLength(1);
    expect(data.clients.find(client => client.clientId === "tab-login")).toMatchObject({ loginId: security.sessions.find(session => session.current)!.id });
    expect(JSON.stringify(data)).not.toMatch(/sessionHash|ticket|csrf|authorization|Bearer|127\.0\.0\.1|198\.51/);
    expect(JSON.stringify(data)).not.toContain(apiSecret);
    expect(JSON.stringify(data)).not.toContain(loginSecret);
    expect(JSON.stringify(data)).not.toContain(hashSecret(loginSecret));
    expect((await snapshot("tab-b")).clients.filter(client => client.thisTab).map(client => client.clientId)).toEqual(["tab-b"]);

    const switched = await fetch(`${origin}/api/sessions/open`, {
      method: "POST", headers: { ...headers, "x-pi-web-client-id": "tab-a", origin, "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "mock-older" }),
    });
    expect(switched.status).toBe(200);
    const switchedTab = (await snapshot()).clients.find(client => client.clientId === "tab-a")!;
    expect(switchedTab.session?.id).toBe("mock-older");
    // Opening a session is what makes a window the device's most recent one.
    expect(switchedTab.activeAt).toBeGreaterThanOrEqual(tabA.activeAt);
    expect(switchedTab.activeAt).toBeGreaterThanOrEqual(data.clients.find(client => client.clientId === "tab-b")!.activeAt);
    for (const socket of [a, duplicate, b, api, login]) socket.close();
    await expect.poll(async () => (await snapshot()).clients).toEqual([]);
    // HTTP-only viewer activity does not appear as a connected device.
    await fetch(`${origin}/api/state?sessionId=mock-current`, { headers });
    expect((await snapshot()).clients).toEqual([]);
  });
});
