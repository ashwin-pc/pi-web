import { isolatedAuthEnv } from "./auth-isolation.js";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { writeFile, mkdtemp, mkdir, copyFile, symlink, rm, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { supervisorDependencyFiles } from "../server/runtimePreflight.js";
import { AuthStore } from "../server/auth/kernel.js";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { mintStoredApiToken } from "./auth-fixture.js";
import { captureSupervisorReadiness, recordReadinessHttp, recordReadinessError, readinessSummary } from "./helpers/supervisorReadinessDiagnostics.js";

const projectRoot = process.env.PI_WEB_TEST_SOURCE_ROOT || new URL("..", import.meta.url).pathname;
const supervisors = new Set<ChildProcess>();

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not reserve a test port");
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

function pollingErrorCode(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const code = (current as NodeJS.ErrnoException).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

function isTransientPollingErrorCode(code: string | undefined): boolean {
  return ["ECONNREFUSED", "ECONNRESET"].includes(code || "");
}

async function waitFor<T>(
  operation: () => Promise<T | undefined>,
  supervisor: ChildProcess,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  captureSupervisorReadiness(supervisor);
  while (Date.now() < deadline) {
    let value: T | undefined;
    try {
      value = await operation();
    } catch (error) {
      const code = pollingErrorCode(error);
      recordReadinessError(supervisor, error, code);
      if (!isTransientPollingErrorCode(code)) throw error;
    }
    if (value !== undefined) return value;
    if (supervisor.exitCode !== null || supervisor.signalCode !== null) {
      throw new Error(`Supervisor exited early; ${readinessSummary(supervisor)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out after ${timeoutMs}ms; ${readinessSummary(supervisor)}`);
}

async function status(port: number, supervisor: ChildProcess, token: string, host?: string) {
  return waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/__supervisor/status`, {
      headers: { authorization: `Bearer ${token}`, ...(host ? { host } : {}) },
    });
    recordReadinessHttp(supervisor, response.status);
    if (!response.ok) return undefined;
    return response.json() as Promise<{ childPid?: number; childGeneration: number }>;
  }, supervisor);
}

async function apiReady(port: number, supervisor: ChildProcess, token: string) {
  return waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/api/state`, {
      headers: { authorization: `Bearer ${token}` },
    });
    recordReadinessHttp(supervisor, response.status);
    return response.ok ? true : undefined;
  }, supervisor);
}

async function exitOutput(supervisor: ChildProcess) {
  let output = "";
  supervisor.stdout?.on("data", chunk => { output += chunk; });
  supervisor.stderr?.on("data", chunk => { output += chunk; });
  const code = await new Promise<number | null>((resolve, reject) => {
    supervisor.once("error", reject);
    supervisor.once("exit", resolve);
  });
  return { code, output };
}

async function stopSupervisor(supervisor: ChildProcess) {
  if (supervisor.exitCode !== null || supervisor.signalCode !== null) return;
  supervisor.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      supervisor.kill("SIGKILL");
      resolve();
    }, 5_000);
    supervisor.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function rawStatus(port: number, host: string, authorization: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      host: "127.0.0.1",
      port,
      path: "/api/state",
      headers: { host, authorization },
    }, response => {
      response.resume();
      response.once("end", () => resolve(response.statusCode || 0));
    });
    request.once("error", reject);
    request.end();
  });
}

function rawRequest(
  port: number,
  options: {
    method?: string;
    path: string;
    headers: Record<string, string>;
    localAddress?: string;
  },
): Promise<{ status: number; headers: import("node:http").IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      host: "127.0.0.1",
      port,
      method: options.method,
      path: options.path,
      headers: options.headers,
      localAddress: options.localAddress,
    }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(Buffer.from(chunk)));
      response.once("end", () => resolve({
        status: response.statusCode || 0,
        headers: response.headers,
        body: Buffer.concat(chunks).toString(),
      }));
    });
    request.once("error", reject);
    request.end();
  });
}


afterEach(async () => {
  await Promise.all(Array.from(supervisors, async (supervisor) => {
    supervisors.delete(supervisor);
    await stopSupervisor(supervisor);
  }));
});

describe("pi-web supervisor", () => {
  it.each(["server.ts", "supervisor.ts", "package.json"])("recovers after an on-disk %s update; guards only supervisor manual restart", async changedFile => {
    const root = await mkdtemp(join(tmpdir(), "supervisor-update-"));
    const publicPort = await freePort();
    const childPort = await freePort();
    const authEnv = isolatedAuthEnv();
    const token = await mintStoredApiToken(new AuthStore(authEnv.PI_WEB_AUTH_STORE!), "update recovery");
    let supervisor: ChildProcess | undefined;
    try {
      for (const file of [...supervisorDependencyFiles, "package.json"]) {
        await mkdir(dirname(join(root, file)), { recursive: true });
        await copyFile(join(projectRoot, file), join(root, file));
      }
      await symlink(join(projectRoot, "node_modules"), join(root, "node_modules"), "dir");
      await writeFile(join(root, "server.ts"), `import { createServer } from 'node:http'; createServer((req,res) => { res.setHeader('content-type','application/json'); res.end('{}'); }).listen(Number(process.env.PORT), process.env.HOST);`);
      supervisor = spawn(process.execPath, ["--import", "tsx", "supervisor.ts"], {
        cwd: root,
        env: { ...authEnv, HOST: "127.0.0.1", PORT: String(publicPort), PI_WEB_CHILD_PORT: String(childPort), PI_WEB_AUTH_POLICY: "authenticated", PI_WEB_DEV: "0" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      supervisors.add(supervisor);
      await apiReady(publicPort, supervisor, token.secret);
      const initial = await status(publicPort, supervisor, token.secret);
      expect(initial).toMatchObject({ runtimeProtocol: 1 });
      for (const scope of ["full", "unknown", ""]) {
        const unsupported = await fetch(`http://127.0.0.1:${publicPort}/api/restart?scope=${scope}`, {
          method: "POST", headers: { authorization: `Bearer ${token.secret}` },
        });
        expect(unsupported.status).toBe(400);
        expect(await unsupported.json()).toMatchObject({ error: expect.stringContaining("nothing has been stopped") });
        expect(await status(publicPort, supervisor, token.secret)).toMatchObject({ childPid: initial.childPid, childGeneration: initial.childGeneration });
      }
      for (const field of ["lifecycle", "lifecycleError", "automaticFullRestartAvailable"]) expect(initial).not.toHaveProperty(field);
      if (changedFile === "package.json") {
        await writeFile(join(root, changedFile), JSON.stringify({ type: "module", version: "999.0.0" }));
      } else await appendFile(join(root, changedFile), "\n// updated on disk\n");
      const response = await fetch(`http://127.0.0.1:${publicPort}/api/restart`, {
        method: "POST", headers: { authorization: `Bearer ${token.secret}` },
      });
      expect(response.status).toBe(changedFile === "supervisor.ts" ? 409 : 202);
      if (response.status === 409) {
        expect(await response.json()).toMatchObject({ code: "FULL_RUNTIME_RESTART_REQUIRED" });
        expect((await status(publicPort, supervisor, token.secret)).childPid).toBe(initial.childPid);
      } else {
        await waitFor(async () => {
          const current = await status(publicPort, supervisor!, token.secret);
          return current.childPid && current.childPid !== initial.childPid ? current : undefined;
        }, supervisor);
        await apiReady(publicPort, supervisor, token.secret);
      }
      const beforeCrash = await status(publicPort, supervisor, token.secret);
      process.kill(beforeCrash.childPid!, "SIGKILL");
      const recovered = await waitFor(async () => {
        const current = await status(publicPort, supervisor!, token.secret);
        return current.childPid && current.childGeneration > beforeCrash.childGeneration ? current : undefined;
      }, supervisor);
      expect(recovered.childGeneration).toBe(beforeCrash.childGeneration + 1);
      await apiReady(publicPort, supervisor, token.secret);
      await new Promise(resolve => setTimeout(resolve, 1_200));
      expect((await status(publicPort, supervisor, token.secret)).childGeneration).toBe(recovered.childGeneration);
    } finally {
      if (supervisor) await stopSupervisor(supervisor);
      await rm(root, { recursive: true, force: true });
    }
  }, 20_000);

  it("retries transient fixture polling errors but surfaces permanent bind errors", async () => {
    const runningSupervisor = { exitCode: null, signalCode: null } as ChildProcess;
    let transientAttempts = 0;
    await expect(waitFor(async () => {
      transientAttempts += 1;
      if (transientAttempts === 1) {
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
        });
      }
      return "ready";
    }, runningSupervisor, 500)).resolves.toBe("ready");
    expect(transientAttempts).toBe(2);

    const bindError = Object.assign(new Error("bind EADDRNOTAVAIL"), { code: "EADDRNOTAVAIL" });
    let permanentAttempts = 0;
    await expect(waitFor(async () => {
      permanentAttempts += 1;
      throw bindError;
    }, runningSupervisor, 500)).rejects.toBe(bindError);
    expect(permanentAttempts).toBe(1);
  });

  it.each([
    {
      label: "keeps the default loopback launch usable over plain HTTP",
      configuredOrigin: undefined,
      secure: false,
    },
    {
      label: "permits non-Secure cookies for explicit HTTP loopback origins",
      configuredOrigin: "loopback",
      secure: false,
    },
  ])("$label", async ({ configuredOrigin, secure }) => {
    const publicPort = await freePort();
    const childPort = await freePort();
    const authEnv = isolatedAuthEnv();
    const explicitOrigin = configuredOrigin === "loopback"
      ? `http://localhost:${publicPort}`
      : undefined;
    const supervisor = spawn(process.execPath, ["--import", "tsx", "supervisor.ts"], {
      cwd: projectRoot,
      env: {
        ...authEnv,
        HOST: "127.0.0.1",
        PORT: String(publicPort),
        PI_WEB_CHILD_PORT: String(childPort),
        PI_WEB_AUTH_MODE: "external",
        PI_WEB_AUTH_POLICY: "authenticated",
        PI_WEB_AUTH_METHODS: "external",
        PI_WEB_AUTH_TRUSTED_HEADER: "x-amzn-tunnel-user",
        ...(explicitOrigin ? { PI_WEB_AUTH_ORIGIN: explicitOrigin } : {}),
        PI_WEB_MOCK: "1",
        PI_WEB_NO_SESSION: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    captureSupervisorReadiness(supervisor, { publicPort, childPort });
    supervisors.add(supervisor);

    const response = await waitFor(async () => {
      const candidate = await fetch(`http://127.0.0.1:${publicPort}/api/state`, {
        headers: { "x-amzn-tunnel-user": "synthetic-owner", "x-pi-web-client-id": "cookie-regression" },
      });
      recordReadinessHttp(supervisor, candidate.status);
      return candidate.ok ? candidate : undefined;
    }, supervisor);
    const setCookie = response.headers.get("set-cookie") || "";
    expect(setCookie).toContain("pi_web_session=");
    if (secure) expect(setCookie).toMatch(/;\s*Secure(?:;|$)/i);
    else expect(setCookie).not.toMatch(/;\s*Secure(?:;|$)/i);
  }, 20_000);

  it("preserves the synthetic deployment auth contract through the supervisor", async () => {
    const publicPort = await freePort();
    const childPort = await freePort();
    const authEnv = isolatedAuthEnv();
    const publicOrigin = `https://public.example.test:${publicPort}`;
    const store = new AuthStore(authEnv.PI_WEB_AUTH_STORE!);
    await store.update((state) => {
      state.config = { policy: "authenticated", methods: ["external"] };
    });
    const { secret: machineToken } = await mintStoredApiToken(store, "Machine");
    const supervisor = spawn(process.execPath, ["--import", "tsx", "supervisor.ts"], {
      cwd: projectRoot,
      env: {
        ...authEnv,
        HOST: "127.0.0.1",
        PORT: String(publicPort),
        PI_WEB_CHILD_PORT: String(childPort),
        PI_WEB_AUTH_MODE: "external",
        PI_WEB_AUTH_POLICY: "authenticated",
        PI_WEB_AUTH_METHODS: "external",
        PI_WEB_AUTH_TRUSTED_HEADER: "x-amzn-tunnel-user",
        PI_WEB_AUTH_ORIGIN: publicOrigin,
        PI_WEB_MOCK: "1",
        PI_WEB_NO_SESSION: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    supervisors.add(supervisor);
    await waitFor(async () => {
      const response = await fetch(
        `http://127.0.0.1:${publicPort}/api/state`,
        { headers: { authorization: `Bearer ${machineToken}` } },
      );
      return response.ok ? true : undefined;
    }, supervisor);

    const external = await fetch(`http://127.0.0.1:${publicPort}/api/auth/info`, {
      headers: { "x-amzn-tunnel-user": "synthetic-owner" },
    });
    expect(await external.json()).toMatchObject({
      identity: { id: "external:synthetic-owner" },
    });

    const machineHeaders = {
      authorization: `Bearer ${machineToken}`,
      "x-amzn-tunnel-user": "proxy-added-owner",
    };
    expect(
      (await fetch(`http://127.0.0.1:${publicPort}/api/state`, {
        headers: machineHeaders,
      })).status,
    ).toBe(200);
    expect(
      (await fetch(`http://127.0.0.1:${publicPort}/api/auth/authorize`, {
        method: "POST",
        headers: machineHeaders,
      })).status,
    ).toBe(200);

    const sessionResponse = await fetch(
      `http://127.0.0.1:${publicPort}/api/state`,
      {
        headers: {
          "x-amzn-tunnel-user": "synthetic-owner",
          "x-pi-web-client-id": "browser",
          "x-forwarded-proto": "http",
        },
      },
    );
    expect(sessionResponse.headers.get("set-cookie")).toContain("Secure");
    const cookie = sessionResponse.headers.get("set-cookie")!.split(";")[0];
    const browserHeaders = {
      cookie,
      origin: publicOrigin,
      "x-pi-web-client-id": "browser",
    };
    expect(
      (await fetch(`http://127.0.0.1:${publicPort}/api/auth/authorize`, {
        method: "POST",
        headers: browserHeaders,
      })).status,
    ).toBe(200);
    expect(
      (await fetch(`http://127.0.0.1:${publicPort}/api/auth/authorize`, {
        method: "POST",
        headers: { ...browserHeaders, origin: "http://other.example.test" },
      })).status,
    ).toBe(403);

    const connect = async () => {
      const ticketResponse = await fetch(
        `http://127.0.0.1:${publicPort}/api/ws-ticket`,
        { method: "POST", headers: browserHeaders },
      );
      expect(ticketResponse.status).toBe(201);
      const { ticket } = await ticketResponse.json() as { ticket: string };
      return new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${publicPort}/ws?ticket=${encodeURIComponent(ticket)}`,
          { origin: publicOrigin },
        );
        ws.once("message", () => {
          ws.close();
          resolve();
        });
        ws.once("error", reject);
      });
    };
    await connect();
    await connect();

    expect(
      (await fetch(`http://127.0.0.1:${publicPort}/api/restart`, {
        method: "POST",
        headers: browserHeaders,
      })).status,
    ).toBe(202);
  }, 25_000);

  it("restarts an unexpectedly terminated child without double-spawning on intentional restart", async () => {
    const publicPort = await freePort();
    const childPort = await freePort();
    const authEnv = isolatedAuthEnv();
    const store = new AuthStore(authEnv.PI_WEB_AUTH_STORE!);
    const token = await mintStoredApiToken(store, "supervisor");
    const supervisor = spawn(process.execPath, ["--import", "tsx", "supervisor.ts"], {
      cwd: projectRoot,
      env: {
        ...authEnv,
        HOST: "127.0.0.1",
        PORT: String(publicPort),
        PI_WEB_CHILD_PORT: String(childPort),
        PI_WEB_AUTH_POLICY: "authenticated",
        PI_WEB_MOCK: "1",
        PI_WEB_NO_SESSION: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    supervisors.add(supervisor);

    const initial = await status(publicPort, supervisor, token.secret);
    expect(initial.childPid).toBeTypeOf("number");
    process.kill(initial.childPid!, "SIGTERM");

    const recovered = await waitFor(async () => {
      const current = await status(publicPort, supervisor, token.secret);
      if (current.childGeneration <= initial.childGeneration || current.childPid === initial.childPid) return undefined;
      const response = await fetch(`http://127.0.0.1:${publicPort}/api/state`, {
        headers: { authorization: `Bearer ${token.secret}` },
      });
      return response.ok ? current : undefined;
    }, supervisor);
    expect(recovered.childGeneration).toBe(initial.childGeneration + 1);

    // A stopped child cannot answer auth requests; the supervisor verifies the
    // same persistent store directly and observes revocation immediately.
    const restartToken = await mintStoredApiToken(store, "restart");
    process.kill(recovered.childPid!, "SIGSTOP");
    try {
      const allowed = await fetch(`http://127.0.0.1:${publicPort}/__supervisor/status`, { headers: { authorization: `Bearer ${restartToken.secret}` }, signal: AbortSignal.timeout(2000) });
      expect(allowed.status).toBe(200);
      await store.update(state => {
        const record = state.apiTokens.find(item => item.id === restartToken.id);
        if (record) record.revokedAt = Date.now();
      });
      const denied = await fetch(`http://127.0.0.1:${publicPort}/__supervisor/status`, { headers: { authorization: `Bearer ${restartToken.secret}` }, signal: AbortSignal.timeout(2000) });
      expect(denied.status).toBe(401);
    } finally { process.kill(recovered.childPid!, "SIGCONT"); }

    const restartResponse = await fetch(`http://127.0.0.1:${publicPort}/api/restart`, {
      method: "POST",
      headers: { authorization: `Bearer ${token.secret}` },
    });
    expect(restartResponse.status).toBe(202);
    const concurrent = await fetch(`http://127.0.0.1:${publicPort}/api/restart`, {
      method: "POST", headers: { authorization: `Bearer ${token.secret}` },
    });
    expect(concurrent.status).toBe(409);

    const intentionallyRestarted = await waitFor(async () => {
      const current = await status(publicPort, supervisor, token.secret);
      return current.childGeneration > recovered.childGeneration && current.childPid !== recovered.childPid
        ? current
        : undefined;
    }, supervisor);
    expect(intentionallyRestarted.childGeneration).toBe(recovered.childGeneration + 1);

    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect((await status(publicPort, supervisor, token.secret)).childGeneration).toBe(intentionallyRestarted.childGeneration);
  }, 20_000);

  it("preserves the authenticated deployment contract through the supervisor", async () => {
    const publicPort = await freePort();
    const childPort = await freePort();
    const authEnv = isolatedAuthEnv();
    const store = new AuthStore(authEnv.PI_WEB_AUTH_STORE!);
    const token = await mintStoredApiToken(store, "deployment contract");
    await store.update(state => {
      state.config = { policy: "authenticated", methods: ["external"] };
    });
    const supervisor = spawn(process.execPath, ["--import", "tsx", "supervisor.ts"], {
      cwd: projectRoot,
      env: {
        ...authEnv,
        HOST: "127.0.0.1",
        PORT: String(publicPort),
        PI_WEB_CHILD_PORT: String(childPort),
        PI_WEB_AUTH_MODE: "external",
        PI_WEB_AUTH_POLICY: "authenticated",
        PI_WEB_AUTH_ORIGIN: "https://owner.example",
        PI_WEB_AUTH_TRUSTED_HEADER: "x-test-user",
        PI_WEB_AUTH_PROXY_PEERS: "127.0.0.1",
        PI_WEB_TOKEN: "stale-removed-secret",
        PI_WEB_MOCK: "1",
        PI_WEB_NO_SESSION: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    supervisors.add(supervisor);
    let output = "";
    supervisor.stdout?.on("data", chunk => { output += chunk; });
    supervisor.stderr?.on("data", chunk => { output += chunk; });
    await status(publicPort, supervisor, token.secret);
    await apiReady(publicPort, supervisor, token.secret);
    await waitFor(
      async () => output.includes("PI_WEB_TOKEN is ignored") ? true : undefined,
      supervisor,
    );
    const base = `http://127.0.0.1:${publicPort}`;
    const browserHeaders = {
      origin: "https://owner.example",
      "x-forwarded-host": "owner.example",
      "x-test-user": "owner@example.test",
      "x-pi-web-client-id": "deployment-contract",
    };

    const external = await fetch(`${base}/api/state`, { headers: browserHeaders });
    expect(external.status).toBe(200);
    const browserCookie = external.headers.get("set-cookie")?.split(";")[0];
    expect(browserCookie).toMatch(/^pi_web_session=/);
    const bearer = await fetch(`${base}/api/state`, {
      headers: { authorization: `Bearer ${token.secret}` },
    });
    expect(bearer.status).toBe(200);
    expect(
      (await fetch(`${base}/api/state`, {
        headers: { authorization: "Bearer stale-removed-secret" },
      })).status,
    ).toBe(401);
    expect(
      (await fetch(`${base}/api/state?token=stale-removed-secret`)).status,
    ).toBe(401);

    const wrongOrigin = await fetch(`${base}/api/restart`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token.secret}`,
        origin: "https://wrong.example",
        "x-forwarded-host": "owner.example",
      },
    });
    expect(wrongOrigin.status).toBe(403);

    for (let attempt = 0; attempt < 2; attempt++) {
      const ticketResponse = await fetch(`${base}/api/ws-ticket`, {
        method: "POST",
        headers: { ...browserHeaders, cookie: browserCookie! },
      });
      expect(ticketResponse.status).toBe(201);
      const { ticket } = await ticketResponse.json() as { ticket: string };
      await new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${publicPort}/ws?ticket=${ticket}`, {
          origin: "https://owner.example",
          headers: {
            cookie: browserCookie!,
            "x-forwarded-host": "owner.example",
          },
        });
        socket.once("message", data => {
          expect(JSON.parse(String(data)).type).toBe("hello");
          socket.close();
          resolve();
        });
        socket.once("error", reject);
      });
    }

    const beforeRestart = await status(publicPort, supervisor, token.secret);
    const restart = await fetch(`${base}/api/restart`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token.secret}`,
        origin: "https://owner.example",
        "x-forwarded-host": "owner.example",
        "x-pi-web-client-id": "deployment-contract",
      },
    });
    expect(restart.status).toBe(202);
    const afterRestart = await waitFor(async () => {
      const current = await status(publicPort, supervisor, token.secret);
      return current.childGeneration > beforeRestart.childGeneration ? current : undefined;
    }, supervisor);
    expect(afterRestart.childGeneration).toBe(beforeRestart.childGeneration + 1);
  }, 20_000);

  it.each([
    { PI_WEB_TOKEN: "removed-secret" },
    { PI_WEB_AUTH_MODE: "legacy" },
  ])("fails startup clearly for explicit legacy authentication", async legacyEnv => {
    const authEnv = isolatedAuthEnv();
    const supervisor = spawn(process.execPath, ["--import", "tsx", "supervisor.ts"], {
      cwd: projectRoot,
      env: { ...authEnv, ...legacyEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    supervisors.add(supervisor);
    const result = await exitOutput(supervisor);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("Legacy token authentication has been removed");
  });

  it("fails startup clearly when the saved store still enables legacy authentication", async () => {
    const authEnv = isolatedAuthEnv();
    await writeFile(authEnv.PI_WEB_AUTH_STORE!, JSON.stringify({
      version: 1,
      config: { policy: "authenticated", methods: ["legacy"] },
      credentials: [],
      sessions: [],
      apiTokens: [],
    }));
    const supervisor = spawn(process.execPath, ["--import", "tsx", "supervisor.ts"], {
      cwd: projectRoot,
      env: authEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    supervisors.add(supervisor);
    const result = await exitOutput(supervisor);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("pi-web auth recover");
  });

  it("preserves the external, machine, browser WebSocket, restart, and public-origin contracts", async () => {
    const publicPort = await freePort();
    const childPort = await freePort();
    const publicHost = `pi.example.test:${publicPort}`;
    const publicOrigin = `https://${publicHost}`;
    const authEnv = isolatedAuthEnv();
    const store = new AuthStore(authEnv.PI_WEB_AUTH_STORE!);
    const machineToken = await mintStoredApiToken(store, "machine");
    await store.update(s => {
      s.config = { policy: "authenticated", methods: ["external"] };
    });
    const env = {
      ...authEnv,
      HOST: "127.0.0.1",
      PORT: String(publicPort),
      PI_WEB_CHILD_PORT: String(childPort),
      PI_WEB_AUTH_MODE: "external",
      PI_WEB_AUTH_POLICY: "authenticated",
      PI_WEB_AUTH_METHODS: "external",
      PI_WEB_AUTH_TRUSTED_HEADER: "x-amzn-tunnel-user",
      PI_WEB_AUTH_ORIGIN: publicOrigin,
      PI_WEB_MOCK: "1",
      PI_WEB_DEV: "0",
      NODE_ENV: "test",
    };
    const supervisor = spawn(process.execPath, ["--import", "tsx", "supervisor.ts"], {
      cwd: projectRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    supervisors.add(supervisor);
    captureSupervisorReadiness(supervisor, { publicPort, childPort });

    await status(publicPort, supervisor, machineToken.secret, publicHost);
    const external = await waitFor(async () => {
      const response = await fetch(`http://127.0.0.1:${publicPort}/api/state`, {
        headers: {
          host: publicHost,
          origin: publicOrigin,
          "x-amzn-tunnel-user": "owner@example.test",
          "x-pi-web-client-id": "browser-client",
        },
      });
      recordReadinessHttp(supervisor, response.status);
      return response.status === 502 ? undefined : response;
    }, supervisor);
    expect(external.status, readinessSummary(supervisor)).toBe(200);
    const cookie = external.headers.get("set-cookie")?.split(";")[0];
    expect(cookie).toContain("pi_web_session=");

    const rejectedMachineOrigin = await fetch(`http://127.0.0.1:${publicPort}/api/ws-ticket`, {
      method: "POST",
      headers: {
        host: publicHost,
        authorization: `Bearer ${machineToken.secret}`,
        origin: "https://hostile.example.test",
      },
    });
    expect(rejectedMachineOrigin.status).toBe(403);

    const machineTicket = await fetch(`http://127.0.0.1:${publicPort}/api/ws-ticket`, {
      method: "POST",
      headers: { host: publicHost, authorization: `Bearer ${machineToken.secret}` },
    });
    expect(machineTicket.status).toBe(201);
    const connectMachine = async (ticketResponse: Response) => {
      const { ticket } = await ticketResponse.json() as { ticket: string };
      const socket = new WebSocket(`ws://127.0.0.1:${publicPort}/ws?ticket=${encodeURIComponent(ticket)}`, {
        headers: { host: publicHost },
      });
      await new Promise<void>((resolve, reject) => {
        socket.once("message", data => {
          expect(JSON.parse(String(data)).type).toBe("hello");
          resolve();
        });
        socket.once("error", reject);
      });
      socket.close();
      await new Promise<void>(resolve => socket.once("close", () => resolve()));
    };
    await connectMachine(machineTicket);
    await connectMachine(await fetch(`http://127.0.0.1:${publicPort}/api/ws-ticket`, {
      method: "POST",
      headers: { host: publicHost, authorization: `Bearer ${machineToken.secret}` },
    }));

    const externalCrossSite = await fetch(`http://127.0.0.1:${publicPort}/api/ws-ticket`, {
      method: "POST",
      headers: {
        host: publicHost,
        origin: "http://other.example.test",
        "x-amzn-tunnel-user": "owner@example.test",
        "x-pi-web-client-id": "browser-client",
      },
    });
    expect.soft(externalCrossSite.status).toBe(403);
    const externalMissingOrigin = await fetch(`http://127.0.0.1:${publicPort}/api/ws-ticket`, {
      method: "POST",
      headers: {
        host: publicHost,
        "x-amzn-tunnel-user": "owner@example.test",
        "x-pi-web-client-id": "browser-client",
      },
    });
    expect.soft(externalMissingOrigin.status).toBe(403);
    expect.soft(await rawStatus(publicPort, `other.example.test:${publicPort}`, `Bearer ${machineToken.secret}`)).toBe(200);

    const browserHeaders = {
      host: publicHost,
      cookie: cookie!,
      origin: publicOrigin,
      "x-pi-web-client-id": "browser-client",
    };
    const wrongOrigin = await fetch(`http://127.0.0.1:${publicPort}/api/ws-ticket`, {
      method: "POST",
      headers: { ...browserHeaders, origin: "http://other.example.test" },
    });
    expect(wrongOrigin.status).toBe(403);
    const matchingHostWrongOrigin = await fetch(`http://127.0.0.1:${publicPort}/api/ws-ticket`, {
      method: "POST",
      headers: {
        ...browserHeaders,
        host: `other.example.test:${publicPort}`,
        origin: `https://other.example.test:${publicPort}`,
      },
    });
    expect(matchingHostWrongOrigin.status).toBe(403);

    const expectAmbientSocketRejected = async (socketOrigin?: string) => {
      const response = await fetch(`http://127.0.0.1:${publicPort}/api/ws-ticket`, {
        method: "POST",
        headers: browserHeaders,
      });
      expect(response.status).toBe(201);
      const { ticket } = await response.json() as { ticket: string };
      await expect(new Promise<void>((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${publicPort}/ws?ticket=${encodeURIComponent(ticket)}`, {
          ...(socketOrigin ? { origin: socketOrigin } : {}),
          headers: { host: publicHost },
        });
        socket.once("unexpected-response", (_request, response) => {
          expect(response.statusCode).toBe(403);
          socket.terminate();
          resolve();
        });
        socket.once("open", () => reject(new Error("Ambient ticket opened without a trusted browser Origin")));
        socket.once("error", reject);
      })).resolves.toBeUndefined();
    };
    await expectAmbientSocketRejected();
    await expectAmbientSocketRejected("https://hostile.example.test");

    const connect = async () => {
      const response = await fetch(`http://127.0.0.1:${publicPort}/api/ws-ticket`, {
        method: "POST",
        headers: browserHeaders,
      });
      expect(response.status).toBe(201);
      const { ticket } = await response.json() as { ticket: string };
      const socket = new WebSocket(`ws://127.0.0.1:${publicPort}/ws?ticket=${encodeURIComponent(ticket)}`, {
        origin: publicOrigin,
        headers: { host: publicHost },
      });
      await new Promise<void>((resolve, reject) => {
        socket.once("message", data => {
          expect(JSON.parse(String(data)).type).toBe("hello");
          resolve();
        });
        socket.once("error", reject);
      });
      socket.close();
      await new Promise<void>(resolve => socket.once("close", () => resolve()));
    };
    await connect();
    await connect();

    const missingIntentRestart = await fetch(`http://127.0.0.1:${publicPort}/api/restart`, {
      method: "POST",
      headers: {
        host: publicHost,
        cookie: cookie!,
        origin: publicOrigin,
      },
    });
    expect(missingIntentRestart.status).toBe(403);
    expect(await missingIntentRestart.json()).toMatchObject({ error: "CSRF validation failed" });

    const beforeRestart = await status(publicPort, supervisor, machineToken.secret, publicHost);
    const restart = await fetch(`http://127.0.0.1:${publicPort}/api/restart`, {
      method: "POST",
      headers: browserHeaders,
    });
    expect(restart.status).toBe(202);
    const afterRestart = await waitFor(async () => {
      const current = await status(publicPort, supervisor, machineToken.secret, publicHost);
      return current.childGeneration > beforeRestart.childGeneration ? current : undefined;
    }, supervisor);
    expect(afterRestart.childPid).not.toBe(beforeRestart.childPid);
  }, 30_000);


  it("preserves the public auth contract across proxying and restart", async () => {
    const publicPort = await freePort();
    const childPort = await freePort();
    const publicOrigin = "https://public.example";
    const authEnv = isolatedAuthEnv();
    const supervisor = spawn(
      process.execPath,
      ["--import", "tsx", "supervisor.ts"],
      {
        cwd: projectRoot,
        env: {
          ...authEnv,
          HOST: "127.0.0.1",
          PORT: String(publicPort),
          PI_WEB_CHILD_PORT: String(childPort),
          PI_WEB_AUTH_MODE: "external",
          PI_WEB_AUTH_METHODS: "external",
          PI_WEB_AUTH_TRUSTED_HEADER: "x-amzn-tunnel-user",
          PI_WEB_AUTH_ORIGIN: publicOrigin,
          PI_WEB_MOCK: "1",
          PI_WEB_NO_SESSION: "1",
          NODE_ENV: "test",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    supervisors.add(supervisor);
    captureSupervisorReadiness(supervisor, { publicPort, childPort });
    const base = `http://127.0.0.1:${publicPort}`;
    const externalHeaders = {
      "x-amzn-tunnel-user": "synthetic-owner",
      "x-pi-web-client-id": "compatibility-test",
    };

    {
      const signedIn = await waitFor(async () => {
        const response = await fetch(`${base}/api/state`, {
          headers: externalHeaders,
        });
        return response.ok && response.headers.get("set-cookie")
          ? response
          : undefined;
      }, supervisor, 20_000);
      const cookie = signedIn.headers.get("set-cookie")!.split(";")[0];
      const browserHeaders = {
        cookie,
        origin: publicOrigin,
        "x-pi-web-client-id": "compatibility-test",
        "content-type": "application/json",
      };

      expect(
        (
          await fetch(`${base}/api/auth/authorize`, {
            method: "POST",
            headers: browserHeaders,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await fetch(`${base}/api/auth/authorize`, {
            method: "POST",
            headers: { ...browserHeaders, origin: "https://other.example" },
          })
        ).status,
      ).toBe(403);

      const tokenResponse = await fetch(`${base}/api/auth/tokens`, {
        method: "POST",
        headers: browserHeaders,
        body: JSON.stringify({ name: "Synthetic machine" }),
      });
      expect(tokenResponse.status).toBe(201);
      const machine = (await tokenResponse.json()) as {
        secret: string;
      };
      const machineHeaders = { authorization: `Bearer ${machine.secret}` };
      expect(
        (await fetch(`${base}/api/state`, { headers: machineHeaders })).status,
      ).toBe(200);

      const ticketResponse = await fetch(`${base}/api/ws-ticket`, {
        method: "POST",
        headers: machineHeaders,
      });
      expect(ticketResponse.status).toBe(201);
      const ticket = (await ticketResponse.json()) as { ticket: string };
      const socket = new WebSocket(
        `ws://127.0.0.1:${publicPort}/ws?ticket=${encodeURIComponent(ticket.ticket)}`,
        { origin: publicOrigin },
      );
      await new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });
      const closed = new Promise<void>((resolve) =>
        socket.once("close", () => resolve()),
      );

      const before = (await (
        await fetch(`${base}/__supervisor/status`, {
          headers: externalHeaders,
        })
      ).json()) as { childGeneration: number };
      const restart = await fetch(`${base}/api/restart`, {
        method: "POST",
        headers: browserHeaders,
      });
      expect(restart.status).toBe(202);
      await closed;
      await waitFor(async () => {
        const response = await fetch(`${base}/__supervisor/status`, {
          headers: externalHeaders,
        });
        if (!response.ok) return undefined;
        const current = (await response.json()) as {
          childGeneration: number;
          childPid?: number;
        };
        if (
          current.childGeneration <= before.childGeneration ||
          !current.childPid
        )
          return undefined;
        return (await fetch(`${base}/api/state`, { headers: machineHeaders }))
          .ok
          ? current
          : undefined;
      }, supervisor, 20_000);

      const reconnectTicket = (await (
        await fetch(`${base}/api/ws-ticket`, {
          method: "POST",
          headers: machineHeaders,
        })
      ).json()) as { ticket: string };
      const reconnected = new WebSocket(
        `ws://127.0.0.1:${publicPort}/ws?ticket=${encodeURIComponent(reconnectTicket.ticket)}`,
        { origin: publicOrigin },
      );
      await new Promise<void>((resolve, reject) => {
        reconnected.once("open", resolve);
        reconnected.once("error", reject);
      });
      reconnected.close();
    }
  }, 35_000);
});
