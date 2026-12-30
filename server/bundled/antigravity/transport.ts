import { processGuardian } from '../../session/native/adapters/nativeProcessGuardian.js';
import { NativeProcessLifecycle } from '../../session/native/adapters/nativeProcessLifecycle.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { TextDecoder } from 'node:util';
import { AcpError, envelope, object, type Envelope, type RpcId } from './protocol.js';
export interface Launch {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}
type Pending = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
};
/** Owned NDJSON channel. Native error text/stacks/stderr are intentionally never public. */
export class AcpTransport {
  private child: ChildProcess;
  private pending = new Map<RpcId, Pending>();
  private nextId = 0;
  private decoder = new TextDecoder('utf-8', { fatal: true });
  private buffer = '';
  private aggregate = 0;
  private queue: Promise<void> = Promise.resolve();
  private writeQueue: Promise<void> = Promise.resolve();
  private incoming = new Set<RpcId>();
  private closePromise: Promise<void>;
  private disposed?: Promise<void>;
  private lifecycle?: NativeProcessLifecycle;
  closed = false;
  reaped = false;
  private leaderExited = false;
  constructor(
    launch: Launch,
    private callbacks: { message: (frame: Envelope) => void; closed: (e: Error) => void },
    private timeout = 15000,
  ) {
    const guarded = process.platform !== 'win32';
    this.child = spawn(
      guarded ? process.execPath : launch.command,
      guarded ? ['-e', processGuardian, launch.command, JSON.stringify(launch.args)] : launch.args,
      {
        cwd: launch.cwd,
        env: launch.env,
        detached: guarded,
        stdio: guarded ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['pipe', 'pipe', 'pipe'],
      },
    );
    this.closePromise = new Promise((resolve) =>
      this.child.once('close', () => {
        this.reaped = true;
        resolve();
      }),
    );
    this.child.once('exit', () => {
      this.leaderExited = true;
    });
    this.child.on('error', () => this.fail(new AcpError('Antigravity launch failed', 'closed')));
    if (guarded)
      this.lifecycle = new NativeProcessLifecycle(this.child, {
        drained: () => {
          this.queue = this.queue
            .then(() => {
              if (this.closed) return;
              try {
                if (this.decoder.decode() || this.buffer) throw new Error();
              } catch {
                this.fail(new AcpError('Antigravity incomplete native stdout'));
                return;
              }
              this.fail(new AcpError('Antigravity native process exited', 'closed'));
            })
            .catch(() => this.fail(new AcpError('Antigravity exit handler failed')));
        },
        failed: () => this.fail(new AcpError('Antigravity native stdout drain unconfirmed', 'closed')),
      });
    this.child.stdout!.on('data', (chunk: Buffer) => {
      if (this.closed) return;
      try {
        this.lifecycle?.received(chunk.length);
        this.aggregate += chunk.length;
        if (this.aggregate > 2 * 1024 * 1024) throw new AcpError('ACP aggregate limit exceeded');
        this.buffer += this.decoder.decode(chunk, { stream: true });
        if (Buffer.byteLength(this.buffer) > 256 * 1024 && !this.buffer.includes('\n'))
          throw new AcpError('ACP frame limit exceeded');
        for (;;) {
          const i = this.buffer.indexOf('\n');
          if (i < 0) break;
          const line = this.buffer.slice(0, i);
          this.buffer = this.buffer.slice(i + 1);
          if (Buffer.byteLength(line) > 256 * 1024) throw new AcpError('ACP frame limit exceeded');
          const frame = envelope(JSON.parse(line));
          this.queue = this.queue
            .then(() => {
              if (!this.closed) this.dispatch(frame);
            })
            .catch(() => this.fail(new AcpError('Invalid ACP dispatch')));
        }
        if (Buffer.byteLength(this.buffer) > 256 * 1024) throw new AcpError('ACP frame limit exceeded');
        this.lifecycle?.afterRead();
      } catch {
        this.fail(new AcpError('Invalid or oversized ACP frame'));
      }
    });
    this.child.stdout!.on('error', () => this.fail(new AcpError('Antigravity stdout failed', 'closed')));
    this.child.stdout!.on('end', () => {
      this.queue = this.queue.then(() => {
        try {
          if (this.decoder.decode() || this.buffer) throw new Error();
        } catch {}
        this.fail(new AcpError('Antigravity protocol EOF', 'closed'));
      });
    });
    // Drain without retaining secrets; bound diagnostics even when stdout is quiet.
    let stderr = 0;
    this.child.stderr!.on('data', (v: Buffer) => {
      stderr += v.length;
      if (stderr > 65536) this.fail(new AcpError('Antigravity diagnostic limit exceeded'));
    });
    this.child.stdin!.on('error', () => {
      if (!this.lifecycle?.exiting) this.fail(new AcpError('Antigravity write failed', 'closed'));
    });
  }
  get accepting(): boolean {
    return !this.closed && !this.lifecycle?.exiting;
  }
  resetBudget(): void {
    this.aggregate = 0;
  }
  private dispatch(frame: Envelope): void {
    if (frame.method) {
      if (frame.id !== undefined) {
        if (this.incoming.has(frame.id) || this.incoming.size >= 64)
          throw new AcpError('Duplicate ACP request');
        this.incoming.add(frame.id);
      }
      this.callbacks.message(frame);
      return;
    }
    const pending = this.pending.get(frame.id!);
    if (!pending) throw new AcpError('Uncorrelated ACP response');
    if (frame.error !== undefined) {
      const err = object(frame.error);
      if (!err || typeof err.code !== 'number' || typeof err.message !== 'string')
        throw new AcpError('Invalid ACP error');
    }
    this.pending.delete(frame.id!);
    clearTimeout(pending.timer);
    if (frame.error !== undefined) {
      const err = object(frame.error)!;
      pending.reject(
        new AcpError(
          err.code === -32000 ? 'Antigravity authentication required' : 'Antigravity request rejected',
          err.code as number,
        ),
      );
    } else pending.resolve(frame.result);
  }
  request(
    method: string,
    params: unknown,
    timeout: number | null = this.timeout,
  ): { sent: Promise<void>; result: Promise<unknown> } {
    if (this.closed || this.lifecycle?.exiting)
      throw new AcpError('Antigravity channel closed or exiting', 'closed');
    if (this.pending.size >= 32) throw new AcpError('ACP pending request limit');
    const id = ++this.nextId;
    const result = new Promise<unknown>((resolve, reject) => {
      // Only an explicit null opts out (session/prompt); control RPCs retain the default deadline.
      const timer =
        timeout === null
          ? undefined
          : setTimeout(
              () => this.fail(new AcpError('Antigravity request deadline exceeded', 'timeout')),
              timeout,
            );
      this.pending.set(id, { resolve, reject, timer });
    });
    // Always attach a handler before IO can fail; caller still owns rejection.
    void result.catch(() => {});
    return { sent: this.write({ jsonrpc: '2.0', id, method, params }), result };
  }
  notify(method: string, params: unknown): Promise<void> {
    return this.write({ jsonrpc: '2.0', method, params });
  }
  respond(id: RpcId, result: unknown, error?: { code: number; message: string }): Promise<void> {
    if (!this.incoming.delete(id)) return Promise.reject(new AcpError('Stale ACP reply'));
    return this.write({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) });
  }
  private write(frame: unknown): Promise<void> {
    if (this.lifecycle?.exiting)
      return Promise.reject(new AcpError('Antigravity native process exiting', 'closed'));
    const bytes = JSON.stringify(frame) + '\n';
    if (Buffer.byteLength(bytes) > 256 * 1024) {
      const error = new AcpError('ACP outbound frame limit');
      this.fail(error);
      return Promise.reject(error);
    }
    const operation = this.writeQueue.then(
      () =>
        new Promise<void>((resolve, reject) => {
          if (this.closed || this.lifecycle?.exiting) {
            reject(new AcpError('Antigravity channel closed or exiting'));
            return;
          }
          this.child.stdin!.write(bytes, (e) =>
            e ? reject(new AcpError('Antigravity write failed')) : resolve(),
          );
        }),
    );
    this.writeQueue = operation.catch(() => {
      if (!this.lifecycle?.exiting) this.fail(new AcpError('Antigravity write failed'));
    });
    return operation;
  }
  fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    this.pending.clear();
    this.incoming.clear();
    this.lifecycle?.dispose();
    void this.dispose().catch(() => {});
    try {
      this.callbacks.closed(error);
    } catch {
      /* teardown already scheduled; never escape owned IO callbacks */
    }
  }
  dispose(): Promise<void> {
    if (this.disposed) return this.disposed;
    this.disposed = Promise.resolve().then(async () => {
      if (!this.closed) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            this.writeQueue,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, 100);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
        this.fail(new AcpError('Antigravity disposed', 'closed'));
      }
      const pid = this.child.pid;
      if (pid && !this.leaderExited) {
        try {
          process.platform === 'win32' ? this.child.kill('SIGKILL') : process.kill(-pid, 'SIGKILL');
        } catch {}
      }
      let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          this.closePromise,
          new Promise<never>((_resolve, reject) => {
            cleanupTimer = setTimeout(
              () => reject(new AcpError('Antigravity process retirement unconfirmed', 'timeout')),
              2000,
            );
          }),
        ]);
      } finally {
        clearTimeout(cleanupTimer);
      }
    });
    return this.disposed;
  }
}
