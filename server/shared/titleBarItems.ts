/*
 * Title bar items: what an extension may put in the installed app's title bar
 * row, shared by the server (which checks a contribution when it is
 * registered) and the browser (which draws it). Neither side trusts the other:
 * the server normalizes what extensions give it, and the browser re-reads
 * what the server sends.
 */
import { isIconName, type IconName } from "./iconNames.js";

export const TITLE_BAR_REGIONS = ["left", "center", "right"] as const;
export type TitleBarRegion = (typeof TITLE_BAR_REGIONS)[number];

export const TITLE_BAR_TONES = ["neutral", "accent", "success", "warning", "danger"] as const;
export type TitleBarTone = (typeof TITLE_BAR_TONES)[number];

/**
 * How pi-web draws an item. Extensions never pick "status" or "action": text
 * makes a status item and an icon alone makes a button. Only a search box is
 * asked for by name.
 */
export type TitleBarItemType = "status" | "action" | "search";

/** Host actions an item runs in the browser, with no round trip to the extension. */
export const TITLE_BAR_EFFECTS = ["open-command-palette"] as const;
export type TitleBarEffect = { type: (typeof TITLE_BAR_EFFECTS)[number] };

/** One line of this many characters at most; longer text is cut. */
export const TITLE_BAR_TEXT_LIMIT = 40;

export type TitleBarItemShape = {
  title: string;
  icon?: IconName;
  view: { text?: string; tone: TitleBarTone; type: TitleBarItemType };
  region: TitleBarRegion;
  priority: number;
};

/** Everything the browser needs to draw one item and answer a click on it. */
export type TitleBarDescriptor = TitleBarItemShape & {
  key: string;
  /** Key of the panel a click opens. */
  opens?: string;
  effect?: TitleBarEffect;
  /** A click asks the extension what to show. */
  invokes: boolean;
};

const regions: ReadonlySet<unknown> = new Set(TITLE_BAR_REGIONS);
const tones: ReadonlySet<unknown> = new Set(TITLE_BAR_TONES);
const effects: ReadonlySet<unknown> = new Set(TITLE_BAR_EFFECTS);

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** Control characters removed, runs of whitespace folded to one space, trimmed and cut. */
export function oneLine(value: unknown, limit: number) {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, limit).trimEnd() : undefined;
}

export function isTitleBarEffect(value: unknown): value is TitleBarEffect {
  return isRecord(value) && effects.has(value.type);
}

/**
 * Check a contribution an extension registered and work out how it is drawn.
 * Mistakes an author makes once, such as an unknown icon or an item that can
 * do nothing, throw with a message that says what to change. Text that varies
 * at run time is never an error: it is folded to one line and cut to length.
 */
export function normalizeTitleBarItem(spec: unknown): TitleBarItemShape {
  if (!isRecord(spec)) throw new TypeError("Title bar contribution must be an object");
  const title = oneLine(spec.title, 200);
  if (!title) throw new TypeError("Title bar contribution requires a title");
  if (spec.icon !== undefined && !isIconName(spec.icon)) {
    throw new TypeError(`Title bar contribution has an unknown icon "${String(spec.icon)}"; the extension docs list the icons pi-web ships`);
  }
  const icon = spec.icon as IconName | undefined;
  if (spec.view !== undefined && !isRecord(spec.view)) throw new TypeError("Title bar contribution view must be an object");
  const view = spec.view ?? {};
  if (view.type !== undefined && view.type !== "search") throw new TypeError('Title bar contribution view.type can only be "search"');
  if (view.tone !== undefined && !tones.has(view.tone)) {
    throw new TypeError(`Title bar contribution has an unknown tone "${String(view.tone)}"; use ${TITLE_BAR_TONES.join(", ")}`);
  }
  const text = oneLine(view.text, TITLE_BAR_TEXT_LIMIT);
  const clicks = [spec.opens, spec.invoke, spec.effect].filter((field) => field !== undefined).length;
  if (clicks > 1) throw new TypeError("Title bar contribution takes one of opens, invoke and effect");

  let type: TitleBarItemType;
  if (view.type === "search") {
    if (!text) throw new TypeError("A title bar search box needs view.text as its placeholder");
    if (!clicks) throw new TypeError("A title bar search box needs opens, invoke or effect");
    type = "search";
  } else if (text) {
    type = "status";
  } else if (icon) {
    if (!clicks) throw new TypeError("An icon-only title bar item needs opens, invoke or effect");
    type = "action";
  } else {
    throw new TypeError("Title bar contribution needs view.text or an icon");
  }

  if (spec.region !== undefined && !regions.has(spec.region)) {
    throw new TypeError(`Title bar contribution has an unknown region "${String(spec.region)}"; use ${TITLE_BAR_REGIONS.join(", ")}`);
  }
  if (spec.priority !== undefined && !(typeof spec.priority === "number" && Number.isFinite(spec.priority))) {
    throw new TypeError("Title bar contribution priority must be a number");
  }
  return {
    title,
    ...(icon ? { icon } : {}),
    view: { ...(text ? { text } : {}), tone: (view.tone as TitleBarTone | undefined) ?? "neutral", type },
    region: (spec.region as TitleBarRegion | undefined) ?? (type === "search" ? "center" : "right"),
    priority: (spec.priority as number | undefined) ?? 0,
  };
}

/** Read one item the server sent. Anything malformed is skipped, never drawn half-right. */
export function readTitleBarDescriptor(raw: unknown): TitleBarDescriptor | undefined {
  if (!isRecord(raw) || typeof raw.key !== "string" || !raw.key || !isRecord(raw.view)) return undefined;
  const type = raw.view.type;
  if (type !== "status" && type !== "action" && type !== "search") return undefined;
  const text = oneLine(raw.view.text, TITLE_BAR_TEXT_LIMIT);
  const icon = isIconName(raw.icon) ? raw.icon : undefined;
  if (type === "action" ? !icon : !text) return undefined;
  const opens = typeof raw.opens === "string" && raw.opens ? raw.opens : undefined;
  const effect = isTitleBarEffect(raw.effect) ? { type: raw.effect.type } : undefined;
  return {
    key: raw.key,
    title: oneLine(raw.title, 200) || text || raw.key,
    ...(icon ? { icon } : {}),
    view: { ...(text ? { text } : {}), tone: tones.has(raw.view.tone) ? raw.view.tone as TitleBarTone : "neutral", type },
    region: regions.has(raw.region) ? raw.region as TitleBarRegion : type === "search" ? "center" : "right",
    priority: typeof raw.priority === "number" && Number.isFinite(raw.priority) ? raw.priority : 0,
    ...(opens ? { opens } : {}),
    ...(effect ? { effect } : {}),
    invokes: raw.invokes === true,
  };
}

/** True when a click on the item does something. */
export function titleBarItemActs(item: Pick<TitleBarDescriptor, "opens" | "effect" | "invokes">) {
  return Boolean(item.opens || item.effect || item.invokes);
}

/** Higher priority first; the key breaks ties. */
export function compareTitleBarItems(a: { key: string; priority: number }, b: { key: string; priority: number }) {
  return b.priority - a.priority || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

/**
 * Put items in their regions. Within a region the higher priority comes
 * first, and the key breaks ties, so the bar looks the same however and
 * whenever the extensions registered. The centre holds one item: the highest
 * priority that asked for it. Any other item that asked for the centre joins
 * the right region.
 */
export function arrangeTitleBarItems<T extends { key: string; region: TitleBarRegion; priority: number }>(items: readonly T[]) {
  const sorted = [...items].sort(compareTitleBarItems);
  const centre = sorted.find((item) => item.region === "center");
  return {
    left: sorted.filter((item) => item.region === "left"),
    centre,
    right: sorted.filter((item) => item.region === "right" || (item.region === "center" && item !== centre)),
  };
}
