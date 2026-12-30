/*
 * Bar actions: an extension's control in one of pi-web's bars, whose click
 * calls the extension and shows its answer under the control. A status bar
 * header action and a title bar item are both bar actions, and they share
 * this one contract: the server checks an answer here, and the browser reads
 * it back here, whichever bar the control is in.
 *
 * An answer is text, a menu of choices, or the extension's own HTML. When the
 * user picks a choice or uses a control in that HTML, the handler is called
 * again with what they did.
 */

import { isIconName, type IconName } from "./iconNames.js";
import { oneLine } from "./titleBarItems.js";

/** Effects a bar action's answer may ask the host to run. */
export const BAR_ACTION_EFFECTS = ["open-panel", "open-command-palette"] as const;

export type BarActionEffect = { type: "open-panel"; key: string } | { type: "open-command-palette" };

/** One choice in the menu a bar action drops when its handler answers with `menu`. */
export type BarMenuEntry = {
  label: string;
  /** Handed back to the handler when the user picks this entry. */
  value: string;
  icon?: IconName;
  checked?: boolean;
  disabled?: boolean;
};

/** A menu longer than this is cut; a list that long wants a panel. */
export const BAR_MENU_LIMIT = 50;
/** A label longer than this is cut. */
export const BAR_MENU_LABEL_LIMIT = 80;
/** A value longer than this is rejected: it is handed back as it was given, never shortened. */
export const BAR_MENU_VALUE_LIMIT = 500;

/** What a bar action answered with, after checking. At most one of `markdown`, `menu` and `html`. */
export type BarActionResult = {
  markdown?: string;
  menu?: BarMenuEntry[];
  html?: string;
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

/** Check the menu a handler answered with. `undefined` means it answered with no menu. */
export function normalizeBarMenu(value: unknown, name: string): BarMenuEntry[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new TypeError(`${name} menu must be a list of entries`);
  if (!value.length) throw new TypeError(`${name} menu has no entries`);
  return value.slice(0, BAR_MENU_LIMIT).map((entry) => {
    if (!isRecord(entry)) throw new TypeError(`Each ${name.toLowerCase()} menu entry must be an object`);
    const label = oneLine(entry.label, BAR_MENU_LABEL_LIMIT);
    if (!label) throw new TypeError(`Each ${name.toLowerCase()} menu entry needs a label`);
    if (typeof entry.value !== "string" || !entry.value) throw new TypeError(`${name} menu entry "${label}" needs a value`);
    if (entry.value.length > BAR_MENU_VALUE_LIMIT) throw new TypeError(`${name} menu entry "${label}" has a value longer than ${BAR_MENU_VALUE_LIMIT} characters`);
    if (entry.icon !== undefined && !isIconName(entry.icon)) throw new TypeError(`${name} menu entry "${label}" has an unknown icon "${String(entry.icon)}"`);
    return {
      label,
      value: entry.value,
      ...(entry.icon ? { icon: entry.icon as IconName } : {}),
      ...(typeof entry.checked === "boolean" ? { checked: entry.checked } : {}),
      ...(entry.disabled === true ? { disabled: true } : {}),
    };
  });
}

/**
 * Check what an extension's handler answered with. A click must show or open
 * something, so an empty answer to a click is an error. After a pick or an
 * action (`answering`) the handler may answer with nothing, which closes what
 * was open. A panel that is not registered is always an error, and so is more
 * than one of `markdown`, `menu` and `html`.
 */
export function normalizeBarActionResult(result: unknown, checks: BarActionChecks, answering = false): BarActionResult {
  const answer = isRecord(result) ? result : {};
  const markdown = checks.text(answer.markdown, checks.budget);
  const html = checks.text(answer.html, checks.budget);
  const menu = normalizeBarMenu(answer.menu, checks.name);
  if ([markdown, html, menu].filter(Boolean).length > 1) throw new Error(`${checks.name} returned more than one of markdown, menu and html`);
  const asked = Array.isArray(answer.effects) ? answer.effects.filter(isRecord) : [];
  const effects: BarActionEffect[] = [];
  const panel = checks.key(asked.find((effect) => effect.type === "open-panel")?.key);
  if (panel) {
    if (!checks.panelExists(panel)) throw new Error(`${checks.name} returned unknown panel "${panel}"`);
    effects.push({ type: "open-panel", key: panel });
  }
  if (asked.some((effect) => effect.type === "open-command-palette")) effects.push({ type: "open-command-palette" });
  if (!answering && !markdown && !html && !menu && !effects.length) throw new Error(`${checks.name} returned no result`);
  return { ...(markdown ? { markdown } : {}), ...(menu ? { menu } : {}), ...(html ? { html } : {}), ...(effects.length ? { effects } : {}) };
}

/** A bar action's answer as the browser acts on it. */
export type BarActionAnswer = {
  /** Heading for the popover, when the extension names one. */
  label?: string;
  markdown?: string;
  menu?: BarMenuEntry[];
  html?: string;
  /** Key of a panel to open. */
  panel?: string;
  /** Open the action search. */
  palette: boolean;
};

/** Read the menu the server sent. Malformed entries are skipped. */
export function readBarMenu(raw: unknown): BarMenuEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const entries = raw.slice(0, BAR_MENU_LIMIT).flatMap((entry): BarMenuEntry[] => {
    const label = isRecord(entry) ? oneLine(entry.label, BAR_MENU_LABEL_LIMIT) : undefined;
    if (!isRecord(entry) || !label || typeof entry.value !== "string" || !entry.value) return [];
    return [{
      label,
      value: entry.value,
      ...(isIconName(entry.icon) ? { icon: entry.icon } : {}),
      ...(typeof entry.checked === "boolean" ? { checked: entry.checked } : {}),
      ...(entry.disabled === true ? { disabled: true } : {}),
    }];
  });
  return entries.length ? entries : undefined;
}

/** Read the answer the server sent. Anything malformed is left out. */
export function readBarActionAnswer(data: unknown): BarActionAnswer {
  const answer = isRecord(data) ? data : {};
  const menu = readBarMenu(answer.menu);
  const effects = Array.isArray(answer.effects) ? answer.effects.filter(isRecord) : [];
  const panel = effects.find((effect) => effect.type === "open-panel" && typeof effect.key === "string" && effect.key)?.key as string | undefined;
  return {
    ...(typeof answer.label === "string" && answer.label ? { label: answer.label } : {}),
    ...(typeof answer.markdown === "string" && answer.markdown ? { markdown: answer.markdown } : {}),
    ...(menu ? { menu } : {}),
    ...(typeof answer.html === "string" && answer.html ? { html: answer.html } : {}),
    ...(panel ? { panel } : {}),
    palette: effects.some((effect) => effect.type === "open-command-palette"),
  };
}
