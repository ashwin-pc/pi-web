import { NativeProcessLifecycle } from '../_shared/nativeProcessLifecycle.js';
import { guarded, launchCodex, signalCodex } from './launch.js';
import { codexProtocolGuidance, isSupportedCodexVersion } from './profiles.js';

/** Startup hint only. A packaged CLI can append a numeric build revision to the
 * release. Never accept that suffix at initialize, or treat this probe as auth. */
export function cliVersionProblem(banner: string): string | undefined {
  const version = /^(?:codex(?:-cli)?[ \t]+)?(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:\.\d+)?$/.exec(
    banner.trim(),
  )?.[1];
  if (!version) return `Cannot verify the Codex CLI version. ${codexProtocolGuidance}`;
  if (!isSupportedCodexVersion(version)) return `Unsupported Codex CLI. ${codexProtocolGuidance}`;
}

/** One bounded CLI check at registration. No app-server, thread, browser input
 * or native diagnostics. Even a wrapper that leaves a pipe open is retired. */
export function probeCodexCli(command: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof launchCodex>;
    try {
      child = launchCodex(command, ['--version'], env);
    } catch {
      return resolve(cliVersionProblem(''));
    }
    let output = '';
    let done = false;
    const timer = setTimeout(fail, 3000);
    const lifecycle = guarded
      ? new NativeProcessLifecycle(child, {
          drained: ({ code }) => finish(code === 0),
          failed: fail,
        })
      : undefined;
    function fail() {
      finish(false);
    }
    function finish(success: boolean) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lifecycle?.dispose();
      child.stdout.destroy();
      signalCodex(child, 'SIGKILL');
      resolve(cliVersionProblem(success ? output : ''));
    }
    child.once('error', fail);
    child.once('close', (code) => finish(!guarded && code === 0));
    child.stdin.on('error', () => {});
    child.stdin.end();
    child.stdout.on('error', fail);
    child.stdout.on('data', (chunk: Buffer) => {
      if (output.length + chunk.length > 256) return fail();
      lifecycle?.received(chunk.length);
      output += chunk.toString('latin1');
      lifecycle?.afterRead();
    });
  });
}
