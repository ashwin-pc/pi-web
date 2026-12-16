import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { stopScriptedChild } from "./scriptedHostShutdown.js";
import { scriptedProjectRoot } from "./scriptedProject.js";
import {
  MODEL,
  PROVIDER,
  ScriptedControl,
  scriptedModelsConfig,
} from "./scriptedProviderControl.js";
import {
  fixtureDisabledBuiltinExtensions,
  sdkRetrySettings,
  type SdkRuntimePreset,
} from "./scriptedProviderRuntime.js";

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
  if (!address || typeof address === "string") throw new Error("Missing test port");
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

export class ScriptedHostProcess {
  readonly control: ScriptedControl;
  readonly extensionPath = join(scriptedProjectRoot, "tests/fixtures/scripted-model-provider.ts");
  readonly child: ChildProcess;
  readonly closed: Promise<void>;
  readonly origin: string;
  private output = { stdout: "", stderr: "" };
  private spawnError?: Error;
  private stopPromise?: Promise<void>;

  private constructor(
    readonly root: string,
    port: number,
    readonly budget: ScriptedLifecycleBudget,
    preset: SdkRuntimePreset,
  ) {
    this.origin = `http://127.0.0.1:${port}`;
    for (const directory of ["home", "agent", "workspace", "web"])
      mkdirSync(join(this.root, directory), { mode: 0o700 });
    this.control = ScriptedControl.create(this.root, budget.workDeadline);
    writeFileSync(join(this.root, "agent/auth.json"), "{}");
    writeFileSync(join(this.root, "agent/models.json"), JSON.stringify(scriptedModelsConfig()));
    writeFileSync(
      join(this.root, "agent/settings.json"),
      JSON.stringify({
        defaultProvider: PROVIDER,
        defaultModel: MODEL,
        enabledModels: [`${PROVIDER}/${MODEL}`],
        defaultThinkingLevel: "off",
        defaultTools: [],
        cacheWarming: "off",
        compaction: { enabled: false },
        retry: sdkRetrySettings(preset),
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
          PI_WEB_SCRIPTED_PROVIDER: "owned-fixture-v1",
          PI_WEB_SCRIPTED_ROOT: this.control.root,
          PI_WEB_SCRIPTED_NONCE: this.control.nonce,
        },
      },
    );
    this.closed = new Promise((resolve) => this.child.once("close", () => resolve()));
    this.child.on("error", (error) => {
      this.spawnError = error;
    });
    for (const channel of ["stdout", "stderr"] as const) {
      this.child[channel]?.on("data", (chunk) => {
        this.output[channel] = (this.output[channel] + chunk.toString()).slice(-64 * 1024);
      });
    }
  }

  diagnostics(): string {
    return `stdout:\n${this.output.stdout}\nstderr:\n${this.output.stderr}`;
  }

  static async start(
    budget: ScriptedLifecycleBudget,
    preset: SdkRuntimePreset,
  ): Promise<ScriptedHostProcess> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const port = await freePort();
      const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-sdk-")));
      let created: ScriptedHostProcess | undefined;
      try {
        const host = (created = new ScriptedHostProcess(root, port, budget, preset));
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
              if (host.control.loadedSessions().some((item) => item.sessionId === state.sessionId))
                return host;
            } else await response.body?.cancel();
          } catch (error) {
            budget.remaining("work");
          }
          await delay(50);
        }
      } catch (error) {
        const collision = created?.output.stderr.includes("EADDRINUSE");
        const diagnostics = created?.diagnostics() ?? "Server process was not started";
        if (created) await created.stop();
        else rmSync(root, { recursive: true, force: true });
        if (collision && attempt < 2) continue;
        throw new Error("Scripted SDK server startup failed\n" + diagnostics, { cause: error });
      }
    }
    throw new Error("Unable to reserve a test server port");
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
