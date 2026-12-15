import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";

// pi-web keeps idle cache warming opt-in by replacing `getCacheWarmingMode` on the session's
// settings manager (keepIdleCacheWarmingOptIn in server/session/piFactory.ts). That only works
// while Pi's cache warmer asks that method for its mode each time. If a later Pi reads the mode
// another way, this fails, instead of every open session quietly paying for idle refreshes.
it("Pi's cache warmer reads its mode through the settings manager method pi-web replaces", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-cache-warming-"));
  const loader = new DefaultResourceLoader({ cwd, agentDir: cwd, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
  let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
  try {
    await loader.reload();
    const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false });
    await modelRuntime.setRuntimeApiKey("openai", "offline-test-key");
    const model = modelRuntime.getAvailableSnapshot().find((candidate) => candidate.provider === "openai")!;
    const settingsManager = SettingsManager.inMemory();
    ({ session } = await createAgentSession({ cwd, agentDir: cwd, resourceLoader: loader, modelRuntime, model, settingsManager, sessionManager: SessionManager.create(cwd, join(cwd, "sessions")) }));

    const mode = vi.fn<() => "off" | "streaming" | "idle">(() => "streaming");
    settingsManager.getCacheWarmingMode = mode;
    expect(session.cacheWarmingStatus).toBeDefined();
    expect(session.cacheWarmingStatus?.reason).not.toBe("cache warming disabled");
    expect(mode).toHaveBeenCalled();

    mode.mockReturnValue("off");
    expect(session.cacheWarmingStatus).toEqual({ state: "inactive", reason: "cache warming disabled" });
  } finally {
    session?.dispose();
    await rm(cwd, { recursive: true, force: true });
  }
});
