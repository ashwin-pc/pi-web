import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthStore, hashSecret } from "../server/auth/kernel.js";
import { isolatedAuthEnv } from "./auth-isolation.js";

// Security regression tests for the embedded Vite development server
// (CVE-2026-140097 / GHSA-p4f5-76q4-ffq7 and its exploitation preconditions).
// Every instance is isolated: temporary auth store, synthetic credentials,
// loopback ports, and a synthetic canary file outside the project root. The
// only "exploit" request is the advisory's own file-read PoC aimed at that
// canary; it executes nothing and reads nothing else.

const projectRoot = new URL("..", import.meta.url).pathname;
const probe = join(projectRoot, "tests", "fixtures", "vite-import-probe.mjs");
const token = "synthetic-vite-security-token";
const bearer = { authorization: `Bearer ${token}` };
const canaryText = "SYNTHETIC-CANARY-not-a-secret";
const processes = new Set<ChildProcess>();

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

type Reply = { status: number; headers: IncomingHttpHeaders; body: string };
function get(target: { port?: number; socketPath?: string }, path: string, headers: Record<string, string> = {}, method = "GET", setHost = true): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", ...target, path, method, headers, setHost }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.setTimeout(15_000, () => req.destroy(new Error(`Timed out: ${path}`)));
    req.on("error", reject);
    req.end();
  });
}

function upgrade(url: string, protocol: string, options: { origin?: string; headers?: Record<string, string> }): Promise<number | "open" | "closed"> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, protocol, options);
    const timer = setTimeout(() => { ws.terminate(); reject(new Error(`Upgrade timed out: ${url}`)); }, 10_000);
    ws.once("unexpected-response", (_req, res) => { clearTimeout(timer); resolve(res.statusCode || 0); ws.terminate(); });
    ws.once("open", () => { clearTimeout(timer); ws.close(); resolve("open"); });
    // A dropped connection (no HTTP response at all) is also a refusal.
    ws.once("error", () => { clearTimeout(timer); resolve("closed"); });
  });
}

/** Linux only: TCP ports a process is listening on, from /proc. */
function listeningPorts(pid: number): number[] | undefined {
  if (process.platform !== "linux") return undefined;
  const inodes = new Set<string>();
  for (const fd of readdirSync(`/proc/${pid}/fd`)) {
    try {
      const match = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`));
      if (match) inodes.add(match[1]);
    } catch { /* fd closed while listing */ }
  }
  const ports: number[] = [];
  for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    if (!existsSync(table)) continue;
    for (const line of readFileSync(table, "utf8").split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields[3] === "0A" && inodes.has(fields[9])) ports.push(parseInt(fields[1].split(":")[1], 16));
    }
  }
  return ports.sort((a, b) => a - b);
}

async function startInstance(options: { dev: boolean; open?: boolean; tunnel?: boolean }) {
  const publicPort = await freePort();
  const childPort = await freePort();
  const home = await mkdtemp(join(tmpdir(), "pi-web-vite-security-"));
  const store = new AuthStore(join(home, "auth.json"));
  await store.update((state) => {
    state.config = options.open ? { policy: "open", methods: [] } : { policy: "authenticated", methods: ["external"] };
    state.apiTokens.push({ id: "synthetic", name: "Synthetic", hash: hashSecret(token), createdAt: Date.now(), expiresAt: Date.now() + 600_000 });
  });
  const origin = `http://127.0.0.1:${publicPort}`;
  const probeFile = join(home, "vite-imports.txt");
  const socketPath = join(home, "tunnel.sock");
  const env: NodeJS.ProcessEnv = {
    ...isolatedAuthEnv(),
    HOST: "127.0.0.1",
    PORT: String(publicPort),
    PI_WEB_CHILD_PORT: String(childPort),
    PI_WEB_HOME: home,
    PI_WEB_AUTH_STORE: store.path,
    PI_WEB_AUTH_ORIGIN: origin,
    PI_WEB_ALLOWED_HOSTS: ".allowed.test",
    PI_WEB_MOCK: "1",
    PI_WEB_NO_SESSION: "1",
    PI_WEB_DEV: options.dev ? "1" : "0",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --import ${probe}`.trim(),
    PI_WEB_TEST_IMPORT_PROBE: probeFile,
    ...(options.open
      ? { PI_WEB_AUTH_MODE: "none", PI_WEB_AUTH_POLICY: "open", PI_WEB_AUTH_METHODS: "" }
      : {
          PI_WEB_AUTH_MODE: "external",
          PI_WEB_AUTH_POLICY: "authenticated",
          PI_WEB_AUTH_METHODS: "external",
          PI_WEB_AUTH_TRUSTED_HEADER: "x-verified-user",
          PI_WEB_AUTH_PROXY_PEERS: "127.0.0.1",
        }),
    ...(options.tunnel ? { PI_WEB_TUNNEL_SOCKET: socketPath } : {}),
  };
  let output = "";
  const child = spawn(process.execPath, ["--import", "tsx", "supervisor.ts"], { cwd: projectRoot, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout?.on("data", (chunk) => { output += chunk; });
  child.stderr?.on("data", (chunk) => { output += chunk; });
  processes.add(child);
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`Instance exited early:\n${output}`);
    const ready = await get({ port: publicPort }, "/api/state", bearer).catch(() => undefined);
    if (ready?.status === 200 && (!options.dev || output.includes("Mode: development"))) break;
    if (Date.now() > deadline) throw new Error(`Instance did not start:\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const status = JSON.parse((await get({ port: publicPort }, "/__supervisor/status", bearer)).body) as { childPid: number };
  return { publicPort, childPort, origin, home, probeFile, socketPath, childPid: status.childPid, output: () => output };
}

async function stopAll() {
  await Promise.all([...processes].map((child) => new Promise<void>((resolve) => {
    processes.delete(child);
    if (child.exitCode !== null) return resolve();
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 5_000);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
    child.kill("SIGTERM");
  })));
}

let canary: string;
beforeAll(async () => {
  const outside = await mkdtemp(join(tmpdir(), "pi-web-vite-canary-"));
  canary = join(outside, "decoy-secret.txt");
  await writeFile(canary, `${canaryText}\n`);
});
afterAll(stopAll);

describe("development mode: Vite only behind pi-web authentication", () => {
  let dev: Awaited<ReturnType<typeof startInstance>>;
  const pub = () => ({ port: dev.publicPort });
  const child = () => ({ port: dev.childPort });

  beforeAll(async () => { dev = await startInstance({ dev: true, tunnel: true }); }, 90_000);

  const viteSurfaces = () => [
    "/@vite/client", "/@vite/env", "/src/main.ts", "/src/main.ts?import", "/index.html", "/artifact-preview.html",
    "/@id/__vite-browser-external:probe", "/@id/__vite-optional-peer-dep:probe", "/@id/__x00__virtual:pwa-register",
    `/@fs${canary}`, `/@fs${canary}?import&raw`, `/@fs${canary}?raw`, `/@fs${canary}?worker&import`,
    "/node_modules/.vite/deps/_metadata.json", "/__open-in-editor?file=src/main.ts", "/dev-sw.js?dev-sw",
    "/vite.config.ts", "/package.json", "/.env", "/server.ts?raw",
  ];

  it("rejects unauthenticated transform, module, filesystem and tooling requests", async () => {
    for (const target of [pub(), child()]) {
      for (const path of viteSurfaces()) {
        const reply = await get(target, path);
        expect(reply.status, `${target.port} ${path}`).toBe(401);
        expect(reply.body).not.toContain(canaryText);
      }
      const html = await get(target, "/", { accept: "text/html" });
      expect(html.status).toBe(302);
      expect(html.headers.location).toBe("/api/auth/login");
    }
  });

  it("rejects encoded and noncanonical spellings of protected paths", async () => {
    for (const path of [
      "/%40vite/client", "/%40id/__vite-browser-external:probe", "/%40fs" + canary, "//src/main.ts", "/./src/main.ts",
      "/pwa-192x192.png/../src/main.ts", "/avatars/..%2f..%2fsrc%2fmain.ts", "/avatars/%2e%2e/%2e%2e/src/main.ts",
      "/pwa-192x192.png%00.js", "/pwa-192x192.png%2f..%2f..%2fpackage.json", "/%2e%2e/%2e%2e" + canary,
      "/avatars\\..\\..\\package.json", "/src/main.ts%3Fraw", `http://127.0.0.1:${dev.publicPort}/src/main.ts`,
      `http://attacker.example/@fs${canary}`,
    ]) {
      const reply = await get(pub(), path);
      expect([400, 401, 404], path).toContain(reply.status);
      expect(reply.body).not.toContain(canaryText);
      expect(reply.body).not.toContain("import.meta");
    }
  });

  it("serves login assets from public/ without Vite and without interpreting queries", async () => {
    for (const [path, type] of [
      ["/pwa-192x192.png", "image/png"], ["/new-chat-animation.css", "text/css; charset=utf-8"],
      ["/avatars/current-pi/still.png", "image/png"], ["/avatars/current-pi/new-session.apng", "image/apng"], ["/icon.svg", "image/svg+xml"],
    ]) {
      const reply = await get(pub(), path);
      expect(reply.status, path).toBe(200);
      expect(reply.headers["content-type"]).toBe(type);
      expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    }
    for (const path of ["/icon.svg?import", "/icon.svg?raw", "/icon.svg?url&inline&import"]) {
      const reply = await get(pub(), path);
      expect(reply.status, path).toBe(200);
      expect(reply.headers["content-type"]).toBe("image/svg+xml");
      expect(reply.body.startsWith("<svg") || reply.body.startsWith("<?xml")).toBe(true);
      expect(reply.body).not.toContain("export default");
    }
    expect((await get(pub(), "/icon.svg", {}, "HEAD")).status).toBe(200);
    expect((await get(pub(), "/icon.svg", {}, "POST")).status).toBe(401);
  });

  it("keeps authenticated development workflows working", async () => {
    const module = await get(pub(), "/src/main.ts", bearer);
    expect(module.status).toBe(200);
    expect(module.headers["content-type"]).toContain("javascript");
    const html = await get(pub(), "/", { ...bearer, accept: "text/html" });
    expect(html.status).toBe(200);
    expect(html.body).toContain("/@vite/client");
    expect((await get(pub(), "/src/main.ts?import", bearer)).status).toBe(200);
    const publicAsset = await get(pub(), "/icon.svg", bearer);
    expect(publicAsset.status).toBe(200);
    expect(publicAsset.headers["content-type"]).toContain("image/svg+xml");
    expect((await get(pub(), "/dev-sw.js?dev-sw", bearer)).status).toBe(200);
    expect((await get({ socketPath: dev.socketPath }, "/src/main.ts", { host: `127.0.0.1:${dev.publicPort}`, "x-verified-user": "synthetic-owner" })).status).toBe(200);
  });

  it("keeps Vite's filesystem boundary and the CVE-2026-140097 patch effective for authenticated callers", async () => {
    expect((await get(pub(), `/@fs${canary}`, bearer)).status).toBe(403);
    // The advisory's PoC, aimed only at the synthetic canary. Patched Vite
    // escapes the id, so the canary never joins the module graph.
    // Only newline, space and backtick are percent-encoded on the wire, as in
    // the advisory. Fully encoding the id (encodeURIComponent) does not reach
    // the vulnerable code path on Vite 7.3.2, so it would prove nothing.
    const payload = `\`);}});\nimport '/@fs${canary}';\nvar z=new Proxy({}, {get(_, key) {throw new Error(\``;
    const injected = "/@id/__vite-browser-external:" + payload.replace(/\n/g, "%0A").replace(/ /g, "%20").replace(/`/g, "%60") + "?import";
    expect((await get(pub(), injected, bearer)).status).toBe(200);
    for (const path of [`/@fs${canary}`, `/@fs${canary}?import`, `/@fs${canary}?raw`]) {
      const reply = await get(pub(), path, bearer);
      expect(reply.body, path).not.toContain(canaryText);
    }
    for (const path of ["/@fs/../.." + canary, "/..%2f..%2f" + canary, "/%2e%2e/%2e%2e" + canary]) {
      expect((await get(pub(), path, bearer)).body, path).not.toContain(canaryText);
    }
  });

  it("rejects disallowed Host names and spoofed forwarding headers, even with valid credentials", async () => {
    for (const headers of [
      { host: "attacker.example" }, { host: `attacker.example:${dev.publicPort}` }, { host: "127.0.0.1.attacker.example" },
      { host: "localhost.attacker.example" }, { host: "allowed.test.attacker.example" },
      { host: `127.0.0.1:${dev.publicPort}`, "x-forwarded-host": "attacker.example" },
    ]) {
      const reply = await get(pub(), "/src/main.ts", { ...bearer, ...headers });
      expect(reply.status, JSON.stringify(headers)).toBe(403);
      expect(reply.body).toContain("PI_WEB_ALLOWED_HOSTS");
    }
    // Hostname checks defend browsers against DNS rebinding; browsers always
    // send Host. A hostless request at the child still fails closed.
    expect((await get(child(), "/src/main.ts", { ...bearer, host: "" }, "GET", false)).status).not.toBe(200);
    expect((await get(pub(), "/src/main.ts", { ...bearer, host: "dev.allowed.test" })).status).toBe(200);
    expect((await get(pub(), "/src/main.ts", { ...bearer, host: `localhost:${dev.publicPort}` })).status).toBe(200);
    expect((await get(child(), "/src/main.ts", { ...bearer, host: "attacker.example" })).status).toBe(403);
  });

  it("does not trust caller-supplied identity or supervisor provenance headers", async () => {
    const forged = {
      "x-verified-user": "synthetic-owner",
      "x-pi-web-peer": "127.0.0.1",
      "x-pi-web-tunnel": "1",
      "x-pi-web-supervisor-secret": "synthetic-guess",
      "x-forwarded-for": "127.0.0.1",
    };
    // The trusted header only counts on the tunnel socket.
    expect((await get(pub(), "/src/main.ts", forged)).status).toBe(401);
    expect((await get(child(), "/src/main.ts", forged)).status).toBe(401);
    expect((await get(child(), "/src/main.ts", { "x-verified-user": "synthetic-owner" })).status).toBe(401);
    expect((await get({ socketPath: dev.socketPath }, "/src/main.ts", { host: "attacker.example", "x-verified-user": "synthetic-owner" })).status).toBe(403);
  });

  it("accepts HMR only through the authenticated server on an allowed host", { timeout: 60_000 }, async () => {
    const client = await get(pub(), "/@vite/client", bearer);
    const wsToken = /const wsToken = "([^"]+)"/.exec(client.body)?.[1];
    expect(wsToken).toBeTruthy();
    for (const port of [dev.publicPort, dev.childPort]) {
      const url = `ws://127.0.0.1:${port}/?token=${encodeURIComponent(wsToken!)}`;
      expect(await upgrade(url, "vite-hmr", { origin: dev.origin }), `${port} anonymous`).toBe(401);
      expect(await upgrade(url, "vite-ping", { origin: dev.origin }), `${port} ping`).toBe(401);
      expect(await upgrade(url, "vite-hmr", { origin: "http://attacker.example", headers: bearer }), `${port} origin`).toBe(403);
      expect(await upgrade(url, "vite-hmr", { origin: dev.origin, headers: { ...bearer, host: "attacker.example" } }), `${port} host`).toBe(403);
      expect(await upgrade(url, "vite-hmr", { origin: dev.origin, headers: bearer }), `${port} owner`).toBe("open");
    }
    // Vite's own ws server is never reachable on a separate port.
    expect(await upgrade(`ws://127.0.0.1:24678/?token=${encodeURIComponent(wsToken!)}`, "vite-hmr", { origin: dev.origin, headers: bearer }).catch(() => "closed")).not.toBe("open");
  });

  it("opens no listener besides the supervised child port", () => {
    const ports = listeningPorts(dev.childPid);
    if (!ports) return;
    expect(ports).toEqual([dev.childPort]);
  });

  it("loads Vite only in development mode (positive control for the import probe)", () => {
    expect(readFileSync(dev.probeFile, "utf8")).toContain("vite");
  });
});

describe("production mode: no Vite development functionality", () => {
  let prod: Awaited<ReturnType<typeof startInstance>>;
  beforeAll(async () => { prod = await startInstance({ dev: false, open: true }); }, 90_000);

  it("never resolves the vite package", () => {
    expect(prod.output()).toContain("Mode: production");
    const imports = existsSync(prod.probeFile) ? readFileSync(prod.probeFile, "utf8") : "";
    expect(imports).toBe("");
  });

  it("serves no Vite endpoints or HMR, even under the open policy", { timeout: 60_000 }, async () => {
    for (const port of [prod.publicPort, prod.childPort]) {
      for (const path of ["/@vite/client", "/src/main.ts", "/@id/__vite-browser-external:probe", `/@fs${canary}`, "/__open-in-editor?file=x", "/vite.config.ts"]) {
        const reply = await get({ port }, path, bearer);
        expect(reply.status, `${port} ${path}`).toBe(404);
        expect(reply.body).not.toContain(canaryText);
      }
      expect(await upgrade(`ws://127.0.0.1:${port}/`, "vite-hmr", { origin: prod.origin })).not.toBe("open");
    }
  });

  it("refuses open-policy API access from DNS-rebinding hostnames", async () => {
    for (const port of [prod.publicPort, prod.childPort]) {
      const rebinding = await get({ port }, "/api/state", { host: `attacker.example:${prod.publicPort}` });
      expect(rebinding.status).toBe(403);
      expect(rebinding.body).toContain("PI_WEB_ALLOWED_HOSTS");
      expect((await get({ port }, "/api/files/tree", { host: "attacker.example" })).status).toBe(403);
      expect((await get({ port }, "/api/state", { host: `127.0.0.1:${prod.publicPort}` })).status).toBe(200);
    }
    // Without configured proxy peers a caller cannot rewrite Host.
    expect((await get({ port: prod.publicPort }, "/api/state", { "x-forwarded-host": "attacker.example" })).status).toBe(200);
  });
});
