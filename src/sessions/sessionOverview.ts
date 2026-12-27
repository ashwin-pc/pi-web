import type { SessionLaneDefinition, SessionLaneEntry, SessionLaneId, SessionMarkerColorId } from "../app/types.js";
import { sessionLaneIcon } from "./lanes.js";
import { closeWindowPicker, openWindowPicker } from "./windowPicker.js";
import { laneIcon } from "../../server/shared/sessionLanes.js";
import { iconElement, setIcon, type IconName } from "../app/icons.js";
import { renderSessionActivity, type SessionActivityIndicator } from "./sessionActivity.js";
import { overviewCardSizes, readOverviewPreferences, writeOverviewPreferences, type OverviewLayout } from "./overviewPreferences.js";
import { createOverviewHints } from "./overviewHints.js";
import { attachWindowTabReorder } from "./windowTabReorder.js";
import { attachWindowSwipe } from "./overviewWindowSwipe.js";
import { createNotePopover } from "./overviewNotePopover.js";
import { animateReorderLayout, prefersReducedReorderMotion } from "../components/reorderMotion.js";

import { installOverviewGesture } from "./overviewGesture.js";
import { ResponsePreviews } from "./responsePreviews.js";
import { renderTranscriptPreview } from "./transcriptPreview.js";

export interface OverviewItem {
  id: string; title: string; firstMessage?: string; note?: string; cwd?: string; age?: string;
  marker?: SessionMarkerColorId; unread: boolean;
  indicator: SessionActivityIndicator;
}
export interface OverviewSnapshot {
  laneDefinitions: SessionLaneDefinition[]; focusedLane: SessionLaneId;
  entries: SessionLaneEntry[]; items: OverviewItem[]; returnSessionId: string; writable: boolean; layoutReady: boolean;
  buckets: { id: SessionMarkerColorId; label: string }[];
}
interface OverviewActions {
  snapshot(): OverviewSnapshot;
  loadMetadata(): Promise<void>;
  loadPreviews(ids: string[], signal: AbortSignal): Promise<import("../../server/session/responsePreview.js").PreviewSeeds>;
  close(): void;
  openSession(id: string, cwd?: string): void;
  openRecents(): void;
  switchLane(lane: SessionLaneId): void;
  createLane(): void;
  renameLane(lane: SessionLaneId): void;
  reorderWindows(id: SessionLaneId, target: SessionLaneId): boolean;
  deleteLane(lane: SessionLaneId): void;
  attachInspector(element: HTMLElement, id: string): void;
  inspect(element: HTMLElement, id: string): void;
  reorder(entries: SessionLaneEntry[], movedId: string): void;
}
export function matchesOverviewItem(item: OverviewItem, filter: { search: string; showRead: boolean; bucket?: SessionMarkerColorId; returnSessionId?: string }) {
  return (!filter.bucket || item.marker === filter.bucket)
    && `${item.title} ${item.firstMessage || ""} ${item.note || ""}`.toLowerCase().includes(filter.search.trim().toLowerCase())
    && (filter.showRead || item.id === filter.returnSessionId || item.unread || item.indicator.kind !== "none");
}

export function isTerminalOverviewDragClick(event: { isTrusted: boolean; detail: number; pointerId?: number }, pointerId: number) {
  if (!event.isTrusted || event.detail <= 0) return false;
  return typeof event.pointerId !== "number" || !Number.isFinite(event.pointerId) || event.pointerId < 0 || event.pointerId === pointerId;
}

/** Presentation lifetime only; navigation/history owns which main view is active. */
export function createSessionOverview(actions: OverviewActions) {
  const saved = readOverviewPreferences();
  // The selected window is the one the session bar shows; the tabs only mirror and change it.
  let lane: SessionLaneId = saved?.lane && saved.lane !== "all" ? saved.lane : "pinned";
  let shownLane: SessionLaneId | undefined;
  let layout: OverviewLayout = saved?.layout || "cards";
  let cardSize = saved?.cardSize ?? 1;
  let search = saved?.search || "";
  let showRead = saved?.showRead || false;
  let optionsOpen = false;
  let windowOrderAnnouncement = "";
  let bucket = saved?.bucket;
  let scrollTop = saved?.scrollTop || 0;
  let restoringScroll: { top: number; revealReturn: boolean } | undefined;
  let root: HTMLElement | undefined;
  let body: HTMLElement | undefined;
  let returnFocus: HTMLElement | undefined;
  let cleanup: (() => void) | undefined;
  let cancelReorder: (() => void) | undefined;
  let structure = "";
  let rebuilding = false;
  let terminalDrag: { surface: HTMLElement; pointerId: number } | undefined;
  let snapshot: OverviewSnapshot;
  let observer: IntersectionObserver | undefined;
  const previews = new ResponsePreviews(paintPreviews, actions.loadPreviews);
  function paintPreviews() {
    if (!root || root.querySelector(".reorder-pressed,.dragging")) return;
    for (const card of root.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")) {
      const element = card.querySelector<HTMLElement>(".sessionLaneDrawerPreview")!;
      const id = card.dataset.sessionId!;
      if (layout === "cards" && previews.values.has(id)) renderTranscriptPreview(element, previews.values.get(id), id);
      else { element.replaceChildren(); delete element.dataset.preview; delete element.dataset.ownerSessionId; }
    }
  }
  function updateVisiblePreviews() {
    if (!root || !body || !snapshot.layoutReady) return;
    const viewport = body.getBoundingClientRect();
    const ids = [...root.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")].filter(card => {
      const rect = card.getBoundingClientRect();
      return layout === "cards" && !card.hidden && !card.closest<HTMLElement>(".sessionLaneDrawerSection")?.hidden && rect.bottom > viewport.top && rect.top < viewport.bottom;
    }).slice(0, 32).map(card => card.dataset.sessionId!);
    previews.visible(ids); paintPreviews();
  }
  const laneOrder = () => snapshot.laneDefinitions.map(value => value.id);
  const laneDefinition = (id: SessionLaneId) => snapshot.laneDefinitions.find(value => value.id === id);
  const laneLabel = (id: SessionLaneId) => laneDefinition(id)?.name || "Window";
  /** The window that comes forward when the selected one no longer exists. */
  const firstLane = () => snapshot.laneDefinitions[0]?.id ?? lane;
  const structureKey = (value: OverviewSnapshot) => JSON.stringify(value.laneDefinitions) + value.entries.map(entry => `${entry.sessionId}:${entry.lane}`).join("|");
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let savedKey = "";
  function save() {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = undefined;
    const preferences = { lane, layout, cardSize, search, showRead, bucket, scrollTop: restoringScroll?.top ?? scrollTop };
    const key = JSON.stringify(preferences);
    if (key === savedKey) return;
    writeOverviewPreferences(preferences);
    savedKey = key;
  }
  function scheduleScrollSave() {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    const owner = root;
    const timer = setTimeout(() => {
      if (saveTimer !== timer) return;
      saveTimer = undefined;
      if (root === owner && owner?.isConnected) save();
    }, 100);
    saveTimer = timer;
  }
  function changeView() { restoringScroll = undefined; patch(); save(); }
  const button = (label: string, action: () => void) => {
    const node = document.createElement("button"); node.type = "button"; node.textContent = label; node.setAttribute("aria-label", label); node.addEventListener("click", () => action()); return node;
  };
  const iconButton = (label: string, icon: IconName, action: () => void) => {
    const node = button(label, action); node.title = label; node.replaceChildren(iconElement(icon)); return node;
  };
  /** Bring the selected window into view: its tab in the strip and, on a board, its column. */
  function revealFocused() {
    const tab = root?.querySelector<HTMLElement>('[role=tab][aria-selected="true"]'); const tabs = tab?.parentElement;
    if (tab && tabs) {
      const bounds = tabs.getBoundingClientRect(), rect = tab.getBoundingClientRect();
      if (rect.left < bounds.left) tabs.scrollLeft += rect.left - bounds.left;
      else if (rect.right > bounds.right) tabs.scrollLeft += rect.right - bounds.right;
    }
    if (layout !== "board" || !body) return;
    const section = [...body.querySelectorAll<HTMLElement>(".sessionLaneDrawerSection")].find(node => node.dataset.lane === lane);
    if (!section) return;
    const bounds = body.getBoundingClientRect(), rect = section.getBoundingClientRect();
    if (rect.left < bounds.left + 12) body.scrollLeft += rect.left - bounds.left - 12;
    else if (rect.right > bounds.right - 12) body.scrollLeft += rect.right - bounds.right + 12;
  }
  function chooseWindow(next: SessionLaneId, focusTab = true) {
    cancelReorder?.(); lane = next; actions.switchLane(next); changeView();
    if (focusTab) root?.querySelector<HTMLElement>('[role=tab][aria-selected="true"]')?.focus({ preventScroll: true });
    revealFocused();
  }
  const hints = createOverviewHints();
  const notes = createNotePopover({ note: id => snapshot.items.find(value => value.id === id)?.note });
  /** Name the touch gesture of the current layout: dragging on a board, swiping between windows elsewhere. */
  function offerHint() { hints.offer(layout === "board" ? "drag" : laneOrder().length > 1 ? "swipe" : undefined); }
  function hide() {
    if (!root) return;
    scrollTop = restoringScroll?.top ?? body?.scrollTop ?? 0;
    restoringScroll = undefined;
    cleanup?.(); cleanup = undefined; previews.close(); root = body = undefined;
    optionsOpen = false; windowOrderAnnouncement = ""; shownLane = undefined; hints.hide(); notes.close();
    save();
    if (!document.querySelector(".sessionInspectorBackdrop,.sessionNoteEditorBackdrop")) (returnFocus?.isConnected ? returnFocus : document.querySelector<HTMLElement>(".sessionOverviewButton"))?.focus({ preventScroll: true });
    returnFocus = undefined;
  }
  function close() { actions.close(); }
  function select(action: () => void) { action(); }
  function buildHeader(drawer: HTMLElement) {
    const header = document.createElement("header");
    const title = document.createElement("h2"); title.textContent = "Sessions";
    const summary = document.createElement("span"); summary.className = "sessionLaneDrawerSummary";
    const recents = button("Recents", () => select(actions.openRecents));
    const closeButton = button("Close session overview", close);
    for (const [control, icon] of [[recents, "rotate-ccw"], [closeButton, "x"]] as const) {
      control.title = control.getAttribute("aria-label")!;
      control.className = "sessionOverviewHeaderAction";
      control.replaceChildren(iconElement(icon));
    }
    const modes = document.createElement("div"); modes.className = "sessionOverviewModes"; modes.setAttribute("role", "group"); modes.setAttribute("aria-label", "View mode");
    for (const [mode, label, icon] of [["cards", "Cards", "layout-grid"], ["list", "List", "list"], ["board", "Board", "columns-3"]] as const) {
      const control = iconButton(label, icon, () => { cancelReorder?.(); layout = mode; shownLane = undefined; changeView(); });
      control.dataset.mode = mode; control.title = mode === "board" ? "Board: every window as a column" : label; modes.append(control);
    }
    header.append(title, summary, modes, recents, closeButton); drawer.append(header);
  }
  /** The window strip sits directly above the session bar and selects which window that bar shows. */
  function buildTabs(drawer: HTMLElement) {
    const strip = document.createElement("div"); strip.className = "sessionOverviewWindows";
    const tabs = document.createElement("div"); tabs.className = "sessionOverviewTabs"; tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", "Windows");
    const choose = (next: SessionLaneId) => chooseWindow(next);
    const moveWindow = (id: SessionLaneId, target: SessionLaneId) => {
      windowOrderAnnouncement = `${laneLabel(id)} moved to position ${laneOrder().indexOf(target) + 1} of ${laneOrder().length}`;
      if (!actions.reorderWindows(id, target)) windowOrderAnnouncement = "";
    };
    const tabReorder = attachWindowTabReorder(tabs, { writable: () => snapshot.writable, move: moveWindow });
    for (const id of laneOrder()) {
      const tab = button(laneLabel(id), () => choose(id)); tab.dataset.lane = id; tab.setAttribute("role", "tab");
      const label = document.createElement("span"); label.className = "sessionOverviewTabLabel"; label.textContent = laneLabel(id);
      const count = document.createElement("span"); count.className = "sessionOverviewTabCount"; count.setAttribute("aria-hidden", "true"); tab.replaceChildren(sessionLaneIcon(laneDefinition(id)), label, count);
      tab.title = `${laneLabel(id)} — drag to reorder (touch: hold first); Ctrl+Shift+Left/Right to move; double-click to edit`;
      tab.setAttribute("aria-keyshortcuts", "Control+Shift+ArrowLeft Control+Shift+ArrowRight");
      const edit = (event: Event) => {
        if (!snapshot.writable) return;
        event.preventDefault();
        // Still long-press edits; a hold followed by movement belongs to the drag.
        if (event.type === "contextmenu" && tabReorder.isDragging()) return;
        tabReorder.cancel(); actions.renameLane(id);
      };
      tab.addEventListener("dblclick", edit); tab.addEventListener("contextmenu", edit);
      tabs.append(tab);
    }
    tabs.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const ids = laneOrder();
      if (event.ctrlKey && event.shiftKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
        event.preventDefault();
        const id = (event.target as HTMLElement).closest<HTMLElement>('[role="tab"]')?.dataset.lane;
        const target = id && ids[ids.indexOf(id) + (event.key === "ArrowRight" ? 1 : -1)];
        if (snapshot.writable && id && target) moveWindow(id, target);
        return;
      }
      const focused = (event.target as HTMLElement).closest<HTMLElement>('[role="tab"]')?.dataset.lane;
      const index = ids.indexOf(focused || lane);
      const next = event.key === "Home" ? 0 : event.key === "End" ? ids.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + ids.length) % ids.length;
      event.preventDefault(); choose(ids[next]);
    });
    // With more windows than fit in the strip, this lists them all, so any window is one choice away without scrolling the strip.
    const all = iconButton("All windows", "chevrons-up-down", () => {
      const counts = new Map<SessionLaneId, number>(); for (const entry of snapshot.entries) counts.set(entry.lane, (counts.get(entry.lane) || 0) + 1);
      openWindowPicker({ anchor: all, label: "Go to window", selected: lane, toggle: true, onPick: choose,
        choices: snapshot.laneDefinitions.map(value => ({ id: value.id, name: value.name, icon: laneIcon(value), count: counts.get(value.id) })) });
    });
    all.className = "sessionOverviewAllWindows"; all.setAttribute("aria-haspopup", "listbox"); all.hidden = true;
    const create = iconButton("New window", "plus", actions.createLane); create.className = "sessionOverviewNewWindow"; create.dataset.createLane = "true";
    const line = document.createElement("div"); line.className = "sessionOverviewNotice"; line.setAttribute("role", "status"); line.hidden = true;
    const announcement = document.createElement("span"); announcement.className = "sessionWindowOrderAnnouncement"; announcement.setAttribute("role", "status"); announcement.setAttribute("aria-live", "polite");
    strip.append(tabs, all, create, announcement); drawer.append(strip, line);
    // Populate after mounting so assistive technology observes a live-region update.
    queueMicrotask(() => {
      if (!announcement.isConnected) return;
      announcement.textContent = windowOrderAnnouncement;
      windowOrderAnnouncement = "";
    });
    return tabReorder.dispose;
  }
  function buildControls(drawer: HTMLElement) {
    const controls = document.createElement("div"); controls.className = "sessionLaneDrawerControls";
    const input = document.createElement("input"); input.type = "search"; input.placeholder = "Search this window"; input.setAttribute("aria-label", input.placeholder); input.value = search;
    input.addEventListener("input", () => { cancelReorder?.(); search = input.value; changeView(); });
    const read = button("Show read", () => { cancelReorder?.(); showRead = !showRead; changeView(); }); read.dataset.showRead = "true";
    const buckets = document.createElement("details"); buckets.className = "sessionOverviewBuckets";
    const toggle = document.createElement("summary"); toggle.textContent = "Buckets"; toggle.setAttribute("aria-label", "Filter sessions by bucket"); toggle.setAttribute("role", "button"); toggle.setAttribute("aria-expanded", "false"); buckets.addEventListener("toggle", () => toggle.setAttribute("aria-expanded", String(buckets.open)));
    const filters = document.createElement("div"); filters.className = "sessionLaneDrawerBucketFilters"; filters.setAttribute("role", "group"); filters.setAttribute("aria-label", "Filter sessions by bucket");
    filters.append(button("All buckets", () => { cancelReorder?.(); bucket = undefined; changeView(); }));
    for (const color of snapshot.buckets) { const control = button(`Show ${color.label} bucket`, () => { cancelReorder?.(); bucket = bucket === color.id ? undefined : color.id; changeView(); }); control.className = `marker-${color.id}`; control.dataset.bucket = color.id; filters.append(control); }
    buckets.append(toggle, filters);
    const size = document.createElement("label"); size.className = "sessionOverviewSize";
    const sizeLabel = document.createElement("span"); sizeLabel.textContent = "Preview size";
    const slider = document.createElement("input"); slider.type = "range"; slider.min = "0"; slider.max = String(overviewCardSizes.length - 1); slider.step = "1"; slider.value = String(cardSize); slider.setAttribute("aria-label", "Preview size");
    slider.addEventListener("input", () => { cancelReorder?.(); cardSize = Number(slider.value); changeView(); });
    size.append(sizeLabel, slider);
    const options = button("Options", () => {
      optionsOpen = !optionsOpen;
      options.setAttribute("aria-expanded", String(optionsOpen));
      drawer.classList.toggle("options-open", optionsOpen);
    });
    options.className = "sessionOverviewOptionsToggle";
    options.title = "Options";
    setIcon(options, "settings");
    options.setAttribute("aria-expanded", String(optionsOpen));
    options.setAttribute("aria-controls", "sessionOverviewDisplayOptions");
    drawer.classList.toggle("options-open", optionsOpen);
    const secondary = document.createElement("div"); secondary.className = "sessionOverviewDisplayOptions"; secondary.id = "sessionOverviewDisplayOptions";
    secondary.append(read, buckets, size);
    controls.append(input, options, secondary); drawer.append(controls);
  }
  function buildLaneSection(id: SessionLaneId, drawer: HTMLElement, backdrop: HTMLElement, container: HTMLElement) {
    const section = document.createElement("section"); section.className = `sessionLaneDrawerSection lane-${id}`; section.dataset.lane = id;
    const head = document.createElement("div"); head.className = "sessionLaneDrawerHead";
    const heading = button(laneLabel(id), () => { lane = id; actions.switchLane(id); changeView(); }); heading.className = "sessionLaneDrawerHeading"; heading.prepend(sessionLaneIcon(laneDefinition(id)));
    const count = document.createElement("span"); count.className = "sessionLaneDrawerCount"; heading.append(count); head.append(heading);
    // Every window is edited and deleted the same way; none is built in.
    const edit = iconButton(`Edit window: ${laneLabel(id)}`, "pencil", () => actions.renameLane(id));
    const remove = iconButton(`Delete window: ${laneLabel(id)}`, "trash-2", () => actions.deleteLane(id)); remove.dataset.deleteLane = "true";
    for (const action of [edit, remove]) { action.className = "sessionLaneDrawerHeadAction"; action.dataset.laneAction = "true"; head.append(action); }
    section.append(head);
    for (const entry of snapshot.entries.filter(value => value.lane === id)) {
      const card = document.createElement("div"); card.className = "sessionLaneDrawerCard"; card.dataset.sessionId = entry.sessionId; card.dataset.lane = id;
      const open = button("", () => { const item = snapshot.items.find(value => value.id === entry.sessionId); select(() => actions.openSession(entry.sessionId, item?.cwd || entry.cwd)); }); open.className = "sessionLaneDrawerItem";
      const copy = document.createElement("span"); copy.className = "sessionLaneDrawerItemCopy";
      for (const name of ["Title", "FirstMessage", "Note", "Meta", "Status"]) { const element = document.createElement("span"); element.className = `sessionLaneDrawerItem${name}`; if (name === "Status") element.className = "sessionLaneDrawerStatus"; copy.append(element); }
      const preview = document.createElement("span"); preview.className = "sessionLaneDrawerPreview"; preview.setAttribute("aria-hidden", "true");
      open.append(copy, preview); card.append(open);
      const dragHandle = button("Drag to reorder or move between lanes", () => undefined); dragHandle.className = "sessionLaneDragHandle"; dragHandle.textContent = "⠿"; card.append(dragHandle);
      attachReorder(card, dragHandle, entry, drawer, backdrop, container);
      notes.attach(card);
      actions.attachInspector(card, entry.sessionId);
      const more = button("Session actions", () => actions.inspect(more, entry.sessionId)); more.className = "sessionLaneDrawerActions"; more.textContent = "⋯"; card.append(more); section.append(card);
    }
    const empty = document.createElement("p"); empty.className = "sessionLaneDrawerEmpty"; section.append(empty); return section;
  }
  function patch(next?: OverviewSnapshot) {
    if (!root?.isConnected) return;
    snapshot = next ?? actions.snapshot();
    lane = snapshot.focusedLane;
    if (snapshot.writable && !snapshot.laneDefinitions.some(value => value.id === lane)) lane = firstLane();
    if (structure !== structureKey(snapshot)) { cancelReorder?.(); rebuild(false); return; }
    if (root.querySelector(".reorder-pressed,.dragging")) { if (!snapshot.writable) cancelReorder?.(); else return; }
    const drawer = root.querySelector<HTMLElement>(".sessionLaneDrawer")!;
    renderControls(drawer);
    reconcileBuckets(drawer);
    const itemsById = new Map(snapshot.items.map(item => [item.id, item]));
    for (const card of drawer.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")) renderCard(card, itemsById.get(card.dataset.sessionId!));
    renderSections(drawer);
    notes.sync();
    if (restoringScroll !== undefined && snapshot.layoutReady && body) {
      body.scrollTop = restoringScroll.top;
      if (restoringScroll.revealReturn) {
        const target = body.querySelector<HTMLElement>(".return-target");
        if (target && !target.hidden && !target.closest<HTMLElement>(".sessionLaneDrawerSection")?.hidden) {
          const bounds = body.getBoundingClientRect(), rect = target.getBoundingClientRect();
          if (rect.top < bounds.top) body.scrollTop += rect.top - bounds.top;
          else if (rect.bottom > bounds.bottom) body.scrollTop += Math.min(rect.top - bounds.top, rect.bottom - bounds.bottom);
        }
      }
      scrollTop = body.scrollTop;
      restoringScroll = undefined;
      save();
    }
    updateVisiblePreviews();
    if (shownLane !== lane) { shownLane = lane; save(); if (!rebuilding) revealFocused(); }
    if (!rebuilding) offerHint();
  }
  function renderControls(drawer: HTMLElement) {
    drawer.style.setProperty("--overview-card-width", `${overviewCardSizes[cardSize].width}px`);
    const size = drawer.querySelector<HTMLElement>(".sessionOverviewSize")!; size.hidden = layout !== "cards";
    size.querySelector("input")!.setAttribute("aria-valuetext", overviewCardSizes[cardSize].label);
    // A board lays every window out as a column of list rows, so it shares the list presentation.
    const board = layout === "board", presentation = board ? "list" : layout;
    for (const element of [drawer, root!]) { element.dataset.layout = presentation; element.dataset.board = String(board); }
    drawer.dataset.singleLane = String(!board);
    // The field names its reach: one window in Cards and List, every window on a board.
    const searchField = drawer.querySelector<HTMLInputElement>('.sessionLaneDrawerControls input[type="search"]')!;
    searchField.placeholder = board ? "Search all windows" : "Search this window"; searchField.setAttribute("aria-label", searchField.placeholder);
    // A board is for arranging every session, so it never hides the read ones.
    drawer.querySelector<HTMLElement>("[data-show-read]")!.hidden = board;
    for (const create of drawer.querySelectorAll<HTMLButtonElement>("[data-create-lane]")) create.disabled = !snapshot.writable || laneOrder().length >= 32;
    // The last window cannot be deleted: the session bar always has a window to show.
    for (const action of drawer.querySelectorAll<HTMLButtonElement>("[data-lane-action]")) action.disabled = !snapshot.writable || action.dataset.deleteLane === "true" && laneOrder().length <= 1;
    for (const tab of drawer.querySelectorAll<HTMLButtonElement>("[role=tab]")) { const selected = tab.dataset.lane === lane; tab.setAttribute("aria-selected", String(selected)); tab.tabIndex = selected ? 0 : -1; }
    drawer.querySelector("[data-show-read]")?.setAttribute("aria-pressed", String(showRead));
    for (const mode of drawer.querySelectorAll<HTMLElement>("[data-mode]")) mode.setAttribute("aria-pressed", String(mode.dataset.mode === layout));
    for (const control of drawer.querySelectorAll<HTMLElement>("[data-bucket]")) control.setAttribute("aria-pressed", String(control.dataset.bucket === bucket));
  }
  function reconcileBuckets(drawer: HTMLElement) {
    // Reconcile bucket names/order without replacing modal/focus owners.
    const filters = drawer.querySelector<HTMLElement>(".sessionLaneDrawerBucketFilters")!;
    const focusedBucket = document.activeElement instanceof HTMLElement && filters.contains(document.activeElement) ? document.activeElement : undefined;
    const existing = new Map([...filters.querySelectorAll<HTMLButtonElement>("[data-bucket]")].map(node => [node.dataset.bucket, node]));
    snapshot.buckets.forEach((color, index) => {
      const control = existing.get(color.id) || button("", () => { cancelReorder?.(); bucket = bucket === color.id ? undefined : color.id; changeView(); });
      control.dataset.bucket = color.id; control.className = `marker-${color.id}`;
      control.textContent = `Show ${color.label} bucket`; control.setAttribute("aria-label", control.textContent);
      control.setAttribute("aria-pressed", String(bucket === color.id));
      if (filters.children[index + 1] !== control) filters.insertBefore(control, filters.children[index + 1] || null);
      existing.delete(color.id);
    });
    for (const obsolete of existing.values()) obsolete.remove();
    if (focusedBucket?.isConnected && document.activeElement === document.body) focusedBucket.focus({ preventScroll: true });
  }
  function renderCard(card: HTMLElement, item: OverviewItem | undefined) {
      if (!item) { card.hidden = true; return; }
      const isReturnTarget = item.id === snapshot.returnSessionId;
      const board = layout === "board";
      card.hidden = !matchesOverviewItem(item, { search, showRead: showRead || board, bucket, returnSessionId: snapshot.returnSessionId });
      card.classList.toggle("return-target", isReturnTarget);
      for (const name of [...card.classList]) if (name.startsWith("marker-")) card.classList.remove(name);
      card.classList.toggle("marked", Boolean(item.marker)); if (item.marker) card.classList.add(`marker-${item.marker}`);
      card.querySelector<HTMLElement>(".sessionLaneDrawerItemTitle")!.textContent = item.title;
      card.querySelector<HTMLElement>(".sessionLaneDrawerItemFirstMessage")!.textContent = item.firstMessage || "";
      card.querySelector<HTMLElement>(".sessionLaneDrawerItemNote")!.textContent = item.note || "";
      card.querySelector<HTMLElement>(".sessionLaneDrawerItemMeta")!.textContent = [item.age, snapshot.buckets.find(value => value.id === item.marker)?.label].filter(Boolean).join(" · ");
      const status = card.querySelector<HTMLElement>(".sessionLaneDrawerStatus")!; status.dataset.state = item.indicator.kind !== "none" ? item.indicator.kind : item.unread ? "unread" : "read"; status.textContent = item.indicator.kind === "running" ? "Running" : item.indicator.kind === "waiting" ? "Waiting" : item.unread ? "Unread" : "Read";
      const waiting = item.indicator.kind === "waiting" ? item.indicator.waiting : undefined; status.title = waiting ? `Waiting on ${waiting.count} spawned session${waiting.count === 1 ? "" : "s"}: ${waiting.names.join(", ")}` : ""; status.setAttribute("aria-label", status.title || status.textContent);
      const opener = card.querySelector<HTMLButtonElement>(".sessionLaneDrawerItem")!; opener.title = [item.title, isReturnTarget ? "The session you will return to" : "", item.marker ? `${snapshot.buckets.find(value => value.id === item.marker)?.label || item.marker} marker` : "", item.unread ? "Unread activity" : ""].filter(Boolean).join(" · ");
      // Running is drawn as an effect and the note icon is a pointer affordance, so both are also said in words here.
      const description = [isReturnTarget ? "The session you will return to" : "", item.indicator.kind === "running" ? "Running" : "", item.note ? `Note: ${item.note}` : ""].filter(Boolean).join(". ");
      if (description) opener.setAttribute("aria-description", description); else opener.removeAttribute("aria-description");
      notes.render(card, item.note);
      renderSessionActivity(card, item.indicator);
      const handle = card.querySelector<HTMLButtonElement>(".sessionLaneDragHandle")!;
      const reasons = [!snapshot.writable ? "Session preferences must be ready" : "", bucket ? "Show all buckets" : "", search.trim() ? "Clear search" : "", !showRead && !board ? "Enable Show read" : ""].filter(Boolean);
      handle.disabled = !snapshot.writable;
      handle.dataset.dragDisabled = String(reasons.length > 0);
      handle.title = reasons.length ? `${reasons.join("; ")} to drag; use arrow keys to reorder visible sessions when preferences are ready` : board ? "Drag or use arrow keys to reorder or move between windows" : "Drag to reorder or onto a window tab to move; arrow keys reorder";
      handle.setAttribute("aria-label", handle.title);
  }
  /** The "All windows" control shows only while the strip holds more tabs than fit. */
  function fitWindowStrip(drawer: HTMLElement) {
    const tabs = drawer.querySelector<HTMLElement>(".sessionOverviewTabs")!;
    drawer.querySelector<HTMLElement>(".sessionOverviewAllWindows")!.hidden = tabs.scrollWidth <= tabs.clientWidth;
  }
  function renderSections(drawer: HTMLElement) {
    let total = 0;
    const board = layout === "board";
    const totals = new Map<SessionLaneId, number>();
    for (const entry of snapshot.entries) totals.set(entry.lane, (totals.get(entry.lane) || 0) + 1);
    for (const tab of drawer.querySelectorAll<HTMLElement>("[role=tab][data-lane]")) tab.querySelector(".sessionOverviewTabCount")!.textContent = String(totals.get(tab.dataset.lane!) || "");
    drawer.querySelector<HTMLElement>(".sessionBoardAddWindow")!.hidden = !board;
    fitWindowStrip(drawer);
    for (const section of drawer.querySelectorAll<HTMLElement>(".sessionLaneDrawerSection")) {
      section.hidden = !board && section.dataset.lane !== lane;
      section.classList.toggle("focused", section.dataset.lane === lane);
      const count = [...section.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")].filter(card => !card.hidden).length;
      section.querySelector(".sessionLaneDrawerCount")!.textContent = String(count);
      const empty = section.querySelector<HTMLElement>(".sessionLaneDrawerEmpty")!; empty.hidden = count > 0; empty.textContent = search.trim() || bucket ? "No matching sessions" : showRead || board ? "No sessions" : "No unread or active sessions";
      if (!section.hidden) total += count;
    }
    const unit = document.createElement("span"); unit.className = "sessionLaneDrawerSummaryUnit"; unit.textContent = total === 1 ? " session" : " sessions";
    drawer.querySelector(".sessionLaneDrawerSummary")!.replaceChildren(String(total), unit);
  }
  function rebuild(restoring = false) {
    const previousScroll = restoringScroll?.top ?? body?.scrollTop ?? scrollTop; const active = document.activeElement as HTMLElement | null;
    const previousLeft = body?.scrollLeft ?? 0;
    const previousTabs = root?.querySelector(".sessionOverviewTabs")?.scrollLeft ?? 0;
    const columnScroll = new Map([...body?.querySelectorAll<HTMLElement>(".sessionLaneDrawerSection") ?? []].map(section => [section.dataset.lane, section.scrollTop]));
    const focusedSearch = active?.matches('input[type="search"]') && root?.contains(active);
    const focusedLabel = active && root?.contains(active) ? active.getAttribute("aria-label") : null;
    const focusedTab = active?.getAttribute("role") === "tab" && root?.contains(active) ? active.dataset.lane : undefined;
    const focusedHandle = active?.matches(".sessionLaneDragHandle") && root?.contains(active) ? active.closest<HTMLElement>("[data-session-id]")?.dataset.sessionId : undefined;
    cleanup?.(); snapshot = actions.snapshot();
    lane = snapshot.focusedLane;
    if (snapshot.writable && !snapshot.laneDefinitions.some(value => value.id === lane)) lane = firstLane();
    structure = structureKey(snapshot);
    const backdrop = document.createElement("div"); backdrop.className = "sessionLaneDrawerBackdrop"; backdrop.dataset.layout = layout;
    const drawer = document.createElement("section"); drawer.className = "sessionLaneDrawer"; drawer.tabIndex = -1; drawer.setAttribute("role", "region"); drawer.setAttribute("aria-label", "Session overview");
    notes.mount(drawer, backdrop);
    // The window strip precedes the rows in the DOM, so it is reached first with Tab; CSS draws it at the bottom.
    buildHeader(drawer); const removeTabReorder = buildTabs(drawer); buildControls(drawer);
    const container = document.createElement("div"); container.className = "sessionLaneDrawerBody";
    for (const id of laneOrder()) container.append(buildLaneSection(id, drawer, backdrop, container));
    const addWindow = iconButton("Add a window to the board", "plus", actions.createLane); addWindow.className = "sessionBoardAddWindow"; addWindow.dataset.createLane = "true"; container.append(addWindow);
    drawer.append(container); backdrop.append(drawer); document.querySelector("main.app")!.append(backdrop); root = backdrop; body = container;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector(".sessionInspectorBackdrop,.sessionNoteEditorBackdrop")) return;
      if (event.key === "Escape" && notes.close()) { event.preventDefault(); return; }
      if (event.key === "Escape") { event.preventDefault(); const details = drawer.querySelector<HTMLDetailsElement>("details[open]"); if (details) { details.open = false; details.querySelector("summary")?.focus(); } else close(); return; }
    };
    const removeGesture = installOverviewGesture(drawer, close, "out");
    const removeSwipe = attachWindowSwipe(container, {
      // A board scrolls sideways natively, and a row being dragged owns the pointer.
      enabled: () => layout !== "board" && !backdrop.querySelector(".dragging,.reorder-pressed,.reorder-ready"),
      neighbour: step => { const ids = laneOrder(); return ids[ids.indexOf(lane) + step]; },
      preview: target => { for (const tab of drawer.querySelectorAll<HTMLElement>("[role=tab][data-lane]")) tab.classList.toggle("swipe-target", tab.dataset.lane === target); },
      choose: target => { hints.used("swipe"); chooseWindow(target, false); },
    });
    const onResize = () => fitWindowStrip(drawer);
    window.addEventListener("keydown", onKey); window.addEventListener("resize", onResize);
    backdrop.addEventListener("pointerdown", () => { terminalDrag = undefined; }, true);
    backdrop.addEventListener("click", event => {
      if (terminalDrag?.surface === backdrop && isTerminalOverviewDragClick(event, terminalDrag.pointerId)) {
        terminalDrag = undefined; event.preventDefault(); event.stopImmediatePropagation(); return;
      }
      if (event.target === backdrop) close();
    }, true);
    const ownsBody = () => root === backdrop && body === container && container.isConnected;
    const onScroll = () => { if (!ownsBody() || restoringScroll !== undefined) return; scrollTop = container.scrollTop; scheduleScrollSave(); updateVisiblePreviews(); };
    const cancelScrollRestore = () => { restoringScroll = undefined; };
    const onScrollKey = (event: KeyboardEvent) => { if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) cancelScrollRestore(); };
    container.addEventListener("keydown", onScrollKey);
    container.addEventListener("pointerdown", cancelScrollRestore, { passive: true });
    container.addEventListener("wheel", cancelScrollRestore, { passive: true });
    container.addEventListener("touchstart", cancelScrollRestore, { passive: true });
    container.addEventListener("scroll", onScroll, { passive: true });
    const onPageHide = () => { if (!ownsBody()) return; scrollTop = container.scrollTop; save(); };
    window.addEventListener("pagehide", onPageHide);
    observer = new IntersectionObserver(() => {
      if (ownsBody()) updateVisiblePreviews();
    }, { root: container });
    for (const card of container.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")) observer.observe(card);
    cleanup = () => {
      removeTabReorder(); removeGesture(); removeSwipe(); closeWindowPicker(); window.removeEventListener("resize", onResize);
      observer?.disconnect(); observer = undefined;
      if (saveTimer !== undefined) clearTimeout(saveTimer);
      saveTimer = undefined;
      cancelReorder?.(); cancelReorder = undefined; terminalDrag = undefined;
      container.removeEventListener("scroll", onScroll);
      container.removeEventListener("keydown", onScrollKey);
      container.removeEventListener("pointerdown", cancelScrollRestore);
      container.removeEventListener("wheel", cancelScrollRestore);
      container.removeEventListener("touchstart", cancelScrollRestore);
      window.removeEventListener("keydown", onKey); window.removeEventListener("pagehide", onPageHide); backdrop.remove();
    };
    const hadPendingPosition = restoringScroll !== undefined;
    const laneChanged = shownLane !== lane;
    rebuilding = true; try { patch(snapshot); } finally { rebuilding = false; }
    if (!hadPendingPosition || restoringScroll !== undefined) container.scrollTop = previousScroll;
    container.scrollLeft = previousLeft;
    for (const section of container.querySelectorAll<HTMLElement>(".sessionLaneDrawerSection")) section.scrollTop = columnScroll.get(section.dataset.lane) || 0;
    drawer.querySelector(".sessionOverviewTabs")!.scrollLeft = previousTabs;
    if (laneChanged) revealFocused();
    hints.mount(drawer.querySelector<HTMLElement>(".sessionOverviewNotice")!); offerHint();
    scrollTop = container.scrollTop; save(); backdrop.classList.add("open");
    if (focusedHandle) {
      const handle = drawer.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(focusedHandle)}"] .sessionLaneDragHandle`);
      handle?.focus({ preventScroll: true });
      // A row moved with the arrow keys can land in a column, or below a fold, that is off screen.
      if (layout === "board") handle?.closest<HTMLElement>(".sessionLaneDrawerCard")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    else if (focusedSearch) drawer.querySelector<HTMLInputElement>('input[type="search"]')?.focus({ preventScroll: true });
    else if (focusedTab) {
      const tab = [...drawer.querySelectorAll<HTMLElement>('[role="tab"]')].find(value => value.dataset.lane === focusedTab);
      tab?.focus({ preventScroll: true }); tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    else if (focusedLabel && drawer.querySelector(`[aria-label="${CSS.escape(focusedLabel)}"]`)) drawer.querySelector<HTMLElement>(`[aria-label="${CSS.escape(focusedLabel)}"]`)?.focus({ preventScroll: true });
    else if (!restoring && !document.querySelector(".sessionInspectorBackdrop,.sessionNoteEditorBackdrop")) drawer.focus({ preventScroll: true });
  }
  function open(restoring = false) {
    const fresh = !root;
    if (fresh) restoringScroll = { top: scrollTop, revealReturn: scrollTop === 0 && !saved && !savedKey };
    if (fresh && !restoring) returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    // Start the existing list job before measuring the first empty render.
    const metadata = fresh ? actions.loadMetadata() : undefined;
    rebuild(restoring);
    // Success and failure settle presentation only, never navigation/read intent.
    if (metadata) void metadata.then(() => patch(), () => patch());
  }
  function attachReorder(card: HTMLElement, dragHandle: HTMLButtonElement, entry: SessionLaneEntry, drawer: HTMLElement, backdrop: HTMLElement, container: HTMLElement) {
    const lane = entry.lane;
    dragHandle.addEventListener("keydown", event => {
      if (dragHandle.disabled || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault(); cancelReorder?.();
      if (layout === "board" && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        // Sideways is the neighbouring column: the session joins the end of that window.
        const ids = laneOrder(); const target = ids[ids.indexOf(lane) + (event.key === "ArrowRight" ? 1 : -1)];
        if (!target) return;
        const moved = { ...entry, lane: target, since: new Date().toISOString() };
        const rest = snapshot.entries.filter(value => value.sessionId !== entry.sessionId);
        actions.reorder(ids.flatMap(id => [...rest.filter(value => value.lane === id), ...(id === target ? [moved] : [])]), entry.sessionId);
        return;
      }
      const entries = snapshot.entries.filter(value => value.sessionId !== entry.sessionId);
      const visibleIds = new Set([...card.parentElement!.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")].filter(node => !node.hidden).map(node => node.dataset.sessionId));
      const same = snapshot.entries.filter(value => value.lane === lane && visibleIds.has(value.sessionId));
      const direction = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
      const index = same.findIndex(value => value.sessionId === entry.sessionId);
      const adjacent = same[index + direction];
      if (!adjacent) return;
      const insertion = entries.findIndex(value => value.sessionId === adjacent.sessionId) + (direction > 0 ? 1 : 0);
      entries.splice(insertion, 0, entry); actions.reorder(entries, entry.sessionId);
    });
        let dragPointer: number | undefined; let dragStartX = 0; let dragClientX = 0; let dragStartY = 0; let dragClientY = 0; let dragScrollTop = 0; let dragging = false; let originLane: SessionLaneId = lane;
        let dragRect: DOMRect | undefined; let destinationSlot: HTMLElement | undefined; let dragFrame: number | undefined;
        let holdTimer: ReturnType<typeof setTimeout> | undefined;
        let armed = false;
        dragHandle.addEventListener("touchmove", event => { if (armed && event.cancelable) event.preventDefault(); }, { passive: false });
        const reducedReorderMotion = prefersReducedReorderMotion();
        const clearDragFrame = () => { if (dragFrame !== undefined) cancelAnimationFrame(dragFrame); dragFrame = undefined; };
        const clearFloatingStyles = () => {
          Object.assign(card.style, { position: "", left: "", top: "", width: "", height: "", margin: "", transform: "" });
          for (const target of drawer.querySelectorAll(".drop-target")) target.classList.remove("drop-target");
          drawer.classList.remove("session-dragging");
        };
        const finishDrag = (event?: PointerEvent) => {
          if (dragPointer === undefined) return;
          if (!snapshot.writable || structure !== structureKey(actions.snapshot())) { cancelDrag(); return; }
          clearDragFrame();
          if (dragging && destinationSlot) {
            terminalDrag = { surface: backdrop, pointerId: dragPointer };
            const painted = card.getBoundingClientRect();
            destinationSlot.replaceWith(card); destinationSlot = undefined;
            clearFloatingStyles();
            if (!reducedReorderMotion) {
              const natural = card.getBoundingClientRect();
              card.style.transition = "none";
              card.style.transform = `translate(${painted.left - natural.left}px, ${painted.top - natural.top}px)`;
              requestAnimationFrame(() => { card.style.transition = ""; card.style.transform = ""; });
            }
            card.classList.remove("dragging"); card.classList.add("settling");
            window.setTimeout(() => card.classList.remove("settling"), reducedReorderMotion ? 0 : 180);
            const byId = new Map(snapshot.entries.map((item) => [item.sessionId, item]));
            const orderedIds = laneOrder().flatMap((laneId) =>
              Array.from(drawer.querySelectorAll<HTMLElement>(`.sessionLaneDrawerSection[data-lane="${laneId}"] .sessionLaneDrawerCard`)).map((node) => node.dataset.sessionId!).filter(Boolean));
            const nextLanes = orderedIds.map((id) => {
              const item = byId.get(id)!; const nextLane = drawer.querySelector<HTMLElement>(`.sessionLaneDrawerCard[data-session-id="${CSS.escape(id)}"]`)?.dataset.lane as SessionLaneId || item.lane;
              return { ...item, lane: nextLane, since: item.lane === nextLane ? item.since : new Date().toISOString() };
            });
            if (event?.pointerType === "touch") hints.used("drag");
            actions.reorder(nextLanes, entry.sessionId);
          }
          if (cancelReorder === cancelDrag) cancelReorder = undefined;
          card.classList.remove("reorder-pressed", "reorder-ready");
          dragPointer = undefined; dragging = false; dragRect = undefined;
          patch();
        };
        const paintDrag = () => {
          dragFrame = undefined;
          if (!dragging || !dragRect || !destinationSlot) return;
          const bodyRect = container.getBoundingClientRect();
          const board = layout === "board";
          const scrolledFrom = [container.scrollLeft, container.scrollTop];
          if (board) {
            // Deeper into the edge zone scrolls faster; near its start a column can still be picked calmly.
            const speed = (depth: number) => 4 + 10 * Math.min(1, Math.max(0, depth / 40));
            if (dragClientX < bodyRect.left + 40) container.scrollLeft -= speed(bodyRect.left + 40 - dragClientX);
            else if (dragClientX > bodyRect.right - 40) container.scrollLeft += speed(dragClientX - (bodyRect.right - 40));
          } else if (dragClientY < bodyRect.top + 48) container.scrollTop -= 18;
          else if (dragClientY > bodyRect.bottom - 48) container.scrollTop += 18;
          const tabs = [...drawer.querySelectorAll<HTMLElement>("[role=tab][data-lane]")];
          const tab = tabs.find(node => { const rect = node.getBoundingClientRect(); return dragClientX >= rect.left && dragClientX <= rect.right && dragClientY >= rect.top && dragClientY <= rect.bottom; });
          const sections = [...drawer.querySelectorAll<HTMLElement>(".sessionLaneDrawerSection")];
          // On a board the column under the pointer is the destination; elsewhere only a window tab is.
          const column = board && !tab ? sections.map(section => { const rect = section.getBoundingClientRect(); return { section, distance: dragClientX < rect.left ? rect.left - dragClientX : dragClientX > rect.right ? dragClientX - rect.right : 0 }; }).sort((a, b) => a.distance - b.distance)[0]?.section : undefined;
          const targetLane = tab?.dataset.lane || column?.dataset.lane || lane;
          const targetSection = sections.find(section => section.dataset.lane === targetLane)!;
          for (const node of tabs) node.classList.toggle("drop-target", node === tab);
          for (const section of sections) section.classList.toggle("drop-target", board && section === targetSection && targetLane !== originLane);
          if (column) {
            const rect = column.getBoundingClientRect(); const from = column.scrollTop;
            if (dragClientY < rect.top + 40) column.scrollTop -= 14;
            else if (dragClientY > rect.bottom - 40) column.scrollTop += 14;
            scrolledFrom.push(from - column.scrollTop);
          }
          // Holding still at an edge keeps scrolling, so a far window is reachable in one drag.
          if (scrolledFrom[0] !== container.scrollLeft || scrolledFrom[1] !== container.scrollTop || scrolledFrom[2]) dragFrame = requestAnimationFrame(paintDrag);
          const siblings = Array.from(targetSection.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")).filter(node => !node.hidden);
          const before = tab ? undefined : siblings.find(node => {
            const rect = node.getBoundingClientRect();
            return layout === "cards"
              ? dragClientY < rect.top || dragClientY <= rect.bottom && dragClientX < rect.left + rect.width / 2
              : dragClientY < rect.top + rect.height / 2;
          });
          if (destinationSlot.parentElement !== targetSection || destinationSlot.nextElementSibling !== (before || null)) {
            const cards = Array.from(drawer.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard"));
            animateReorderLayout(cards, () => targetSection.insertBefore(destinationSlot!, before || null), { exclude: card, reducedMotion: reducedReorderMotion });
          }
          card.dataset.lane = targetSection.dataset.lane as SessionLaneId;
          const scrollDelta = container.scrollTop - dragScrollTop;
          let translateY = dragClientY - dragStartY + scrollDelta;
          const scale = reducedReorderMotion || layout !== "cards" ? "" : " scale(1.015)";
          card.style.transform = `translate(${dragClientX - dragStartX}px, ${translateY}px)${scale}`;
          translateY += dragRect.top + dragClientY - dragStartY - card.getBoundingClientRect().top;
          card.style.transform = `translate(${dragClientX - dragStartX}px, ${translateY}px)${scale}`;
        };
        const moveDrag = (event: PointerEvent) => {
          if (dragPointer !== event.pointerId) return;
          dragClientY = event.clientY; dragClientX = event.clientX;
          if (!armed) { if (Math.hypot(dragClientY - dragStartY, dragClientX - dragStartX) >= 8) cancelDrag(); return; }
          if (!dragging && Math.hypot(dragClientY - dragStartY, dragClientX - dragStartX) < 8) return;
          if (!dragging) {
            dragRect = card.getBoundingClientRect(); dragScrollTop = container.scrollTop; originLane = card.dataset.lane as SessionLaneId || lane;
            destinationSlot = document.createElement("div"); destinationSlot.className = "sessionLaneDrawerDropSlot"; destinationSlot.style.height = `${dragRect.height}px`;
            dragging = true; card.after(destinationSlot); backdrop.append(card);
            if (event.isTrusted) backdrop.setPointerCapture(event.pointerId);
            Object.assign(card.style, { position: "fixed", left: `${dragRect.left}px`, top: `${dragRect.top}px`, width: `${dragRect.width}px`, height: `${dragRect.height}px`, margin: "0" });
            const fixedRect = card.getBoundingClientRect();
            card.style.left = `${dragRect.left + dragRect.left - fixedRect.left}px`; card.style.top = `${dragRect.top + dragRect.top - fixedRect.top}px`;
            card.classList.add("dragging"); card.classList.remove("reorder-pressed");
            // Scroll snapping would pull every edge-scroll step back to the column it started from.
            drawer.classList.add("session-dragging");
          }
          event.preventDefault();
          if (dragFrame === undefined) dragFrame = requestAnimationFrame(paintDrag);
        };
        const onBlur = () => { cancelDrag(); patch(); };
        const removeDragListeners = () => { if (holdTimer !== undefined) clearTimeout(holdTimer); holdTimer = undefined; armed = false; window.removeEventListener("pointermove", moveDrag); window.removeEventListener("pointerup", endDrag); window.removeEventListener("pointercancel", cancelDrag); window.removeEventListener("blur", onBlur); };
        const endDrag = (event: PointerEvent) => { if (dragPointer !== event.pointerId) return; removeDragListeners(); paintDrag(); finishDrag(event); };
        const cancelDrag = (event?: PointerEvent) => {
          if (dragPointer === undefined || event && dragPointer !== event.pointerId) return;
          terminalDrag = undefined;
          removeDragListeners(); clearDragFrame(); destinationSlot?.remove(); destinationSlot = undefined;
          const originSection = drawer.querySelector<HTMLElement>(`.sessionLaneDrawerSection[data-lane="${originLane}"]`);
          if (originSection) {
            const originIds = snapshot.entries.filter((item) => item.lane === originLane).map((item) => item.sessionId);
            const originIndex = originIds.indexOf(entry.sessionId);
            const nextCard = originIds.slice(originIndex + 1).map((id) => originSection.querySelector<HTMLElement>(`.sessionLaneDrawerCard[data-session-id="${CSS.escape(id)}"]`)).find(Boolean) || null;
            originSection.insertBefore(card, nextCard);
          }
          card.dataset.lane = originLane; clearFloatingStyles(); card.classList.remove("dragging", "settling", "reorder-pressed", "reorder-ready");
          dragPointer = undefined; dragging = false; dragRect = undefined;
          if (cancelReorder === cancelDrag) cancelReorder = undefined;
          queueMicrotask(() => { if (root?.isConnected) patch(); });
        };
        card.addEventListener("session-inspector-open", () => cancelDrag());
        // Reparenting releases touch's implicit handle capture; the lifted
        // gesture deliberately transfers capture to the stable backdrop.
        dragHandle.addEventListener("lostpointercapture", () => { if (!dragging) cancelDrag(); });
        backdrop.addEventListener("lostpointercapture", event => { if (event.target === backdrop) cancelDrag(event); });
        dragHandle.addEventListener("pointerdown", (event) => {
          if (!snapshot.writable || dragPointer !== undefined || (event.pointerType === "mouse" && event.button !== 0)) return;
          if (dragHandle.disabled || dragHandle.dataset.dragDisabled === "true") return;
          cancelReorder?.(); cancelReorder = cancelDrag; notes.close();
          armed = event.pointerType === "mouse";
          if (!armed) holdTimer = setTimeout(() => { armed = true; card.classList.add("reorder-ready"); }, 280);
          dragPointer = event.pointerId; dragStartX = dragClientX = event.clientX; dragStartY = dragClientY = event.clientY; originLane = card.dataset.lane as SessionLaneId || lane; card.classList.add("reorder-pressed");
          window.addEventListener("pointermove", moveDrag, { passive: false }); window.addEventListener("pointerup", endDrag); window.addEventListener("pointercancel", cancelDrag); window.addEventListener("blur", onBlur);
        });
  }
  return {
    open, hide, patch,
    previewConnection: () => previews.connection(),
    previewReady: (seq: number) => previews.hello(seq),
    previewWire: (wire: Parameters<ResponsePreviews["wire"]>[0], frame?: string) => previews.wire(wire, frame),
    showError(message: string) {
      const drawer = root?.querySelector(".sessionLaneDrawer");
      if (!drawer) return;
      let alert = drawer.querySelector<HTMLElement>(".overviewNavigationError");
      if (!alert) { alert = document.createElement("p"); alert.className = "overviewNavigationError"; alert.setAttribute("role", "alert"); drawer.prepend(alert); }
      alert.textContent = message;
    },
  };
}
