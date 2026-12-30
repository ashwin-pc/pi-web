import { access, lstat, mkdtemp, rm } from "node:fs/promises";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { arch, platform } from "node:process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";
import { randomUUID } from "node:crypto";
import type { PiWebExtensionAPI } from "@ashwin-pc/pi-web/extensions";
import {
  defaultModel, DICTATION_FAMILIES, DICTATION_RUNTIMES, platformDefaults, resolveRuntime, validateCombination,
  type DictationFamily, type DictationRuntime,
} from "./adapters/config.js";

const CONTRIBUTION_KEY = "dictation.record";
const SETTINGS_ID = "dictation.settings";
const HOST_DEFAULTS = platformDefaults();
const MAX_SETTING_CHARS = 256;
const MAX_CAPTURE_BYTES = 25_000_000;
const MAX_PENDING = 3;
const MAX_PROTOCOL_BUFFER_CHARS = 1_000_000;
const MAX_STDERR_CHARS = 100_000;
// Core owns the outer invoke deadline and currently caps it at three minutes.
const DEFAULT_TIMEOUT_SECONDS = 180;
const EXTENSION_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PYTHON = platform === "win32"
  ? join(EXTENSION_DIR, ".venv", "Scripts", "python.exe")
  : join(EXTENSION_DIR, ".venv", "bin", "python");
const WORKER_SCRIPT = join(EXTENSION_DIR, "worker.py");

type WorkerResult = {
  text: string;
  model: string;
  family?: string;
  runtime?: string;
  durationMs: number;
  decodeMs: number;
  inferenceMs: number;
};

type TranscribeOptions = { mimeType: string; family: string; runtime: string; model: string; device: string; computeType: string; pythonPath?: string; timeoutMs: number; signal?: AbortSignal };
type Job = {
  id: string;
  path: string;
  options: TranscribeOptions;
  resolve: (value: WorkerResult) => void;
  reject: (error: Error) => void;
  workDir?: string;
  ready: boolean;
  settled: boolean;
  timer?: ReturnType<typeof setTimeout>;
  cleanupAbort: () => void;
  child?: ChildProcessWithoutNullStreams;
  generation?: number;
  deferredError?: Error;
};

type ProtocolMessage = Partial<WorkerResult> & { id?: string; ok?: boolean; error?: string };

async function waitForExit(child: ChildProcessWithoutNullStreams, treeKill?: Promise<void>) {
  const exit = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 2_000); timer.unref?.();
    child.once("exit", () => { clearTimeout(timer); resolve(); });
  });
  await Promise.all([exit, treeKill ?? Promise.resolve()]);
}

function killWindowsProcessTree(pid: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { shell: false, windowsHide: true, stdio: "ignore" });
    killer.once("error", reject);
    killer.once("exit", (code) => code === 0 || code === 128 ? resolve() : reject(new Error(`taskkill exited with code ${code}`)));
  });
}

async function boundedWindowsTreeKill(child: ChildProcessWithoutNullStreams, killer: (pid: number) => Promise<void>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); timer.unref?.(); });
  try { await Promise.race([Promise.resolve().then(() => killer(child.pid!)), timeout]); }
  catch { /* best effort; preserve the request's original error */ }
  finally { if (timer) clearTimeout(timer); try { child.kill(); } catch { /* gone */ } }
}

export class DictationWorker {
  private child?: ChildProcessWithoutNullStreams;
  private buffer = "";
  private stderrChars = 0;
  private pythonPath = DEFAULT_PYTHON;
  private generation = 0;
  private queue: Job[] = [];
  private active?: Job;
  private pumping = false;
  private treeKills = new WeakMap<ChildProcessWithoutNullStreams, Promise<void>>();

  constructor(private readonly options: { workerScript?: string; tempRoot?: string; hostPlatform?: NodeJS.Platform; killWindowsTree?: (pid: number) => Promise<void>; windowsKillTimeoutMs?: number } = {}) {}

  transcribe(path: string, options: TranscribeOptions): Promise<WorkerResult> {
    // Admission is synchronous and counts the active request plus queued work.
    if (this.queue.length + (this.active ? 1 : 0) >= MAX_PENDING) return Promise.reject(new Error("Dictation is busy; wait for the current transcription to finish."));
    return new Promise<WorkerResult>((resolve, reject) => {
      const job: Job = { id: randomUUID(), path, options: { ...options }, resolve, reject, ready: false, settled: false, cleanupAbort: () => {} };
      const abort = () => this.cancel(job);
      job.cleanupAbort = () => options.signal?.removeEventListener("abort", abort);
      options.signal?.addEventListener("abort", abort, { once: true });
      this.queue.push(job);
      if (options.signal?.aborted) return this.cancel(job);
      void this.prepare(job);
    });
  }

  private async prepare(job: Job) {
    try {
      const dir = await mkdtemp(join(this.options.tempRoot ?? tmpdir(), "pi-dictation-"));
      if (job.settled) { await rm(dir, { recursive: true, force: true }); return; }
      job.workDir = dir; job.ready = true;
      if (job.deferredError) this.finish(job, undefined, job.deferredError);
      else void this.pump();
    } catch (error) { this.finish(job, undefined, job.deferredError ?? (error instanceof Error ? error : new Error(String(error)))); }
  }

  private async pump() {
    if (this.pumping || this.active) return;
    const job = this.queue[0];
    if (!job || !job.ready || job.settled) return;
    this.pumping = true;
    try {
      const pythonPath = job.options.pythonPath?.trim() || DEFAULT_PYTHON;
      if (this.child && pythonPath !== this.pythonPath) await this.terminateChild(this.child, false);
      this.pythonPath = pythonPath;
      await this.ensureStarted();
      if (job.settled || this.queue[0] !== job) return;
      const child = this.child;
      if (!child || child.killed) throw new Error("Dictation worker stopped during setup.");
      this.queue.shift(); this.active = job; job.child = child; job.generation = this.generation;
      job.timer = setTimeout(() => this.cancelActive(job, new Error(`Dictation timed out after ${Math.round(job.options.timeoutMs / 1000)} seconds.`)), job.options.timeoutMs);
      const { mimeType, family, runtime, model, device, computeType } = job.options;
      child.stdin.write(`${JSON.stringify({ id: job.id, op: "transcribe", path: job.path, mimeType, workDir: job.workDir, family, runtime, model, device, computeType })}\n`, (error) => {
        if (error && this.active === job) this.cancelActive(job, new Error(`Could not send audio to the dictation worker: ${error.message}`));
      });
    } catch (error) { this.finish(job, undefined, error instanceof Error ? error : new Error(String(error))); }
    finally { this.pumping = false; if (!this.active) void this.pump(); }
  }

  private cancel(job: Job) {
    const error = new Error("Dictation cancelled.");
    if (this.active === job) this.cancelActive(job, error);
    else if (!job.ready) {
      // Wait for the in-flight mkdir before settling so no temporary directory
      // can appear after the caller observes cancellation.
      job.deferredError = error;
      job.cleanupAbort();
      const index = this.queue.indexOf(job); if (index >= 0) this.queue.splice(index, 1);
      void this.pump();
    } else this.finish(job, undefined, error);
  }

  private cancelActive(job: Job, error: Error) {
    if (this.active !== job || job.settled) return;
    const child = job.child;
    this.active = undefined;
    if (child) void this.terminateChild(child, true);
    this.finish(job, undefined, error);
    void this.pump();
  }

  private finish(job: Job, result?: WorkerResult, error?: Error) {
    if (job.settled) return;
    job.settled = true;
    if (job.timer) clearTimeout(job.timer);
    job.cleanupAbort();
    const index = this.queue.indexOf(job); if (index >= 0) this.queue.splice(index, 1);
    if (this.active === job) this.active = undefined;
    void (async () => {
      if (job.child && this.child !== job.child) await waitForExit(job.child, this.treeKills.get(job.child));
      if (job.workDir) try { await rm(job.workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
      catch (cleanupError) { if (!error) error = cleanupError instanceof Error ? cleanupError : new Error(String(cleanupError)); else process.stderr.write(`[dictation] could not remove temporary work directory: ${String(cleanupError)}\n`); }
      if (error) job.reject(error); else job.resolve(result!);
    })();
    void this.pump();
  }

  private async ensureStarted() {
    if (this.child && !this.child.killed) return;
    const workerScript = this.options.workerScript ?? WORKER_SCRIPT;
    await Promise.all([this.pythonPath.includes(sep) || isAbsolute(this.pythonPath) ? access(this.pythonPath) : Promise.resolve(), access(workerScript)]);
    if (this.child && !this.child.killed) return;
    const child = spawn(this.pythonPath, ["-u", workerScript], { cwd: EXTENSION_DIR, detached: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, PYTHONUNBUFFERED: "1" } });
    const generation = ++this.generation; this.child = child; this.buffer = ""; this.stderrChars = 0;
    child.stdout.setEncoding("utf8"); child.stdout.on("data", (chunk: string) => { if (this.child === child && this.generation === generation) this.consume(chunk, child, generation); });
    child.stderr.setEncoding("utf8"); child.stderr.on("data", (chunk: string) => {
      if (this.child !== child || this.generation !== generation || this.stderrChars >= MAX_STDERR_CHARS) return;
      const remaining = MAX_STDERR_CHARS - this.stderrChars;
      const output = chunk.slice(0, remaining); this.stderrChars += output.length;
      process.stderr.write(`[dictation] ${output}`);
      if (chunk.length > remaining) process.stderr.write("[dictation] worker stderr truncated.\n");
    });
    child.once("error", (error) => this.childFailed(child, generation, new Error(`Dictation worker failed to start: ${error.message}`)));
    child.once("exit", (code, signal) => this.childFailed(child, generation, new Error(`Dictation worker exited (${signal || code || "unknown"}).`)));
  }

  private childFailed(child: ChildProcessWithoutNullStreams, generation: number, error: Error) {
    if (this.child !== child || this.generation !== generation) return;
    this.child = undefined; this.buffer = ""; this.stderrChars = 0;
    const active = this.active;
    if (active?.child === child) this.finish(active, undefined, error);
    void this.pump();
  }

  private consume(chunk: string, child: ChildProcessWithoutNullStreams, generation: number) {
    if (this.child !== child || this.generation !== generation) return;
    if (this.buffer.length + chunk.length > MAX_PROTOCOL_BUFFER_CHARS) return this.protocolFailure(child, generation, new Error("Dictation worker exceeded the protocol buffer limit."));
    this.buffer += chunk;
    while (true) {
      const newline = this.buffer.indexOf("\n"); if (newline < 0) return;
      const line = this.buffer.slice(0, newline); this.buffer = this.buffer.slice(newline + 1); if (!line.trim()) continue;
      let message: ProtocolMessage;
      try { message = JSON.parse(line) as ProtocolMessage; } catch { return this.protocolFailure(child, generation, new Error("Dictation worker returned invalid JSON.")); }
      const job = this.active; if (!job || message.id !== job.id) continue;
      if (!message.ok) this.finish(job, undefined, new Error(message.error || "Dictation failed."));
      else if (typeof message.text !== "string") this.finish(job, undefined, new Error("Dictation worker returned no transcript."));
      else this.finish(job, message as WorkerResult);
    }
  }

  private protocolFailure(child: ChildProcessWithoutNullStreams, generation: number, error: Error) {
    if (this.child !== child || this.generation !== generation) return;
    const job = this.active; this.active = undefined; void this.terminateChild(child, true);
    if (job) this.finish(job, undefined, error);
  }

  private async terminateChild(child: ChildProcessWithoutNullStreams, kill: boolean) {
    if (this.child === child) { this.child = undefined; this.buffer = ""; this.stderrChars = 0; }
    if (!kill) { try { child.kill(); } catch {} await waitForExit(child); return; }
    if (child.killed) return;
    const hostPlatform = this.options.hostPlatform ?? platform;
    if (hostPlatform === "win32" && child.pid) {
      const treeKill = boundedWindowsTreeKill(child, this.options.killWindowsTree ?? killWindowsProcessTree, this.options.windowsKillTimeoutMs ?? 2_000);
      this.treeKills.set(child, treeKill); await treeKill;
    } else { try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch {} } }
  }

  stop(error = new Error("Dictation worker stopped.")) {
    const child = this.child; this.child = undefined; this.buffer = ""; this.stderrChars = 0;
    if (child) void this.terminateChild(child, true);
    const jobs = [...this.queue, ...(this.active ? [this.active] : [])]; this.queue = []; this.active = undefined;
    for (const job of jobs) this.finish(job, undefined, error);
  }
}

// jiti can instantiate the extension once per live session. A process-global
// singleton keeps one model-bearing Python worker shared by all those instances.
const workerSymbol = Symbol.for("pi-web.dictation.worker.v2");
const processGlobals = globalThis as typeof globalThis & { [workerSymbol]?: DictationWorker };
const worker = processGlobals[workerSymbol] ??= new DictationWorker();

function numberSetting(value: unknown, fallback: number, min: number, max: number) {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

async function validateCapture(path: unknown) {
  if (typeof path !== "string" || !isAbsolute(path)) throw new Error("Core did not provide a valid private capture path.");
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Capture must be a regular, non-symlink file.");
  if (info.size <= 0 || info.size > MAX_CAPTURE_BYTES) throw new Error("Capture is empty or exceeds the 25 MB limit.");
  return path;
}

function stringSetting(value: unknown, fallback: string, maxLength: number) {
  return typeof value === "string" && value.trim() && value.trim().length <= maxLength ? value.trim() : fallback;
}

function familySetting(value: unknown): DictationFamily {
  return value === "parakeet" || value === "whisper" ? value : HOST_DEFAULTS.family;
}

function runtimeSetting(value: unknown): "auto" | DictationRuntime {
  return value === "mlx" || value === "photon" || value === "faster-whisper" ? value : "auto";
}

export function migrateDictationSettings(oldValues: Record<string, unknown>) {
  const { backend, ...rest } = oldValues;
  // v1 contained MLX-only adapters. Preserve its explicit family/model and
  // make that runtime explicit rather than silently changing behavior.
  return { ...rest, family: backend === "whisper" ? "whisper" : "parakeet", runtime: "mlx" };
}

export default function dictation(pi: PiWebExtensionAPI) {
  pi.on("session_start", async (_event, ctx) => {
    const web = ctx.ui.web;
    const capabilities = web?.capabilities;
    if (!capabilities?.slots.includes("composer-input") || !capabilities.kinds.includes("capture")) {
      ctx.ui.notify("Dictation requires pi-web audio capture support.", "warning");
      return;
    }

    let registeredMaxSeconds: number | undefined;
    const registerContribution = (rawMaxSeconds: unknown) => {
      const maxSeconds = numberSetting(rawMaxSeconds, 120, 1, 120);
      if (registeredMaxSeconds === maxSeconds) return;
      registeredMaxSeconds = maxSeconds;
      web.contribute(CONTRIBUTION_KEY, {
        slot: "composer-input",
        kind: "capture",
        title: "Dictate",
        label: "Dictate",
        icon: "mic",
        // "," while reading (a comment on selected text, or the composer) and
        // Ctrl/Cmd+"," while typing. An older pi-web ignores this field.
        shortcut: [{ key: "," }, { key: ",", mod: true }],
        capture: {
          media: "audio",
          maxSeconds,
          maxBytes: MAX_CAPTURE_BYTES,
          mimeTypes: ["audio/webm", "audio/mp4", "audio/ogg", "audio/wav"],
        },
        invoke: async (event) => {
          const path = await validateCapture(event.capture.path);
          const { values } = await web.getSettings(SETTINGS_ID);
          const timeoutSeconds = numberSetting(values?.timeoutSeconds, DEFAULT_TIMEOUT_SECONDS, 30, 180);
          const family = familySetting(values?.family);
          const runtime = resolveRuntime(family, runtimeSetting(values?.runtime));
          validateCombination(family, runtime);
          const model = stringSetting(values?.model, defaultModel(family, runtime), MAX_SETTING_CHARS);
          const device = values?.device === "cuda" ? "cuda" : "cpu";
          if (device === "cuda" && runtime !== "faster-whisper") throw new Error("CUDA is available only with the faster-whisper runtime in this extension.");
          const computeType = stringSetting(values?.computeType, device === "cuda" ? "float16" : "int8", 32);
          const result = await worker.transcribe(path, {
            mimeType: event.capture.mimeType,
            family,
            runtime,
            model,
            device,
            computeType,
            pythonPath: typeof values?.pythonPath === "string" ? values.pythonPath : undefined,
            timeoutMs: timeoutSeconds * 1000,
            signal: event.signal,
          });
          return { effects: [{ type: "insert-composer-text", text: result.text, placement: "selection" }] };
        },
      });
    };

    await web.registerSettings({
      id: SETTINGS_ID,
      title: "Dictation",
      placement: { page: "composer" },
      schemaVersion: 2,
      migrate: (oldValues) => migrateDictationSettings(oldValues as Record<string, unknown>),
      fields: [
        { key: "family", type: "select", label: "Model family", default: HOST_DEFAULTS.family, options: DICTATION_FAMILIES.map(({ value, label }) => ({ value, label })) },
        { key: "runtime", type: "select", label: "Runtime", description: "Photon: this extension blocks upstream usage telemetry with an audited, version/source-checked shim; incompatible packages refuse inference. Model downloads still use the network. Unmodified Kestrel reports hostname/model/token counts with no opt-out.", default: "auto", options: DICTATION_RUNTIMES.map(({ value, label }) => ({ value, label })) },
        { key: "model", type: "text", label: "Model ID or local model path", description: "Leave blank for the family/runtime default. Weights use an external provider cache.", default: "", maxLength: MAX_SETTING_CHARS },
        { key: "device", type: "select", label: "Device", description: "CUDA is opt-in and requires a compatible faster-whisper/CTranslate2 installation.", default: "cpu", options: [{ value: "cpu", label: "CPU" }, { value: "cuda", label: "NVIDIA CUDA (explicit)" }] },
        { key: "computeType", type: "text", label: "Compute type", description: "faster-whisper only: blank uses int8 on CPU or float16 on CUDA. Ignored by MLX/Photon.", default: "", maxLength: 32 },
        { key: "maxSeconds", type: "number", label: "Maximum recording length (seconds)", default: 120, min: 1, max: 120 },
        { key: "timeoutSeconds", type: "number", label: "Transcription timeout (seconds)", description: "Core enforces an outer three-minute limit.", default: DEFAULT_TIMEOUT_SECONDS, min: 30, max: 180 },
        { key: "pythonPath", type: "text", label: "Python executable", description: "Blank uses .venv/Scripts/python.exe on Windows or .venv/bin/python elsewhere.", default: "" },
      ],
      onChange: (values) => registerContribution(values.maxSeconds),
    });
    const initial = await web.getSettings(SETTINGS_ID);
    registerContribution(initial.values?.maxSeconds);
  });

  pi.on("session_shutdown", (_event, ctx) => {
    // Do not stop the shared worker: other sessions may be using it, and keeping
    // the process alive avoids reloading 2.5 GB of weights after extension reloads.
    ctx.ui.web.contribute(CONTRIBUTION_KEY, undefined);
  });
}
