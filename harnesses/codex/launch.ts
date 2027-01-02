import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crossSpawn from 'cross-spawn';
import { nativeChildEnvironment } from '../_shared/nativeEnvironment.js';
import { processGuardian } from '../_shared/nativeProcessGuardian.js';

export const guarded = process.platform !== 'win32';

/** Keep both the CLI preflight and app-server under the same owned Unix anchor.
 * On Windows, cross-spawn resolves and quotes .cmd/.bat wrappers. */
export function launchCodex(command: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string) {
  const launch = guarded ? spawn : crossSpawn;
  const child = launch(
    guarded ? process.execPath : command,
    guarded ? ['-e', processGuardian, command, JSON.stringify(args)] : args,
    {
      cwd,
      env: nativeChildEnvironment(env),
      stdio: guarded ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['pipe', 'pipe', 'pipe'],
      detached: guarded,
      windowsHide: true,
    },
  ) as ChildProcessWithoutNullStreams;
  // Native stderr may contain private diagnostics; consume it without forwarding.
  child.stderr.resume();
  return child;
}

export function signalCodex(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
  // Never signal a PGID after the owned anchor has been reaped/recycled.
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (guarded) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    /* Already exited. Only this connection's process group is targeted. */
  }
}
