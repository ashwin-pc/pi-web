import type { PaletteItem } from "../app/commandPalette.js";
import { iconElement } from "../app/icons.js";
import {
  arrangeTitleBarItems, compareTitleBarItems, readTitleBarDescriptor, titleBarItemActs, type TitleBarDescriptor,
} from "../../server/shared/titleBarItems.js";
import { activeAnchoredMenu, openAnchoredMenu, type AnchoredMenu, type MenuEntry } from "./anchoredMenu.js";
import { barActionOwner, type BarActions, type BarActionTarget } from "./barActions.js";
import type { BarPopover } from "./barPopover.js";

type Side = "left" | "right";
type SideState = { region: HTMLElement; items: TitleBarDescriptor[]; hidden: TitleBarDescriptor[]; more: HTMLButtonElement };

type Options = {
  /** The title bar row and its three regions. */
  bar: HTMLElement;
  left: HTMLElement;
  centre: HTMLElement;
  right: HTMLElement;
  popover: BarPopover;
  /** Calls the extension and shows its answer, the same way for every bar. */
  actions: BarActions;
  /** The command palette's keys, shown in a search box that opens it. */
  paletteKeys: string[];
  openCommandPalette: () => void;
  openPanel: (key: string) => void;
};

const ownerOf = (key: string) => barActionOwner({ slot: "title-bar", key });
/** Rounding noise allowed when asking whether items fit; anything more would show as a clipped edge. */
const SLACK = 0.01;

/** What the item is called where its text cannot stand alone: tooltips, the overflow menu and the action search. */
function itemLabel(item: TitleBarDescriptor) {
  const text = item.view.type === "status" ? item.view.text : undefined;
  if (!text) return item.title;
  // "CI passing" already says "CI".
  return text.toLowerCase().includes(item.title.toLowerCase()) ? text : `${item.title}: ${text}`;
}

/** Give `parent` exactly these children in this order, touching nothing when it already has them. */
function setChildren(parent: HTMLElement, children: HTMLElement[]) {
  if (parent.children.length === children.length && children.every((child, index) => parent.children[index] === child)) return;
  parent.replaceChildren(...children);
}

/**
 * The installed app's title bar row. Extensions say what each item shows and
 * what a click does (slot "title-bar"); everything about how the row looks
 * and behaves is decided here, so it stays one bar:
 *
 * - Three regions, left, centre and right, that never take space from each
 *   other. The centre's place and width come from the window alone
 *   (windowControlsOverlay.css). It holds one item; one too wide for it joins
 *   the right region.
 * - Within a region, higher priority first. Items that do not fit move, whole,
 *   into that region's overflow menu, lowest priority first. Nothing is cut.
 * - The row is one tab stop; arrow keys move along it.
 *
 * What a click on an item calls and shows is not decided here: that is the
 * same for every bar, in barActions.ts.
 */
export function createWebTitleBar(options: Options) {
  const { bar, popover } = options;
  let items: TitleBarDescriptor[] = [];
  let arranged = arrangeTitleBarItems(items);
  /** The item in the centre region now: the one that asked for it, unless it was too wide. */
  let centred: TitleBarDescriptor | undefined;
  let signature = "[]";
  const elements = new Map<string, HTMLElement>();
  /** What each element was drawn from, so an item that did not change keeps its element. */
  const drawn = new Map<string, string>();
  /** The overflow menu that is open, and the side it belongs to. */
  let overflow: { side: Side; menu: AnchoredMenu } | undefined;

  function moreButton(side: Side) {
    const more = document.createElement("button");
    more.type = "button";
    more.className = "titleBarItem titleBarItem--icon titleBarMore";
    more.dataset.more = side;
    more.hidden = true;
    more.setAttribute("aria-haspopup", "menu");
    more.setAttribute("aria-expanded", "false");
    more.append(iconElement("ellipsis"));
    more.addEventListener("click", () => {
      if (overflow?.side === side) return overflow.menu.close();
      popover.close();
      const menu = openAnchoredMenu(more, sides[side].hidden.map(menuEntry), {
        label: "More title bar items",
        onClose: () => { if (overflow?.menu === menu) overflow = undefined; },
      });
      overflow = { side, menu };
    });
    return more;
  }
  const sides: Record<Side, SideState> = {
    left: { region: options.left, items: [], hidden: [], more: moreButton("left") },
    right: { region: options.right, items: [], hidden: [], more: moreButton("right") },
  };

  const showing = () => bar.getClientRects().length > 0;

  function menuEntry(item: TitleBarDescriptor): MenuEntry {
    const text = item.view.type === "status" ? item.view.text : undefined;
    return {
      label: text || item.title,
      detail: text && !text.toLowerCase().includes(item.title.toLowerCase()) ? item.title : undefined,
      icon: item.icon ?? (item.view.type === "search" ? "search" : undefined),
      tone: item.view.tone,
      disabled: !titleBarItemActs(item),
      run: () => activate(item),
    };
  }

  /** The control a popover or menu for this item opens under: the item, or the overflow button holding it. */
  function anchorFor(key: string) {
    if (!showing()) return undefined;
    const element = elements.get(key);
    if (element && !element.hidden) return element;
    return Object.values(sides).find((side) => side.hidden.some((item) => item.key === key))?.more;
  }

  function markActive() {
    const owner = popover.owner();
    const active = items.find((item) => ownerOf(item.key) === owner);
    const control = active && anchorFor(active.key);
    for (const element of bar.querySelectorAll(".titleBarItem")) {
      // An open menu marks its own control.
      if (element !== activeAnchoredMenu()?.anchor()) element.classList.toggle("active", element === control);
    }
  }
  popover.onChange(markActive);

  /** The item as the shared bar action code sees it. */
  const target = (item: TitleBarDescriptor): BarActionTarget => ({
    slot: "title-bar", key: item.key, title: item.title, control: () => anchorFor(item.key), anchored: true,
  });

  function activate(item: TitleBarDescriptor) {
    if (item.invokes && !item.effect && !item.opens) return options.actions.invoke(target(item));
    activeAnchoredMenu()?.close();
    popover.close();
    if (item.effect?.type === "open-command-palette") options.openCommandPalette();
    else if (item.opens) options.openPanel(item.opens);
  }

  function itemElement(item: TitleBarDescriptor, inCentre: boolean) {
    const acts = titleBarItemActs(item);
    // A search box is only drawn as a box in the centre; elsewhere it is a search button.
    const search = item.view.type === "search" && inCentre;
    const iconOnly = item.view.type !== "status" && !search;
    const opensPalette = item.effect?.type === "open-command-palette";
    const element = document.createElement(acts ? "button" : "span");
    element.className = `titleBarItem${search ? " titleBarSearch" : iconOnly ? " titleBarItem--icon" : ""}`;
    element.dataset.key = item.key;
    element.dataset.tone = item.view.tone;
    element.dataset.type = search ? "search" : iconOnly ? "action" : "status";
    element.title = itemLabel(item);
    const icon = item.icon ?? (item.view.type === "search" ? "search" : undefined);
    if (icon) element.append(iconElement(icon));
    if (!iconOnly) {
      const text = document.createElement("span");
      text.className = "titleBarItemText";
      text.textContent = item.view.text || "";
      element.append(text);
    }
    if (search && opensPalette && options.paletteKeys.length) {
      const keys = document.createElement("span");
      keys.className = "titleBarSearchKeys";
      keys.append(...options.paletteKeys.map((name) => Object.assign(document.createElement("kbd"), { textContent: name })));
      element.append(keys);
    }
    if (element instanceof HTMLButtonElement) {
      element.type = "button";
      element.setAttribute("aria-label", itemLabel(item));
      if (opensPalette) {
        element.dataset.effect = "open-command-palette";
        element.setAttribute("aria-haspopup", "dialog");
        element.setAttribute("aria-expanded", "false");
      }
      element.addEventListener("click", () => activate(item));
    }
    elements.set(item.key, element);
    return element;
  }

  /**
   * Keep the open overflow menu with its side after the row was redrawn or
   * refitted: the same menu with the side's hidden items as they are now. It
   * closes only when that side has nothing hidden any more.
   */
  function syncOverflowMenu() {
    if (!overflow) return;
    const side = sides[overflow.side];
    if (side.more.hidden || !side.hidden.length) return overflow.menu.close();
    overflow.menu.setEntries(side.hidden.map(menuEntry));
    overflow.menu.reposition();
  }

  /** The row's buttons in reading order: left, centre, right. */
  const stops = () => Array.from(bar.querySelectorAll<HTMLButtonElement>("button.titleBarItem:not([hidden])"));

  /** One tab stop for the whole row; the arrow keys move within it. */
  function syncTabStops(current?: HTMLButtonElement) {
    const all = stops();
    const keep = current && all.includes(current) ? current : all.find((button) => button.tabIndex === 0) ?? all[0];
    for (const button of bar.querySelectorAll<HTMLButtonElement>("button.titleBarItem")) button.tabIndex = button === keep ? 0 : -1;
  }

  /** Which control in the row has the keyboard, by what it is rather than by element. */
  function focusedControl() {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !bar.contains(active)) return undefined;
    return active.dataset.key ?? (active.dataset.more ? `more:${active.dataset.more}` : undefined);
  }

  /** Put the keyboard back where it was after the row was redrawn or rearranged. */
  function restoreFocus(control: string | undefined) {
    if (!control || bar.contains(document.activeElement)) return;
    const target = control.startsWith("more:") ? sides[control.slice(5) as Side]?.more : anchorFor(control);
    if (target instanceof HTMLButtonElement && !target.hidden) target.focus({ preventScroll: true });
  }

  /**
   * Fit the items into the regions as they are now.
   *
   * The centre takes the item that asked for it, unless that item is wider
   * than the centre, in which case it joins the right region. Then each side
   * keeps as many of its own items as fit its own space, and the rest go,
   * whole, to its overflow menu.
   */
  function fit() {
    if (!showing()) {
      // The row went away (the overlay was switched off): so does whatever hung from it.
      overflow?.menu.close();
      options.actions.close("title-bar");
      return;
    }
    const focused = focusedControl();
    for (const element of elements.values()) element.hidden = false;

    const candidate = arranged.centre;
    const candidateElement = candidate && elements.get(candidate.key);
    // Measured in place. A search box fills the centre whatever the window's
    // width; anything else must fit as it is.
    setChildren(options.centre, candidateElement ? [candidateElement] : []);
    const fitsCentre = candidateElement && (candidate.view.type === "search"
      || candidateElement.getBoundingClientRect().width <= options.centre.getBoundingClientRect().width + SLACK);
    centred = fitsCentre ? candidate : undefined;
    if (!centred) setChildren(options.centre, []);
    sides.left.items = arranged.left;
    sides.right.items = candidate && !centred ? [...arranged.right, candidate].sort(compareTitleBarItems) : arranged.right;

    for (const side of Object.values(sides)) {
      const shown = side.items.map((item) => elements.get(item.key)!);
      setChildren(side.region, [...shown, side.more]);
      side.more.hidden = true;
      let visible = shown.length;
      // Summed by hand: a region that packs its items to the right overflows
      // to the left, which scrollWidth does not report.
      const gap = Number.parseFloat(getComputedStyle(side.region).columnGap) || 0;
      const overflows = () => {
        const widths = Array.from(side.region.children).flatMap((child) => (child as HTMLElement).hidden ? [] : [child.getBoundingClientRect().width]);
        return widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, widths.length - 1) > side.region.getBoundingClientRect().width + SLACK;
      };
      if (overflows()) {
        side.more.hidden = false;
        while (visible > 0 && overflows()) shown[--visible].hidden = true;
      }
      side.hidden = side.items.slice(visible);
      const label = `${side.hidden.length} more title bar ${side.hidden.length === 1 ? "item" : "items"}`;
      side.more.title = label;
      side.more.setAttribute("aria-label", label);
    }
    syncTabStops();
    restoreFocus(focused);
    // What is open follows its item, into the overflow button if that is where it went.
    syncOverflowMenu();
    options.actions.sync();
    if (popover.owner()?.startsWith("title-bar:")) popover.reposition();
    markActive();
  }

  function render(raw: unknown) {
    const next = (Array.isArray(raw) ? raw : []).flatMap((entry) => readTitleBarDescriptor(entry) ?? []);
    const nextSignature = JSON.stringify(next);
    // Session state is re-published often; only a real change redraws the row.
    if (nextSignature === signature) return;
    signature = nextSignature;
    items = next;
    const focused = focusedControl();
    arranged = arrangeTitleBarItems(items);
    // An item that did not change keeps its element, and with it the keyboard
    // and anything that hangs from it.
    const previous = new Map(elements);
    const previouslyDrawn = new Map(drawn);
    elements.clear();
    drawn.clear();
    for (const item of items) {
      const source = `${item === arranged.centre}\n${JSON.stringify(item)}`;
      const kept = previouslyDrawn.get(item.key) === source ? previous.get(item.key) : undefined;
      if (kept) elements.set(item.key, kept);
      else itemElement(item, item === arranged.centre);
      drawn.set(item.key, source);
    }
    // A popover stays open while its item is still there, even if the item's
    // text changed. fit() does the same for an open overflow menu.
    const owner = popover.owner();
    if (owner?.startsWith("title-bar:") && !items.some((item) => ownerOf(item.key) === owner)) popover.close();
    fit();
    restoreFocus(focused);
  }

  bar.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const all = stops();
    const index = all.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    const target = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1
      : event.key === "Home" ? 0 : event.key === "End" ? all.length - 1 : undefined;
    if (target === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const next = all[Math.min(Math.max(target, 0), all.length - 1)];
    next.focus();
    syncTabStops(next);
  });
  bar.addEventListener("focusin", (event) => {
    if (event.target instanceof HTMLButtonElement && event.target.matches(".titleBarItem")) syncTabStops(event.target);
  });

  // The window was resized, or the title bar was switched on or off: fit again.
  let pending = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(fit);
  }).observe(bar);

  return {
    render,
    /** The search box in the centre that opens the command palette, if an extension added one. */
    paletteField: () => options.centre.querySelector<HTMLElement>('.titleBarSearch[data-effect="open-command-palette"]'),
    /**
     * One action-search entry per clickable item, in the row's order, while
     * the row is showing. An item that opens the action search is not listed
     * in it.
     */
    paletteItems: (): PaletteItem[] => !showing() ? [] : [...sides.left.items, ...(centred ? [centred] : []), ...sides.right.items]
      .filter((item) => titleBarItemActs(item) && item.effect?.type !== "open-command-palette")
      .map((item) => ({ id: ownerOf(item.key), title: itemLabel(item), group: "Title bar", run: () => activate(item) })),
  };
}
