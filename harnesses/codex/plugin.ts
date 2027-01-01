import { commandArgs } from '../_shared/launch.js';
import type { HarnessPlugin } from '@ashwin-pc/pi-web/harnesses';
import { createCodexAdapter } from './index.js';

const codex: HarnessPlugin = ({ env, sessions, guidance }) =>
  sessions(
    createCodexAdapter({
      guidance,
      command: env.PI_WEB_CODEX_COMMAND,
      args: commandArgs(env.PI_WEB_CODEX_ARGS, 'PI_WEB_CODEX_ARGS'),
    }),
  );
export default codex;
