/*
 * Bar actions: an extension's control in one of pi-web's bars, whose click
 * calls the extension and shows its answer under the control. A status bar
 * header action and a title bar item are both bar actions, and they share
 * this one contract: the server checks an answer here, and the browser reads
 * it back here, whichever bar the control is in.
 */

/** Effects a bar action's answer may ask the host to run. */
export const BAR_ACTION_EFFECTS = ["open-panel", "open-command-palette"] as const;

export type BarActionEffect = { type: "open-panel"; key: string } | { type: "open-command-palette" };

/** What a bar action answered with, after checking. */
export type BarActionResult = {
  markdown?: string;
  effects?: BarActionEffect[];
};

export type BarActionChecks = {
  /** What the control is called in error messages, such as "Header action". */
  name: string;
  /** Longest text content accepted; longer is cut. */
  budget: number;
  /** The host's cleaners for free text and for contribution keys. */
  text: (value: unknown, limit: number) => string | undefined;
  key: (value: unknown) => string | undefined;
  /** Whether a panel is registered under this key. */
  panelExists: (key: string) => boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * Check what an extension's handler answered a click with. A click must show
 * or open something, so an empty answer is an error, as is a panel that is
 * not registered.
 */
export function normalizeBarActionResult(result: unknown, checks: BarActionChecks): BarActionResult {
  const answer = isRecord(result) ? result : {};
  const markdown = checks.text(answer.markdown, checks.budget);
  const asked = Array.isArray(answer.effects) ? answer.effects.filter(isRecord) : [];
  const effects: BarActionEffect[] = [];
  const panel = checks.key(asked.find((effect) => effect.type === "open-panel")?.key);
  if (panel) {
    if (!checks.panelExists(panel)) throw new Error(`${checks.name} returned unknown panel "${panel}"`);
    effects.push({ type: "open-panel", key: panel });
  }
  if (asked.some((effect) => effect.type === "open-command-palette")) effects.push({ type: "open-command-palette" });
  if (!markdown && !effects.length) throw new Error(`${checks.name} returned no result`);
  return { ...(markdown ? { markdown } : {}), ...(effects.length ? { effects } : {}) };
}

/** A bar action's answer as the browser acts on it. */
export type BarActionAnswer = {
  /** Heading for the popover, when the extension names one. */
  label?: string;
  markdown?: string;
  /** Key of a panel to open. */
  panel?: string;
  /** Open the action search. */
  palette: boolean;
};

/** Read the answer the server sent. Anything malformed is left out. */
export function readBarActionAnswer(data: unknown): BarActionAnswer {
  const answer = isRecord(data) ? data : {};
  const effects = Array.isArray(answer.effects) ? answer.effects.filter(isRecord) : [];
  const panel = effects.find((effect) => effect.type === "open-panel" && typeof effect.key === "string" && effect.key)?.key as string | undefined;
  return {
    ...(typeof answer.label === "string" && answer.label ? { label: answer.label } : {}),
    ...(typeof answer.markdown === "string" && answer.markdown ? { markdown: answer.markdown } : {}),
    ...(panel ? { panel } : {}),
    palette: effects.some((effect) => effect.type === "open-command-palette"),
  };
}
