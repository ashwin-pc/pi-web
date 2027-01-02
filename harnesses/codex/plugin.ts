import { commandArgs } from '../_shared/launch.js';
import type { HarnessPlugin } from '@ashwin-pc/pi-web/harnesses';
import { createCodexAdapter } from './index.js';
import { findNativeExecutable } from '../_shared/nativeExecutable.js';
import { probeCodexCli } from './availability.js';

const codex: HarnessPlugin = async ({ env, sessions, guidance }) => {
  const args = commandArgs(env.PI_WEB_CODEX_ARGS, 'PI_WEB_CODEX_ARGS');
  const command = findNativeExecutable(env.PI_WEB_CODEX_COMMAND ?? 'codex', env);
  const adapter = createCodexAdapter({ guidance, command: command ?? env.PI_WEB_CODEX_COMMAND, args, env });
  // A custom transport (e.g. node bridge.mjs) need not implement CLI flags.
  // The real initialize envelope remains mandatory on every connection.
  if (command && env.PI_WEB_NO_SESSION !== '1' && (!args || args[0] === 'app-server')) {
    const problem = await probeCodexCli(command, env);
    if (problem)
      return sessions({
        ...adapter,
        harness: { ...adapter.harness, available: false, unavailableReason: problem },
      });
  }
  return sessions(adapter);
};
export default codex;
