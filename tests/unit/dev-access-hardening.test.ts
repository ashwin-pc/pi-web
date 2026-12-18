import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  AuthenticatedViteUpgrades,
  resolveDevPublicAsset,
  serveAuthenticatedViteRequest,
} from "../../server/auth/devAccess.js";
import { createHostPolicy } from "../../server/auth/hostPolicy.js";
import { AuthKernel, AuthStore, hashSecret } from "../../server/auth/kernel.js";

// Synthetic, non-secret fixtures only: a temporary public directory, a
// neighbouring "outside" file, and a symlink that points out of public/.
let root: string;
let publicDir: string;
const canary = "SYNTHETIC-CANARY-outside-public";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-web-dev-public-"));
  publicDir = join(root, "public");
  await mkdir(join(publicDir, "avatars", "cat"), { recursive: true });
  await writeFile(join(publicDir, "icon.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
  await writeFile(join(publicDir, "new chat.css"), "body{}");
  await writeFile(join(publicDir, "avatars", "cat", "still.png"), "png");
  await writeFile(join(publicDir, ".hidden"), "hidden");
  await writeFile(join(root, "outside.txt"), canary);
  await writeFile(join(root, "public-sibling.txt"), canary);
  await symlink(join(root, "outside.txt"), join(publicDir, "escape.txt"));
  await symlink(root, join(publicDir, "escape-dir"));
  await symlink(join(publicDir, "icon.svg"), join(publicDir, "inside-link.svg"));
});

describe("development public asset resolution", () => {
  it("accepts canonical paths to regular files inside public/", () => {
    // Results are real paths. On macOS the temporary directory itself sits
    // behind a symlink (/var -> /private/var), which must still be accepted.
    const real = (...parts: string[]) => realpathSync(join(publicDir, ...parts));
    expect(resolveDevPublicAsset(publicDir, "/icon.svg")).toBe(real("icon.svg"));
    expect(resolveDevPublicAsset(publicDir, "/avatars/cat/still.png?v=2")).toBe(real("avatars", "cat", "still.png"));
    expect(resolveDevPublicAsset(publicDir, "/new%20chat.css")).toBe(real("new chat.css"));
    expect(resolveDevPublicAsset(publicDir, "/inside-link.svg")).toBe(real("icon.svg"));
  });

  it("rejects traversal, encoded separators and noncanonical spellings", () => {
    for (const url of [
      "/../outside.txt", "/avatars/../../outside.txt", "/%2e%2e/outside.txt", "/%2E%2E%2Foutside.txt",
      "/avatars%2f..%2f..%2foutside.txt", "/avatars%5c..%5c..%5coutside.txt", "/avatars\\..\\..\\outside.txt",
      "//icon.svg", "/avatars//cat/still.png", "/./icon.svg", "/avatars/./cat/still.png", "/icon.svg%00.png",
      "/%252e%252e/outside.txt", "/%E0%A4%A", "/.hidden", "/avatars/", "/", "",
      "/@fs/icon.svg", "/%40fs/icon.svg", "/@id/__vite-browser-external:icon.svg",
      "http://127.0.0.1/icon.svg", "*", "/escape.txt", "/escape-dir/outside.txt", "/../public-sibling.txt",
    ]) expect(resolveDevPublicAsset(publicDir, url), url).toBeUndefined();
  });
});

function request(method: string, url: string, headers: Record<string, string> = {}) {
  return { method, url, headers: { host: "127.0.0.1:8787", ...headers }, socket: { remoteAddress: "127.0.0.1" } } as any;
}

function capture() {
  const res = new PassThrough() as any;
  const chunks: Buffer[] = [];
  res.on("data", (chunk: Buffer) => chunks.push(chunk));
  res.statusCode = 0;
  res.headers = {};
  res.writeHead = vi.fn((status: number, headers: Record<string, string> = {}) => {
    res.statusCode = status;
    Object.assign(res.headers, headers);
    return res;
  });
  res.setHeader = vi.fn((name: string, value: string) => { res.headers[name.toLowerCase()] = value; });
  const body = () => new Promise<string>((resolve) => res.on("finish", () => resolve(Buffer.concat(chunks).toString())));
  return { res, body };
}

function vite() {
  return { middlewares: vi.fn((_req, res) => { res.writeHead(200, { "content-type": "text/javascript" }); res.end("export default 'vite'"); }) } as any;
}

const denyAll = { refreshConfig: vi.fn(async () => undefined), gate: vi.fn(async () => ({ ok: false })) } as any;
const contentType = (extension: string) => ({ ".svg": "image/svg+xml", ".css": "text/css" } as Record<string, string>)[extension];

describe("unauthenticated development requests", () => {
  it("serves permitted public files from disk and never invokes Vite, whatever the query", async () => {
    for (const url of ["/icon.svg", "/icon.svg?import", "/icon.svg?raw", "/icon.svg?import&url&inline", "/icon.svg?worker&import"]) {
      const server = vite();
      const { res, body } = capture();
      await serveAuthenticatedViteRequest(server, denyAll, { publicDir, hostPolicy: createHostPolicy({}, "", () => undefined), contentType }, request("GET", url), res);
      expect(await body(), url).toContain("<svg");
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toBe("image/svg+xml");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(server.middlewares).not.toHaveBeenCalled();
    }
  });

  it("answers HEAD without a body", async () => {
    const server = vite();
    const { res, body } = capture();
    await serveAuthenticatedViteRequest(server, denyAll, { publicDir, hostPolicy: createHostPolicy({}, "", () => undefined), contentType }, request("HEAD", "/icon.svg"), res);
    expect(await body()).toBe("");
    expect(res.statusCode).toBe(200);
    expect(server.middlewares).not.toHaveBeenCalled();
  });

  it("rejects modules, virtual ids, @fs reads and escapes before Vite sees them", async () => {
    for (const [url, accept] of [
      ["/src/main.ts", "*/*"], ["/@vite/client", "*/*"], ["/@id/__vite-browser-external:probe", "*/*"],
      ["/@id/__vite-optional-peer-dep:probe", "*/*"], [`/@fs${join(root, "outside.txt")}`, "*/*"],
      [`/@fs${join(root, "outside.txt")}?import&raw`, "*/*"], ["/escape.txt", "*/*"], ["/%2e%2e/outside.txt", "*/*"],
      ["/__open-in-editor?file=src/main.ts", "*/*"], ["/node_modules/.vite/deps/x.js", "*/*"], ["/", "text/html"],
    ]) {
      const server = vite();
      const { res, body } = capture();
      await serveAuthenticatedViteRequest(server, denyAll, { publicDir, hostPolicy: createHostPolicy({}, "", () => undefined), contentType }, request("GET", url, { accept }), res);
      const text = await body();
      expect(server.middlewares, url).not.toHaveBeenCalled();
      expect(text).not.toContain(canary);
      expect(res.statusCode, url).toBe(accept === "text/html" ? 302 : 401);
    }
  });

  it("does not serve public files for unsafe methods", async () => {
    const server = vite();
    const { res } = capture();
    await serveAuthenticatedViteRequest(server, denyAll, { publicDir, hostPolicy: createHostPolicy({}, "", () => undefined), contentType }, request("POST", "/icon.svg"), res);
    expect(res.statusCode).toBe(401);
    expect(server.middlewares).not.toHaveBeenCalled();
  });

  it("rejects disallowed hostnames before authentication, even with valid credentials", async () => {
    const server = vite();
    const kernel = { refreshConfig: vi.fn(), gate: vi.fn(async () => ({ ok: true, identity: { id: "token:x" }, via: "token" })) } as any;
    const { res, body } = capture();
    await serveAuthenticatedViteRequest(server, kernel, { publicDir, hostPolicy: createHostPolicy({}, "", () => undefined), contentType }, request("GET", "/src/main.ts", { host: "attacker.example:8787" }), res);
    expect(res.statusCode).toBe(403);
    expect(await body()).toContain("PI_WEB_ALLOWED_HOSTS");
    expect(kernel.gate).not.toHaveBeenCalled();
    expect(server.middlewares).not.toHaveBeenCalled();
  });

  it("passes authenticated requests, including public files with queries, to Vite", async () => {
    const server = vite();
    const kernel = { refreshConfig: vi.fn(), gate: vi.fn(async () => ({ ok: true, identity: { id: "token:x" }, via: "token" })) } as any;
    const { res, body } = capture();
    await serveAuthenticatedViteRequest(server, kernel, { publicDir, hostPolicy: createHostPolicy({}, "", () => undefined), contentType }, request("GET", "/icon.svg?import"), res);
    expect(await body()).toContain("vite");
    expect(server.middlewares).toHaveBeenCalledOnce();
  });
});

describe("HMR upgrades", () => {
  function socket() {
    return { end: vi.fn(), pause: vi.fn(), resume: vi.fn(), destroy: vi.fn() } as any;
  }

  it("rejects disallowed hostnames and unauthenticated sockets without reaching Vite", async () => {
    const hmr = new EventEmitter();
    const viteListener = vi.fn();
    hmr.on("upgrade", viteListener);
    const gate = vi.fn(async (req: any) => req.headers.cookie === "pi_web_session=ok" ? { ok: true, identity: { id: "owner" }, via: "session" } : { ok: false });
    const upgrades = new AuthenticatedViteUpgrades({ gate } as any, "http://127.0.0.1:8787", hmr as any, createHostPolicy({}, "", () => undefined));
    const base = { origin: "http://127.0.0.1:8787", "sec-websocket-protocol": "vite-hmr" };

    const rebinding = socket();
    upgrades.handle(request("GET", "/", { ...base, host: "attacker.example:8787", origin: "http://attacker.example:8787", cookie: "pi_web_session=ok" }), rebinding, Buffer.alloc(0));
    expect(rebinding.end).toHaveBeenCalledWith(expect.stringContaining("403 Forbidden"));

    const anonymous = socket();
    upgrades.handle(request("GET", "/", base), anonymous, Buffer.alloc(0));
    await vi.waitFor(() => expect(anonymous.end).toHaveBeenCalledWith(expect.stringContaining("401 Unauthorized")));

    const ping = socket();
    upgrades.handle(request("GET", "/", { ...base, "sec-websocket-protocol": "vite-ping" }), ping, Buffer.alloc(0));
    await vi.waitFor(() => expect(ping.end).toHaveBeenCalledWith(expect.stringContaining("401 Unauthorized")));
    expect(viteListener).not.toHaveBeenCalled();

    const owner = socket();
    upgrades.handle(request("GET", "/", { ...base, cookie: "pi_web_session=ok" }), owner, Buffer.alloc(0));
    await vi.waitFor(() => expect(viteListener).toHaveBeenCalledOnce());
  });
});

describe("ambient authorization and hostnames", () => {
  async function kernel(policy: "open" | "authenticated", methods: ("external" | "password")[]) {
    const store = new AuthStore(join(await mkdtemp(join(tmpdir(), "pi-web-ambient-host-")), "auth.json"));
    await store.update((state) => {
      state.config = { policy, methods };
      state.apiTokens.push({ id: "machine", name: "Machine", hash: hashSecret("synthetic-token"), createdAt: Date.now(), expiresAt: Date.now() + 60_000 });
    });
    return new AuthKernel("external", store, false, "x-verified-user", policy, methods, undefined, policy === "open", createHostPolicy({ PI_WEB_AUTH_ORIGIN: "https://pi.example.test" }, "", () => undefined));
  }

  it("refuses open-policy access for hostnames a rebinding page could use", async () => {
    const open = await kernel("open", []);
    expect(await open.gate(request("GET", "/api/state", { host: "attacker.example:8787" }))).toEqual({ ok: false, status: 403, hostRejected: true });
    expect(await open.gate(request("GET", "/api/state", { host: "" }))).toMatchObject({ ok: false, hostRejected: true });
    expect(await open.gate(request("GET", "/api/state", { host: "127.0.0.1:8787" }))).toMatchObject({ ok: true, via: "open" });
    expect(await open.gate(request("GET", "/api/state", { host: "pi.example.test" }))).toMatchObject({ ok: true, via: "open" });
  });

  it("refuses trusted-header identity on disallowed hostnames but keeps explicit credentials working", async () => {
    const external = await kernel("authenticated", ["external"]);
    expect(await external.gate(request("GET", "/api/state", { host: "attacker.example", "x-verified-user": "owner" }))).toMatchObject({ ok: false, hostRejected: true });
    expect(await external.gate(request("GET", "/api/state", { host: "pi.example.test", "x-verified-user": "owner" }))).toMatchObject({ ok: true, via: "external" });
    expect(await external.gate(request("GET", "/api/state", { host: "attacker.example" }))).toEqual({ ok: false });
    // Bearer tokens are not ambient: a rebinding page cannot know them.
    expect(await external.gate(request("GET", "/api/state", { host: "attacker.example", authorization: "Bearer synthetic-token" }))).toMatchObject({ ok: true, via: "token" });
  });
});
