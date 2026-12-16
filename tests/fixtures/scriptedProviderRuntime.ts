/** Keep this finite fixture's command/tool surface closed using normal SDK settings.
 * These application-default extensions have separate product coverage. New builtins
 * are not wildcard-disabled: the existing resource/command checks must reject drift. */
export const fixtureDisabledBuiltinExtensions = Object.freeze([
  "-builtin:codemode",
  "-builtin:tool-search",
  "-builtin:mcp",
] as const);

/** Retry is disabled for ordinary fixture runs; only native branch-summary retry opts in. */
export type SdkRuntimePreset = "standard" | "branchSummaryRetry";
export function sdkRetrySettings(preset: SdkRuntimePreset) {
  if (preset === "branchSummaryRetry")
    return {
      enabled: true,
      maxRetries: 3,
      baseDelayMs: 400,
      maxAgentDelayMs: 800,
      provider: { maxRetries: 0 },
    };
  if (preset === "standard") return { enabled: false, maxRetries: 0, provider: { maxRetries: 0 } };
  throw new Error("Unknown SDK runtime preset");
}
