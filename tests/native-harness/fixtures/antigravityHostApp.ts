import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { antigravityPeerPath } from './antigravityPeerControl.js';

/** App-test ownership only; native peer/process ownership remains in the adapter. */
export function createAntigravityAppCleanup(options: {
  root: string;
  child: () => { pid?: number; kill(signal: NodeJS.Signals): unknown } | undefined;
  hasClosed: () => boolean;
  closed: () => Promise<void>;
  removeRoot: () => Promise<void>;
  escalationMs?: number;
  deadlineMs?: number;
}) {
  let stopping: Promise<void> | undefined;
  let removed = false;
  const stop = (): Promise<void> => {
    if (removed) return Promise.resolve();
    if (stopping) return stopping;
    stopping = (async () => {
      const child = options.child();
      if (child && !options.hasClosed()) {
        let escalate: ReturnType<typeof setTimeout> | undefined;
        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
          child.kill('SIGTERM');
          escalate = setTimeout(() => child.kill('SIGKILL'), options.escalationMs ?? 4000);
          await Promise.race([options.closed(), new Promise<never>((_, reject) => {
            deadline = setTimeout(() => reject(Error(`Owned AG app retirement unconfirmed; retained root=${options.root} pid=${child.pid ?? 'not-started'}`)), options.deadlineMs ?? 12000);
          })]);
        } finally { clearTimeout(escalate); clearTimeout(deadline); }
      }
      // A close receipt, not kill delivery/deadline, authorizes recursive removal.
      if (child && !options.hasClosed()) throw Error(`Owned AG app close unconfirmed; retained root=${options.root} pid=${child.pid ?? 'not-started'}`);
      await options.removeRoot();
      removed = true;
    })();
    // Failed cleanup may be explicitly reconciled later; never auto-retry it.
    void stopping.catch(() => { stopping = undefined; });
    return stopping;
  };
  return stop;
}

export async function failAntigravityAppStartup(error: unknown, stop: () => Promise<void>, root: string, pid?: number): Promise<never> {
  try { await stop(); }
  catch (cleanupError) {
    throw Object.assign(new AggregateError([error, cleanupError], `Owned AG app startup and cleanup failed; retained root=${root} pid=${pid ?? 'not-started'}`), {
      root, pid, reconcile: stop,
    });
  }
  throw error;
}

async function freePort(except?: number): Promise<number> {
  const reservation = createServer();
  await new Promise<void>(done => reservation.listen(0, '127.0.0.1', done));
  const port = (reservation.address() as { port: number }).port;
  await new Promise<void>(done => reservation.close(() => done()));
  return port === except ? freePort(except) : port;
}

/** A concurrent fixture can answer the same HTTP probe. Only probe the origin
 * announced by our own process, and never accept a partially written port. */
export function listeningOrigin(stdout: string, publicPort: number, childPort: number) {
  const match = /^(?:\[server\] )?pi-web listening on http:\/\/127\.0\.0\.1:(\d+)\r?\n/m.exec(stdout);
  const bound = Number(match?.[1]);
  if (!Number.isInteger(bound) || bound < 1 || bound > 65535) return;
  if (publicPort === 0) return `http://127.0.0.1:${bound}`;
  const origin = `http://127.0.0.1:${publicPort}`;
  if (bound === childPort && stdout.includes(`[supervisor] listening on ${origin}\n`)) return origin;
}

/** Normal application composition. Only the trusted native executable is synthetic. */
export async function startAntigravityHostApp(overrides: NodeJS.ProcessEnv = {}, setup?: (home: string) => Promise<void>,
  { retainedRoot, consumer, replay = false }: { retainedRoot?: string; consumer?: string; replay?: boolean } = {}) {
  const allocatedRoot = retainedRoot ?? await mkdtemp(join(tmpdir(), 'pi-web-ag-composition-'));
  let retainRoot = false;
  let child: ChildProcess | undefined;
  let closed: Promise<void> = Promise.resolve();
  let hasClosed = true;
  let spawnError: Error | undefined;
  const stop = createAntigravityAppCleanup({
    root: allocatedRoot, child: () => child, hasClosed: () => hasClosed, closed: () => closed,
    removeRoot: async () => { if (!retainRoot) await rm(allocatedRoot, { recursive: true, force: true }); },
  });
  try {
    const root = await realpath(allocatedRoot);
    const home = join(root, 'home'), cwd = join(root, 'workspace'), peers = join(root, 'peers');
    // Source servers let the kernel allocate and retain the listening socket.
    // The installed supervisor still requires separate configured ports.
    const port = consumer ? await freePort() : 0;
    const childPort = consumer ? await freePort(port) : port;
    // In source mode :0 is a placeholder: requests exercise trustedOrigin's
    // same-host loopback rule, not an exact match to the configured origin.
    const authOrigin = `http://127.0.0.1:${port}`;
    const project = resolve(import.meta.dirname, '../../..');
    const args = consumer ? [join(consumer, 'node_modules/@ashwin-pc/pi-web/bin/pi-web.js')]
      : ['--import', join(project, 'node_modules/tsx/dist/loader.mjs'), join(project, 'server.ts')];
    await mkdir(home, { recursive: true }); await mkdir(cwd, { recursive: true }); await mkdir(peers, { recursive: true });
    await setup?.(home);
    child = spawn(process.execPath, args, {
      cwd: consumer ?? project, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, HOME: home, NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port),
        PI_WEB_DEV: '0', PI_WEB_MOCK: '1', PI_WEB_AUTH_MODE: 'external', PI_WEB_AUTH_TRUSTED_HEADER: 'x-ag-fixture-user', PI_WEB_AUTH_ORIGIN: authOrigin, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1',
        PI_WEB_HOME: home, PI_CODING_AGENT_DIR: join(root, 'agent'), PI_WEB_CWD: cwd,
        PI_WEB_AUTH_STORE: join(root, 'auth.json'), PI_WEB_SETTINGS_FILE: join(root, 'settings.json'),
        PI_WEB_SESSION_UI_STATE_FILE: join(root, 'ui.json'), PI_WEB_PUSH_FILE: join(root, 'push.json'),
        PI_WEB_NATIVE_BINDINGS_FILE: join(root, 'bindings.json'), PI_WEB_HARNESSES: '["pi","codex","antigravity"]',
        PI_WEB_CODEX_COMMAND: process.execPath, PI_WEB_CODEX_ARGS: JSON.stringify([join(import.meta.dirname, 'codex-0166-app-server-peer.mjs')]), PI_WEB_CODEX_PEER_DIR: join(root, 'codex-peer'),
        PI_WEB_ANTIGRAVITY_COMMAND: process.execPath,
        PI_WEB_ANTIGRAVITY_ARGS: JSON.stringify([antigravityPeerPath, `--control-dir=${peers}`, '--mode=controlHold', '--cancel-behavior=hold', ...(replay ? ['--replay'] : [])]),
        PI_WEB_ANTIGRAVITY_GEMINI_DIR: join(root, 'gemini'), ...overrides,
        ...(consumer ? { PATH: '', PI_WEB_CHILD_PORT: String(childPort) } : {}) },
    });
    // Attach ownership receipts immediately, before any await or readiness polling.
    hasClosed = false;
    closed = new Promise<void>(done => child!.once('close', () => { hasClosed = true; done(); }));
    child.once('error', error => { spawnError = error; });
    let output = '';
    let startup = '', announced: string | undefined;
    child.stdout!.on('data', chunk => {
      output = (output + chunk).slice(-8000);
      if (announced) return;
      startup = (startup + chunk).slice(-8000);
      announced = listeningOrigin(startup, port, childPort);
    });
    child.stderr!.on('data', chunk => { output = (output + chunk).slice(-8000); });
    const deadline = Date.now() + 20000;
    for (;;) {
      if (spawnError) throw spawnError;
      if (hasClosed || child.exitCode !== null) throw Error(`Owned AG app exited: ${output}`);
      try { if (announced && (await fetch(announced + '/api/state', { headers: { 'x-ag-fixture-user': 'synthetic-owner' } })).ok) break; } catch {}
      if (Date.now() > deadline) throw Error(`Owned AG app startup deadline: ${output}`);
      await new Promise(done => setTimeout(done, 25));
    }
    const origin = announced;
    const request = async (path: string, body?: unknown) => {
      const response = await fetch(origin + path, { method: body === undefined ? 'GET' : 'POST',
        headers: { origin, 'content-type': 'application/json', 'x-pi-web-client-id': 'ag-composition', 'x-ag-fixture-user': 'synthetic-owner', 'x-pi-web-test-client-intent': 'playwright-test' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as any };
    };
    return { root, home, cwd, peers, origin, request, stop, restart: async (changes: NodeJS.ProcessEnv = {}) => {
      retainRoot = true;
      await stop();
      return startAntigravityHostApp({ ...overrides, ...changes }, undefined, { retainedRoot: root, consumer, replay });
    } };
  } catch (error) {
    return failAntigravityAppStartup(error, stop, allocatedRoot, child?.pid);
  }
}
