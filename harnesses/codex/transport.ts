import { nativeChildEnvironment } from '../_shared/nativeEnvironment.js';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crossSpawn from 'cross-spawn';
import { StringDecoder } from 'node:string_decoder';
import { processGuardian } from '../_shared/nativeProcessGuardian.js';
import { NativeProcessLifecycle } from '../_shared/nativeProcessLifecycle.js';
import { setTimeout as delay } from 'node:timers/promises';

export type RpcId = string | number;
export type NativeObject = Record<string, unknown>;
export type NativeNotification = { method: string; params?: unknown };
export type NativeRequest = NativeNotification & { id: RpcId };

export function object(value: unknown): NativeObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as NativeObject)
    : undefined;
}

function rpcId(value: unknown): value is RpcId {
  return typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value));
}

/** Credential filtering is separate from diagnostic shortening/URL elision. */
export function redactCredentials(value: string): string {
  return value
    .replace(/\b(Bearer|Basic)\s+[^\s,;"'}\]]+/gi, '$1 [redacted]')
    .replace(/\b(?:sk-[\w-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b/g, '[redacted]')
    .replace(
      /((?:["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password|secret|token|(?:aws_)?secret_access_key|(?:aws_)?session_token)["']?)\s*[=:]\s*)(?:"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|[^\s,;&]+)/gi,
      '$1[redacted]',
    );
}

/** Native diagnostics are not trusted log or UI content. Never retain stderr. */
export function diagnostic(value: unknown): string {
  if (typeof value !== 'string') return 'Codex request failed';
  return redactCredentials(value.slice(0, 2_048))
    .replace(/https?:\/\/[^\s]+/gi, '[url]')
    .slice(0, 2_048);
}

export class CodexRpcError extends Error {
  constructor(
    message: string,
    readonly code: number | 'timeout' | 'closed' | 'protocol',
    readonly ambiguous = false,
  ) {
    super(diagnostic(message));
    this.name = 'CodexRpcError';
  }
}

export interface CodexLaunchOptions {
  cwd: string;
  /** Trusted server/test configuration, never browser input. Default preserves the PATH wrapper. */
  command?: string;
  args?: string[];
  env?: NodeJS.ProcessEnv;
  requestTimeoutMs?: number;
  maxFrameBytes?: number;
}

export interface CodexTransportCallbacks {
  notification(message: NativeNotification): void;
  request(message: NativeRequest): void;
  closed(error: CodexRpcError): void;
  observation(kind: 'orphan-response' | 'invalid-frame', bytes?: number): void;
}

type Pending = {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

/** One owned native stdio connection. All semantic state belongs to the adapter. */
export class CodexTransport {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<RpcId, Pending>();
  private readonly decoder = new StringDecoder('utf8');
  private readonly maxFrameBytes: number;
  private readonly requestTimeoutMs: number;
  private nextId = 0;
  private buffer = '';
  private ended = false;
  private disposing?: Promise<void>;
  private readonly exited: Promise<void>;
  private readonly lifecycle?: NativeProcessLifecycle;
  private leaderClosed = false;

  constructor(
    options: CodexLaunchOptions,
    private readonly callbacks: CodexTransportCallbacks,
  ) {
    this.maxFrameBytes = options.maxFrameBytes ?? 8 * 1024 * 1024;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 45_000;
    const guarded = process.platform !== 'win32';
    const command = options.command ?? 'codex';
    const args = options.args ?? ['app-server', '--listen', 'stdio://'];
    // cross-spawn safely resolves/quotes Windows .cmd/.bat wrappers; Unix keeps
    // the existing anchored guardian and never adds a shell to native launch.
    const launch = guarded ? spawn : crossSpawn;
    this.child = launch(
      guarded ? process.execPath : command,
      guarded ? ['-e', processGuardian, command, JSON.stringify(args)] : args,
      {
        cwd: options.cwd,
        // Preserve native auth/config and explicit-env semantics, not the host control token.
        env: nativeChildEnvironment(options.env ?? process.env),
        stdio: guarded ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['pipe', 'pipe', 'pipe'],
        // Own a process group so a wrapper's children cannot outlive explicit disposal.
        detached: process.platform !== 'win32',
      },
    ) as ChildProcessWithoutNullStreams;
    this.exited = new Promise((resolve) =>
      this.child.once('close', () => {
        this.leaderClosed = true;
        resolve();
      }),
    );
    if (guarded) {
      this.lifecycle = new NativeProcessLifecycle(this.child, {
        drained: ({ launchError, signal, code }) => {
          if (this.ended) return;
          const tail = this.buffer + this.decoder.end();
          if (tail) return this.invalidFrame(Buffer.byteLength(tail));
          this.fail(
            new CodexRpcError(
              launchError
                ? 'Could not launch Codex app-server; check the configured executable and native setup'
                : `Codex app-server exited (${signal ?? code ?? 'unknown'})`,
              'closed',
              true,
            ),
          );
        },
        failed: () => this.fail(new CodexRpcError('Codex stdout drain unconfirmed', 'closed', true)),
      });
    }
    this.child.stdout.on('data', (chunk: Buffer) => {
      if (this.ended) return;
      // IPC can outrun stdout. Count raw bytes, then synchronously dispatch all
      // complete JSONL frames before allowing native exit to close the channel.
      this.lifecycle?.received(chunk.length);
      this.receive(this.decoder.write(chunk));
      this.lifecycle?.afterRead();
    });
    this.child.stdout.on('error', () => this.fail(new CodexRpcError('Codex stdout failed', 'closed', true)));
    this.child.stderr.resume(); // Native stderr may contain private diagnostics; do not forward it.
    this.child.stdin.on('error', () => {
      if (!this.lifecycle?.exiting) this.fail(new CodexRpcError('Codex input closed', 'closed', true));
    });
    this.child.once('error', () =>
      this.fail(
        new CodexRpcError(
          'Could not launch Codex app-server; check the configured executable and native setup',
          'closed',
        ),
      ),
    );
    this.child.once('exit', () => {
      this.leaderClosed = true;
    });
    this.child.once('close', (code, signal) => {
      this.fail(
        new CodexRpcError(`Codex app-server exited (${signal ?? code ?? 'unknown'})`, 'closed', true),
      );
    });
  }

  get closed(): boolean {
    return this.ended;
  }

  request(method: string, params: unknown = {}): Promise<unknown> {
    if (this.ended || this.lifecycle?.exiting)
      return Promise.reject(new CodexRpcError('Codex app-server is closed', 'closed'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // Dispatch may have succeeded. The adapter must not automatically retry a prompt.
        reject(new CodexRpcError(`Codex ${method} response timed out`, 'timeout', true));
      }, this.requestTimeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  notify(method: string, params: unknown = {}): void {
    this.send({ method, params });
  }
  respond(id: RpcId, result: unknown): void {
    this.send({ id, result });
  }
  reject(
    id: RpcId,
    message = 'This client does not support the required Codex request',
    code = -32601,
  ): void {
    this.send({ id, error: { code, message: diagnostic(message) } });
  }

  private send(message: unknown): void {
    if (this.ended || this.lifecycle?.exiting)
      throw new CodexRpcError('Codex app-server is closed', 'closed');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private receive(text: string): void {
    if (this.ended) return;
    this.buffer += text;
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (!line.trim()) continue;
      if (Buffer.byteLength(line) > this.maxFrameBytes) return this.invalidFrame(Buffer.byteLength(line));
      let message: NativeObject | undefined;
      try {
        message = object(JSON.parse(line));
      } catch {
        return this.invalidFrame(Buffer.byteLength(line));
      }
      if (!message) return this.invalidFrame(Buffer.byteLength(line));
      if (typeof message.method === 'string') {
        if (Object.hasOwn(message, 'id')) {
          if (!rpcId(message.id)) return this.invalidFrame(Buffer.byteLength(line));
          const request = { method: message.method, id: message.id, params: message.params };
          if (!this.deliver(() => this.callbacks.request(request))) return;
        } else {
          const notification = { method: message.method, params: message.params };
          if (!this.deliver(() => this.callbacks.notification(notification))) return;
        }
        continue;
      }
      const hasResult = Object.hasOwn(message, 'result');
      const hasError = Object.hasOwn(message, 'error');
      const error = object(message.error);
      // Only a well-formed, exclusive service error proves a refusal. Never
      // manufacture a numeric service code for malformed or conflicting frames.
      if (
        !rpcId(message.id) ||
        hasResult === hasError ||
        (hasError && (!error || !Number.isInteger(error.code) || typeof error.message !== 'string'))
      ) {
        return this.invalidFrame(Buffer.byteLength(line));
      }
      const pending = this.pending.get(message.id);
      if (!pending) {
        if (!this.deliver(() => this.callbacks.observation('orphan-response'))) return;
        continue;
      }
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (error) pending.reject(new CodexRpcError(diagnostic(error.message), error.code as number));
      else pending.resolve(message.result);
    }
    if (Buffer.byteLength(this.buffer) > this.maxFrameBytes)
      this.invalidFrame(Buffer.byteLength(this.buffer));
  }

  private deliver(callback: () => void): boolean {
    try {
      callback();
    } catch {
      this.fail(
        new CodexRpcError('Codex protocol handler failed; its connection was closed', 'protocol', true),
      );
    }
    return !this.ended;
  }

  private invalidFrame(bytes: number): void {
    if (!this.deliver(() => this.callbacks.observation('invalid-frame', bytes))) return;
    this.fail(new CodexRpcError('Invalid or oversized Codex protocol message', 'protocol', true));
  }

  private fail(error: CodexRpcError): void {
    this.finish(error);
    void this.dispose();
  }

  private finish(error: CodexRpcError): void {
    if (this.ended) return;
    this.ended = true;
    this.buffer = '';
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    try {
      this.callbacks.closed(error);
    } catch {
      /* A failed consumer must not crash the host or prevent owned-child cleanup. */
    }
  }

  dispose(): Promise<void> {
    if (!this.disposing) {
      // Publish the promise before stop() invokes the closed callback; a consumer may
      // synchronously dispose in that callback. Cleanup must still run only once.
      let resolve!: () => void;
      let reject!: (error: unknown) => void;
      this.disposing = new Promise<void>((done, failed) => {
        resolve = done;
        reject = failed;
      });
      void this.stop().then(resolve, reject);
    }
    return this.disposing;
  }

  private async stop(): Promise<void> {
    this.finish(new CodexRpcError('Codex connection disposed', 'closed'));
    this.child.stdin.end();
    await Promise.race([this.lifecycle?.exitObserved ?? this.exited, this.exited, delay(1_000)]);
    this.lifecycle?.dispose();
    this.signal('SIGTERM');
    await delay(100);
    this.signal('SIGKILL');
    await this.exited;
  }

  private signal(signal: NodeJS.Signals): void {
    // Never signal a PGID after the owned anchor has been reaped/recycled.
    if (!this.child.pid || this.leaderClosed) return;
    try {
      if (process.platform === 'win32') this.child.kill(signal);
      else process.kill(-this.child.pid, signal);
    } catch {
      /* Already exited. Only this connection's process group is targeted. */
    }
  }
}
