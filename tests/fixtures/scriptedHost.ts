import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import {
  ScriptedHostProcess,
  ScriptedLifecycleBudget,
  defaultRetrySettings,
} from "./scriptedServerProcess.js";
import {
  readObservations,
  type Script,
  type Scripts,
  type Observation,
  type RequestObservation,
} from "./scriptedModel.js";
import type { RetrySettings } from "@earendil-works/pi-coding-agent";
export function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected API object");
  return value as Record<string, unknown>;
}
export function rows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error("Expected API array");
  return value.map(record);
}
const scriptedBrowserHeaders = { "x-scripted-fixture-user": "synthetic-owner" };
const scriptedMutationHeaders = (origin: string) => ({
  ...scriptedBrowserHeaders,
  Origin: origin,
  "x-pi-web-client-id": "scripted-fixture-client",
  "x-pi-web-test-client-intent": "playwright-test",
});

export class ScriptedHost {
  readonly sessions = new Set<string>();
  private scripts: Scripts = { sessions: {} };
  private clients: Array<() => Promise<unknown>> = [];
  private closing?: Promise<void>;
  private constructor(private readonly process: ScriptedHostProcess) {
    for (const row of this.log())
      if (row.type === "session_start") this.sessions.add(row.sessionId);
  }
  static async start(
    retry: RetrySettings = defaultRetrySettings,
  ): Promise<ScriptedHost> {
    return new ScriptedHost(
      await ScriptedHostProcess.start(new ScriptedLifecycleBudget(), retry),
    );
  }
  private restarted = false;
  async restart(): Promise<void> {
    await this.process.restart();
    this.restarted = true;
  }
  get root() {
    return this.process.root;
  }
  get origin() {
    return this.process.origin;
  }
  get pid() {
    return this.process.child.pid;
  }
  get extensionPath() {
    return this.process.extensionPath;
  }
  /** Machine API identity; never inject this client ID into the browser UI. */
  get headers() {
    return scriptedMutationHeaders(this.origin);
  }
  get browserHeaders() {
    return { ...scriptedBrowserHeaders, 'x-pi-web-test-client-intent': 'playwright-test' };
  }
  get budget() {
    return this.process.budget;
  }
  diagnostics() {
    return this.process.diagnostics();
  }
  log(type?: string, id?: string): Observation[] {
    return readObservations(this.root).filter(
      (row) => (!type || row.type === type) && (!id || row.sessionId === id),
    );
  }
  requests(id?: string): RequestObservation[] {
    return this.log("request", id) as RequestObservation[];
  }
  async until(
    check: () => boolean | Promise<boolean>,
    cap = 15000,
  ): Promise<void> {
    const deadline = Date.now() + this.budget.remaining("work", cap);
    do {
      if (await check()) return;
      await delay(20);
    } while (Date.now() < deadline);
    throw new Error("Scripted observation deadline exceeded");
  }
  wait(
    type: string,
    id?: string,
    extra: (row: Observation) => boolean = () => true,
  ) {
    return this.until(() => this.log(type, id).some(extra));
  }
  release(gate: string): void {
    writeFileSync(join(this.root, `release-${gate}`), "released");
  }
  private save(): void {
    const path = join(this.root, "scripts.json");
    writeFileSync(path + ".pending", JSON.stringify(this.scripts));
    renameSync(path + ".pending", path);
  }
  configure(id: string, script: Script): void {
    this.scripts.sessions[id] = script;
    this.save();
  }
  inputs(scripts: Record<string, Script>): void {
    this.scripts.inputs = scripts;
    this.save();
  }
  fallback(script: Script): void {
    this.scripts.fallback = script;
    this.save();
  }
  async initial(script: Script): Promise<string> {
    const id = String((await this.get("/api/state")).sessionId);
    await this.configureSession(id, script);
    return id;
  }
  async create(script: Script): Promise<string> {
    const id = String(
      (
        await this.request("/api/sessions/new", {
          cwd: join(this.root, "workspace"),
        })
      ).sessionId,
    );
    await this.configureSession(id, script);
    return id;
  }
  private async configureSession(id: string, script: Script) {
    this.sessions.add(id);
    this.configure(id, script);
    if (script.name)
      await this.request("/api/session/name", {
        sessionId: id,
        name: script.name,
      });
  }
  async request(
    path: string,
    body?: Record<string, unknown>,
    status = 200,
    cleanup = false,
  ): Promise<Record<string, unknown>> {
    const response = await fetch(this.origin + path, {
      method: body ? "POST" : "GET",
      headers: {
        Origin: this.origin,
        "x-pi-web-client-id": "scripted-fixture-client",
        "x-scripted-fixture-user": "synthetic-owner",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(
        this.budget.remaining(cleanup ? "cleanup" : "work"),
      ),
    });
    if (response.status !== status)
      throw new Error(
        `${path}: HTTP ${response.status}: ${await response.text()}`,
      );
    return record(await response.json());
  }
  get(path: string) {
    return this.request(path);
  }
  state(id: string) {
    return this.get(`/api/state?sessionId=${id}`);
  }
  messages(id: string) {
    return this.get(`/api/messages?sessionId=${id}`);
  }
  prompt(id: string, message: string, status = 200) {
    return this.request(
      "/api/prompt",
      { sessionId: id, message, waitFor: "admission" },
      status,
    );
  }
  abort(id: string) {
    return this.request("/api/abort", { sessionId: id, waitFor: "idle" });
  }
  async idle(id: string): Promise<Record<string, unknown>> {
    let state: Record<string, unknown> = {};
    await this.until(async () => {
      state = await this.state(id);
      const status = await this.get(`/api/sessions/${id}/status`);
      return (
        state.isStreaming === false &&
        state.isRetrying === false &&
        state.isCompacting === false &&
        status.state === "idle" &&
        status.settled === true &&
        status.pendingWakeups === 0
      );
    }, 10000);
    return state;
  }
  registerClient(close: () => Promise<unknown>) {
    this.clients.push(close);
  }
  async wire(id: string) {
    const ticket = await this.request("/api/ws-ticket", {}, 201);
    const target = new URL("/ws", this.origin);
    target.protocol = "ws:";
    target.searchParams.set("ticket", String(ticket.ticket));
    target.searchParams.set("sessionId", id);
    target.searchParams.set("clientId", "scripted-fixture-client");
    const socket = new WebSocket(target, { headers: this.headers });
    const events: Record<string, unknown>[] = [];
    const closed = new Promise<void>((resolve) =>
      socket.once("close", () => resolve()),
    );
    let failure: unknown;
    socket.on("error", (error) => {
      failure = error;
    });
    socket.on("message", (data) =>
      events.push(record(JSON.parse(data.toString()))),
    );
    this.registerClient(async () => {
      socket.terminate();
      await closed;
      if (failure) throw failure;
    });
    await this.until(() => {
      if (failure) throw failure;
      return events.some((row) => row.type === "hello");
    });
    return {
      events,
      close: () => socket.close(),
      wait: (predicate: (events: Record<string, unknown>[]) => boolean) =>
        this.until(() => predicate(events)),
    };
  }
  close(): Promise<void> {
    return (this.closing ??= this.dispose());
  }
  private async dispose() {
    const errors: unknown[] = [];
    const run = async (operation: () => Promise<unknown>) => {
      try {
        await operation();
      } catch (error) {
        errors.push(error);
      }
    };
    await Promise.all(this.clients.map((close) => run(close)));
    for (const row of this.log("session_start"))
      this.sessions.add(row.sessionId);
    await Promise.all(
      [...this.sessions].map((id) =>
        run(async () => {
          if (
            this.process.child.exitCode === null &&
            this.process.child.signalCode === null
          )
            try {
              await this.request(
                "/api/abort",
                { sessionId: id, waitFor: "idle" },
                200,
                true,
              );
            } catch (error) {
              // A cold process need not instantiate every previously live session.
              if (!this.restarted || !String(error).includes('HTTP 404:')) throw error;
            }
        }),
      ),
    );
    await run(() => this.process.stop());
    if (errors.length)
      throw new AggregateError(errors, "Scripted server cleanup failed");
  }
}
export async function withScriptedServer<T>(
  run: (host: ScriptedHost) => Promise<T>,
): Promise<T> {
  const host = await ScriptedHost.start();
  try {
    return await run(host);
  } catch (error) {
    console.error(host.diagnostics());
    throw error;
  } finally {
    await host.close();
  }
}
