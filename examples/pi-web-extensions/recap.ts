/** Opt-in Catch me up prompt chip. No model work happens until the user sends. */
import { buildContextEntries, sessionEntryToContextMessages } from "@earendil-works/pi-coding-agent";
import type { PiWebExtensionAPI, PiWebExtensionContext } from "@ashwin-pc/pi-web/extensions";

const KEY = "recap.chip";
const SETTINGS_ID = "recap.settings";
const HOUR = 3_600_000;
// Node timers overflow above this delay. Long thresholds use bounded checkpoints.
const MAX_DELAY = 2_147_483_647;
const PROMPT = "Catch me up on this session: what we set out to do, what is done, and what is still open or waiting on me. Keep it short.";

function timestamp(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim()
    ? (/^[+-]?\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : Date.parse(value)) : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

function hours(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.round(Math.max(0, Math.min(8760, value))) : 4;
}

export default function recapExtension(pi: PiWebExtensionAPI) {
  let registered = false;
  let threshold = 4;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clearTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function recompute(ctx: PiWebExtensionContext) {
    clearTimer();
    if (!registered || threshold === 0) return { suggestions: [] };
    // Use the public SDK's transcript projection, not context edits/model context.
    // Hidden custom entries must not make a visible conversation look newer.
    const latest = buildContextEntries(ctx.sessionManager.getBranch())
      .flatMap(sessionEntryToContextMessages)
      .filter(message => message.role !== "custom" || message.display !== false).at(-1);
    const last = timestamp(latest?.timestamp);
    if (last === undefined) return { suggestions: [] };
    const remaining = last + threshold * HOUR - Date.now();
    if (remaining <= 0) return { suggestions: [{ label: "Catch me up", prompt: PROMPT }] };
    timer = setTimeout(() => {
      recompute(ctx);
      ctx.ui.web.update(KEY);
    }, Math.min(MAX_DELAY, Math.max(1, remaining)));
    timer.unref?.();
    return { suggestions: [] };
  }

  function refresh(ctx: PiWebExtensionContext) {
    if (!registered) return;
    recompute(ctx);
    ctx.ui.web.update(KEY);
  }

  pi.on("session_start", async (_event, ctx) => {
    const capabilities = ctx.ui.web?.capabilities;
    if (!capabilities?.slots.includes("composer-suggestion") || !capabilities.kinds.includes("rendered")) return;
    await ctx.ui.web.registerSettings({
      id: SETTINGS_ID,
      title: "Recap",
      schemaVersion: 1,
      fields: [{
        key: "catchUpAfterHours", type: "number", default: 4, min: 0, max: 8760,
        label: "Catch me up after (hours)",
        description: "Whole hours (fractions rounded). 0 means Never; maximum 8760 hours.",
      }],
      onChange: values => {
        threshold = hours(values.catchUpAfterHours);
        refresh(ctx);
      },
    });
    const { values } = await ctx.ui.web.getSettings(SETTINGS_ID);
    threshold = hours(values.catchUpAfterHours);
    registered = true;
    ctx.ui.web.contribute(KEY, {
      slot: "composer-suggestion", kind: "rendered", title: "Recap",
      render: () => recompute(ctx),
    });
    recompute(ctx);
  });

  pi.on("agent_end", (_event, ctx) => refresh(ctx));
  pi.on("session_tree", (_event, ctx) => refresh(ctx));
  pi.on("session_compact", (_event, ctx) => refresh(ctx));
  pi.on("session_shutdown", (_event, ctx) => {
    clearTimer();
    if (registered) ctx.ui.web.contribute(KEY, undefined);
    registered = false;
  });
}
