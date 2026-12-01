import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initializeAuth } from "../../server/auth/bootstrap.js";
import { AuthKernel, AuthStore, hashSecret, type ApiTokenRecord } from "../../server/auth/kernel.js";
import { handleSecurityRoute } from "../../server/auth/security.js";

const exec = promisify(execFile);
const directories: string[] = [];
const DAY = 86_400_000;
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-print-token-"));
  directories.push(dir);
  return new AuthStore(join(dir, "auth.json"));
}
function cli(store: AuthStore, ...args: string[]) {
  return exec(process.execPath, ["bin/pi-web.js", "auth", ...args], {
    env: { ...process.env, PI_WEB_AUTH_STORE: store.path },
  });
}
const request = (token: string) => ({ headers: { authorization: `Bearer ${token}` }, url: "/api/sessions" }) as any;
const record = (id: string, expiresAt: number, revokedAt?: number): ApiTokenRecord => ({
  id, name: id, hash: hashSecret(id), createdAt: expiresAt - DAY, expiresAt, revokedAt,
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe("auth print-token", () => {
  it("prints only a token, persists only its hash, and works immediately in an existing kernel", async () => {
    const store = await fixture();
    const kernel = new AuthKernel("passkey", store);
    const { stdout, stderr } = await cli(store, "print-token", "--name", "local-script");
    expect(stderr).toBe("");
    expect(stdout).toMatch(/^piw_[A-Za-z0-9_-]+\n$/);
    const raw = stdout.trim();
    const state = await store.read();
    expect(state.apiTokens).toHaveLength(1);
    const token = state.apiTokens[0];
    expect(token).toMatchObject({ name: "local-script", hash: hashSecret(raw) });
    expect(token.expiresAt - token.createdAt).toBe(60 * 60_000);
    expect(await readFile(store.path, "utf8")).not.toContain(raw);
    expect(await kernel.gate(request(raw))).toMatchObject({ ok: true, via: "token", identity: { id: `token:${token.id}` } });
    const clock = vi.spyOn(Date, "now").mockReturnValue(token.expiresAt - 1);
    expect((await kernel.gate(request(raw))).ok).toBe(true);
    clock.mockReturnValue(token.expiresAt);
    expect((await kernel.gate(request(raw))).ok).toBe(false);
  });

  it("allows concurrent same-name callers and ordinary CLI revocation", async () => {
    const store = await fixture();
    const kernel = new AuthKernel("passkey", store);
    const results = await Promise.all([5, 1440].map(minutes => cli(store, "print-token", "--name", "shared", "--minutes", String(minutes))));
    const raws = results.map(result => result.stdout.trim());
    expect(raws[0]).not.toBe(raws[1]);
    const tokens = (await store.read()).apiTokens;
    expect(tokens).toHaveLength(2);
    expect(tokens.map(token => token.expiresAt - token.createdAt).sort((a, b) => a - b)).toEqual([5 * 60_000, 1440 * 60_000]);
    for (const raw of raws) expect((await kernel.gate(request(raw))).ok).toBe(true);
    const revoked = tokens.find(token => token.hash === hashSecret(raws[0]))!;
    await cli(store, "token-revoke", revoked.id);
    expect((await kernel.gate(request(raws[0]))).ok).toBe(false);
    expect((await kernel.gate(request(raws[1]))).ok).toBe(true);
  });

  it.each([
    [], ["--name"], ["--name", " "], ["--minutes", "60"],
    ["--name", "x", "--minutes"],
    ...["4", "1441", "0", "-1", "5.5", "NaN", "Infinity", "1e2", "0x10", ""].map(n => ["--name", "x", "--minutes", n]),
    ["--name", "x", "--unknown", "5"],
    ["--name", "x", "--minutes", "5", "--minutes", "10"],
  ])("rejects invalid arguments without stdout or writes: %j", async (...args: string[]) => {
    const store = await fixture();
    await expect(cli(store, "print-token", ...args)).rejects.toMatchObject({ code: 1, stdout: "", stderr: expect.stringMatching(/required|requires|integer|option/) });
    expect((await store.read()).apiTokens).toEqual([]);
  });

  it("reports storage failures on stderr without leaking a token", async () => {
    const store = await fixture();
    await mkdir(store.path);
    await expect(cli(store, "print-token", "--name", "x")).rejects.toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("EISDIR") });
  });
});

describe("API token retention", () => {
  it("prunes tokens dead for more than seven days on writes, retaining boundary and live records", async () => {
    const store = await fixture();
    const now = Date.now(), cutoff = now - 7 * DAY;
    vi.spyOn(Date, "now").mockReturnValue(now);
    await store.update(state => {
      state.apiTokens = [
        record("live", now + DAY),
        record("expired-recently", now - 1),
        record("expired-boundary", cutoff),
        record("expired-old", cutoff - 1),
        record("revoked-recently", now + DAY, now - 1),
        record("revoked-boundary", now + DAY, cutoff),
        record("revoked-old", now + DAY, cutoff - 1),
        record("expired-old-revoked-recently", cutoff - 1, now - 1),
      ];
    });
    expect((await store.read()).apiTokens.map(token => token.id)).toEqual([
      "live", "expired-recently", "expired-boundary", "revoked-recently", "revoked-boundary",
    ]);
    vi.mocked(Date.now).mockReturnValue(now + 7 * DAY + 1);
    await store.update(() => {});
    expect((await store.read()).apiTokens.map(token => token.id)).toEqual(["live"]);
  });

  it.each(["expired", "revoked"])("keeps a legacy token-only instance configured after the last %s token is pruned", async kind => {
    const store = await fixture();
    const now = Date.now();
    // Write a legacy store without the durable setup marker.
    await writeFile(store.path, JSON.stringify({ version: 1, credentials: [], sessions: [], apiTokens: [
      record("last", kind === "expired" ? now - 8 * DAY : now + DAY, kind === "revoked" ? now - 8 * DAY : undefined),
    ] }));
    await store.update(() => {});
    const saved = await store.read();
    expect(saved.apiTokens).toEqual([]);
    expect(saved.apiTokensConfigured).toBe(true);
    // Reopen it as a fresh process would; no in-memory state may be needed.
    const reopened = new AuthStore(store.path);
    expect(await initializeAuth(new AuthKernel("passkey", reopened), "http://localhost:8787", false)).toBeUndefined();
    expect((await reopened.read()).bootstrap).toBeUndefined();
  });

  it("does not prune records or persist setup history on a no-op update", async () => {
    const store = await fixture();
    const original = JSON.stringify({ version: 1, credentials: [], sessions: [], apiTokens: [record("old", Date.now() - 8 * DAY)] });
    await writeFile(store.path, original);
    await store.update(() => false);
    expect(await readFile(store.path, "utf8")).toBe(original);
  });

  it("still bootstraps genuinely new instances", async () => {
    const store = await fixture();
    await store.update(() => {});
    expect(await initializeAuth(new AuthKernel("passkey", store), "http://localhost:8787", false)).toContain("/api/auth/bootstrap?token=");
  });

  it("hides expired and revoked tokens from Security inventory without deleting recent history", async () => {
    const store = await fixture();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    await store.update(state => {
      state.apiTokens = [record("live", now + DAY), record("expired", now - 1), record("boundary", now), record("revoked", now + DAY, now - 1)];
    });
    const kernel = new AuthKernel("passkey", store);
    const auth = await kernel.gate(request("live"));
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;
    const req = { ...request("live"), method: "GET", url: "/api/auth/security" };
    const res = { body: "", writeHead() {}, setHeader() {}, end(body: string) { this.body = body; } } as any;
    await handleSecurityRoute(req, res, new URL("http://localhost/api/auth/security"), auth, kernel, store, {} as any);
    expect(JSON.parse(res.body).apiTokens).toEqual([expect.objectContaining({ id: "live" })]);
    expect(JSON.parse(res.body).apiTokens[0]).not.toHaveProperty("hash");
    expect((await store.read()).apiTokens).toHaveLength(4);
    let status = 0;
    const mutationRes = { writeHead(code: number) { status = code; }, setHeader() {}, end() {} } as any;
    await handleSecurityRoute({ ...req, method: "POST", url: "/api/auth/tokens" }, mutationRes, new URL("http://localhost/api/auth/tokens"), auth, kernel, store, {} as any);
    expect(status).toBe(403);
  });
});
