import { commandArgs } from '../_shared/launch.js';
import type { HarnessPlugin } from '@ashwin-pc/pi-web/harnesses';
import { createAntigravityAdapter } from './index.js';

const antigravity: HarnessPlugin = ({ env, guidance, sessions }) => {
  const profileMode = env.PI_WEB_ANTIGRAVITY_PROFILE_MODE;
  if (profileMode !== undefined && profileMode !== 'managed' && profileMode !== 'existing') {
    throw new Error('PI_WEB_ANTIGRAVITY_PROFILE_MODE must be managed or existing');
  }
  return sessions(
    createAntigravityAdapter({
      guidance,
      command: env.PI_WEB_ANTIGRAVITY_COMMAND,
      args: commandArgs(env.PI_WEB_ANTIGRAVITY_ARGS, 'PI_WEB_ANTIGRAVITY_ARGS'),
      profileMode,
      geminiDir: env.PI_WEB_ANTIGRAVITY_GEMINI_DIR,
      appDataDir: env.PI_WEB_ANTIGRAVITY_APP_DATA_DIR,
      cliDirName: env.PI_WEB_ANTIGRAVITY_CLI_DIR_NAME,
      logDir: env.PI_WEB_ANTIGRAVITY_LOG_DIR,
    }),
  );
};
export default antigravity;
