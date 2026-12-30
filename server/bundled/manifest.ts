import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { join } from 'node:path';

export interface InstalledHarness {
  module: URL;
  mock?: boolean;
  dependencies?: readonly string[];
  onboarding?: (env: NodeJS.ProcessEnv, appDir: string) => Promise<void>;
  instance?: { forwardEnv: readonly string[]; seedFiles?: readonly string[] };
}

// Installation composition, not workspace discovery. These identities remain
// reserved even when the operator selects only other modules.
export const defaultHarnesses: readonly string[] = ['pi'];
export const installedHarnesses = new Map<string, InstalledHarness>([
  ['pi', { module: new URL('./pi/plugin.ts', import.meta.url), mock: true,
    dependencies: ['@earendil-works/pi-coding-agent'], onboarding: onboardPi,
    instance: { forwardEnv: [], seedFiles: ['auth.json', 'models.json'] } }],
  ['codex', { module: new URL('./codex/plugin.ts', import.meta.url),
    instance: { forwardEnv: ['PI_WEB_CODEX_COMMAND', 'PI_WEB_CODEX_ARGS'] } }],
  ['antigravity', { module: new URL('./antigravity/plugin.ts', import.meta.url),
    instance: { forwardEnv: ['PI_WEB_ANTIGRAVITY_COMMAND', 'PI_WEB_ANTIGRAVITY_ARGS',
      'PI_WEB_ANTIGRAVITY_PROFILE_MODE', 'PI_WEB_ANTIGRAVITY_GEMINI_DIR',
      'PI_WEB_ANTIGRAVITY_APP_DATA_DIR', 'PI_WEB_ANTIGRAVITY_CLI_DIR_NAME', 'PI_WEB_ANTIGRAVITY_LOG_DIR'] } }],
]);

async function onboardPi(env: NodeJS.ProcessEnv, appDir: string): Promise<void> {
  const providerEnvVars = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_OAUTH_TOKEN",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "DEEPSEEK_API_KEY",
    "NVIDIA_API_KEY",
    "GROQ_API_KEY",
    "CEREBRAS_API_KEY",
    "XAI_API_KEY",
    "OPENROUTER_API_KEY",
    "AI_GATEWAY_API_KEY",
    "ZAI_API_KEY",
    "ZAI_CODING_CN_API_KEY",
    "MISTRAL_API_KEY",
    "MINIMAX_API_KEY",
    "MINIMAX_CN_API_KEY",
    "MOONSHOT_API_KEY",
    "OPENCODE_API_KEY",
    "KIMI_API_KEY",
    "CLOUDFLARE_API_KEY",
    "TOGETHER_API_KEY",
    "FIREWORKS_API_KEY",
    "HF_TOKEN",
    "XIAOMI_API_KEY",
    "XIAOMI_TOKEN_PLAN_CN_API_KEY",
    "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
    "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
    "AWS_PROFILE",
    "AWS_ACCESS_KEY_ID",
    "AWS_BEARER_TOKEN_BEDROCK",
  ];

  function hasProviderEnv() {
    return providerEnvVars.some((name) => Boolean(env[name]?.trim()));
  }

  function agentDir() {
    return env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  }

  function hasAuthFile() {
    const authPath = join(agentDir(), "auth.json");
    if (!existsSync(authPath)) return false;
    try {
      const auth = JSON.parse(readFileSync(authPath, "utf8"));
      return Boolean(auth && typeof auth === "object" && Object.keys(auth).length > 0);
    } catch {
      return false;
    }
  }

  function hasCustomModelsFile() {
    const modelsPath = join(agentDir(), "models.json");
    if (!existsSync(modelsPath)) return false;
    try {
      const models = JSON.parse(readFileSync(modelsPath, "utf8"));
      return Boolean(models?.providers && typeof models.providers === "object" && Object.keys(models.providers).length > 0);
    } catch {
      return false;
    }
  }

  function hasProviderConfiguration() {
    return hasProviderEnv() || hasAuthFile() || hasCustomModelsFile();
  }

  function waitForExit(child: ChildProcess) {
    return new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.on("exit", (code, signal) => resolve({ code, signal }));
      child.on("error", reject);
    });
  }

  function findPiCli() {
    const candidates = [
      join(appDir, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js"),
      join(appDir, "..", "..", "@earendil-works", "pi-coding-agent", "dist", "cli.js"),
    ];
    return candidates.find((candidate) => existsSync(candidate));
  }

  async function maybeRunPiLogin() {
    if (env.PI_WEB_SKIP_PROVIDER_ONBOARDING === "1" || env.CI === "1" || hasProviderConfiguration()) return;

    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      console.warn("pi-web: no Pi provider credentials found. Run `pi` and use `/login`, or set an API key env var, to connect an LLM provider.");
      return;
    }

    console.log("\nNo Pi LLM provider configuration was found.");
    console.log("pi-web uses the same provider login as the Pi CLI.");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question("Open Pi now so you can run /login? [Y/n] ")).trim().toLowerCase();
    rl.close();
    if (answer === "n" || answer === "no") return;

    console.log("\nStarting Pi. Run /login, complete provider setup, then exit Pi to continue starting pi-web.\n");
    const piCli = findPiCli();
    if (!piCli) {
      console.warn("pi-web: could not find the bundled Pi CLI. Run `pi` and use `/login`, then start pi-web again.");
      return;
    }
    const result = await waitForExit(spawn(process.execPath, [piCli], { cwd: env.PI_WEB_CWD || process.cwd(), env, stdio: "inherit" }));
    if (result.code && result.code !== 0) console.warn(`pi-web: Pi exited with code ${result.code}; starting pi-web anyway.`);
  }


  await maybeRunPiLogin();
}
