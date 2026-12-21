import { spawn, type ChildProcess } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { stopScriptedChild } from "./scriptedHostShutdown.js";
import { fileURLToPath } from "node:url";
const scriptedProjectRoot = fileURLToPath(new URL("../../", import.meta.url));
import type { RetrySettings } from "@earendil-works/pi-coding-agent";
import { API, MODEL, PROVIDER, readObservations } from "./scriptedModel.js";
// These builtin integrations have separate product coverage. Public API tests
// verify the exclusions took effect without closing the remaining catalogs.
export const fixtureDisabledBuiltinExtensions = [
  "-builtin:codemode",
  "-builtin:tool-search",
  "-builtin:mcp",
];
export const defaultRetrySettings: RetrySettings = {
  enabled: false,
  maxRetries: 0,
  provider: { maxRetries: 0 },
};

export class ScriptedLifecycleBudget {
  readonly workDeadline = Date.now() + 35_000;
  readonly deadline = this.workDeadline + 20_000;
  remaining(phase: "work" | "cleanup", cap = 10_000): number {
    const remaining = Math.min(
      cap,
      (phase === "work" ? this.workDeadline : this.deadline) - Date.now(),
    );
    if (remaining <= 0) throw new Error(`Fixture ${phase} deadline exceeded`);
    return remaining;
  }
}

// server.ts logs the configured PORT, not server.address().port. Follow the
// existing supervisor-test pattern instead of adding a product-only test hook.
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing test port");
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

export class ScriptedHostProcess {
  readonly extensionPath = join(
    scriptedProjectRoot,
    "tests/fixtures/scripted-provider.ts",
  );
  child: ChildProcess;
  closed: Promise<void>;
  readonly origin: string;
  private output = { stdout: "", stderr: "" };
  private spawnError?: Error;
  private stopPromise?: Promise<void>;

  private constructor(
    readonly root: string,
    port: number,
    readonly budget: ScriptedLifecycleBudget,
    private readonly retry: RetrySettings,
    reuse = false,
  ) {
    this.origin = `http://127.0.0.1:${port}`;
    for (const directory of ["home", "agent", "workspace", "web"])
      mkdirSync(join(this.root, directory), { mode: 0o700, recursive: reuse });
    writeFileSync(join(this.root, "agent/auth.json"), "{}");
    writeFileSync(
      join(this.root, "agent/models.json"),
      JSON.stringify({
        providers: {
          [PROVIDER]: {
            api: API,
            baseUrl: "https://scripted.invalid",
            apiKey: "local-script-no-network",
            models: [
              {
                id: MODEL,
                name: "Local scripted model",
                reasoning: true,
                input: ["text"],
                contextWindow: 200000,
                maxTokens: 1024,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              },
              {
                id: "finite-v2",
                name: "Local alternate scripted model",
                reasoning: true,
                input: ["text"],
                contextWindow: 200000,
                maxTokens: 1024,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              },
            ],
          },
        },
      }),
    );
    writeFileSync(
      join(this.root, "agent/settings.json"),
      JSON.stringify({
        defaultProvider: PROVIDER,
        defaultModel: MODEL,
        enabledModels: [`${PROVIDER}/${MODEL}`, `${PROVIDER}/finite-v2`],
        defaultThinkingLevel: "off",
        defaultTools: [],
        cacheWarming: "off",
        compaction: { enabled: false },
        retry: retry,
        extensions: [this.extensionPath, ...fixtureDisabledBuiltinExtensions],
        packages: [],
        skills: [],
        prompts: [],
        themes: [],
        defaultProjectTrust: "never",
        enableInstallTelemetry: false,
        enableAnalytics: false,
      }),
    );
    this.child = spawn(
      process.execPath,
      [
        "--import",
        join(scriptedProjectRoot, "node_modules/tsx/dist/loader.mjs"),
        join(scriptedProjectRoot, "server.ts"),
      ],
      {
        cwd: join(this.root, "workspace"),
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          LANG: process.env.LANG,
          HOME: join(this.root, "home"),
          USERPROFILE: join(this.root, "home"),
          NODE_ENV: "test",
          TSX_TSCONFIG_PATH: join(scriptedProjectRoot, "tsconfig.json"),
          PI_OFFLINE: "1",
          PI_SKIP_VERSION_CHECK: "1",
          PI_CODING_AGENT_DIR: join(this.root, "agent"),
          PI_WEB_HOME: join(this.root, "web"),
          PI_WEB_CWD: join(this.root, "workspace"),
          PI_WEB_DEV: "0",
          PI_WEB_MOCK: "0",
          HOST: "127.0.0.1",
          PORT: String(port),
          PI_WEB_AUTH_MODE: "external",
          PI_WEB_AUTH_TRUSTED_HEADER: "x-scripted-fixture-user",
          PI_WEB_SCRIPTED_ROOT: this.root,
        },
      },
    );
    this.closed = new Promise((resolve) =>
      this.child.once("close", () => resolve()),
    );
    this.child.on("error", (error) => {
      this.spawnError = error;
    });
    for (const channel of ["stdout", "stderr"] as const) {
      this.child[channel]?.on("data", (chunk) => {
        this.output[channel] = (this.output[channel] + chunk.toString()).slice(
          -64 * 1024,
        );
      });
    }
  }

  diagnostics(): string {
    return `stdout:\n${this.output.stdout}\nstderr:\n${this.output.stderr}`;
  }

  static async start(
    budget: ScriptedLifecycleBudget,
    retry: RetrySettings,
  ): Promise<ScriptedHostProcess> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const port = await freePort();
      const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-sdk-")));
      let created: ScriptedHostProcess | undefined;
      try {
        const host = (created = new ScriptedHostProcess(
          root,
          port,
          budget,
          retry,
        ));
        for (;;) {
          if (host.spawnError) throw host.spawnError;
          if (host.child.exitCode !== null || host.child.signalCode !== null)
            throw new Error("Test server exited during startup");
          try {
            const response = await fetch(host.origin + "/api/state", {
              headers: { "x-scripted-fixture-user": "synthetic-owner" },
              signal: AbortSignal.timeout(budget.remaining("work", 1000)),
            });
            if (response.ok) {
              const state = (await response.json()) as { sessionId?: string };
              if (
                readObservations(host.root).some(
                  (item) =>
                    item.type === "session_start" &&
                    item.sessionId === state.sessionId,
                )
              )
                return host;
            } else await response.body?.cancel();
          } catch (error) {
            budget.remaining("work");
          }
          await delay(50);
        }
      } catch (error) {
        const collision = created?.output.stderr.includes("EADDRINUSE");
        const diagnostics =
          created?.diagnostics() ?? "Server process was not started";
        if (created) await created.stop();
        else rmSync(root, { recursive: true, force: true });
        if (collision && attempt < 2) continue;
        throw new Error("Scripted SDK server startup failed\n" + diagnostics, {
          cause: error,
        });
      }
    }
    throw new Error("Unable to reserve a test server port");
  }

  /** Retire the owned child, retain exact durable state, then start a fresh process. */
  async restart(): Promise<void> {
    await stopScriptedChild(this.child, this.closed);
    const next = new ScriptedHostProcess(this.root, Number(new URL(this.origin).port), this.budget, this.retry, true);
    this.child = next.child;
    this.closed = next.closed;
    for (let attempt = 0; attempt < 400; attempt++) {
      if (this.child.exitCode !== null) throw Error(next.diagnostics());
      try {
        if ((await fetch(this.origin + '/api/state', { headers: { 'x-scripted-fixture-user': 'synthetic-owner' } })).ok) return;
      } catch {}
      await delay(25);
    }
    throw Error('Restart readiness failed: ' + next.diagnostics());
  }

  stop(): Promise<void> {
    return (this.stopPromise ??= this.dispose());
  }
  private async dispose(): Promise<void> {
    try {
      await stopScriptedChild(this.child, this.closed);
    } finally {
      rmSync(this.root, { recursive: true, force: true });
    }
  }
}
