import type { SessionLaneDefinition, SessionLaneEntry, SessionLaneId, SessionMarkerColorId } from "../app/types.js";
import { sessionLaneIcon } from "./lanes.js";
import { iconElement, setIcon, type IconName } from "../app/icons.js";
import { renderSessionActivity, type SessionActivityIndicator } from "./sessionActivity.js";
import { markOverviewHintSeen, overviewCardSizes, overviewHintSeen, readOverviewPreferences, writeOverviewPreferences, type OverviewHint, type OverviewLayout } from "./overviewPreferences.js";
import { animateReorderLayout, prefersReducedReorderMotion } from "../components/reorderMotion.js";

import { installOverviewGesture } from "./overviewGesture.js";
import { ResponsePreviews } from "./responsePreviews.js";
import { renderTranscriptPreview } from "./transcriptPreview.js";

import { isBuiltinLane } from "../../server/shared/sessionLanes.js";
export interface OverviewItem {
  id: string; title: string; firstMessage?: string; note?: string; cwd?: string; age?: string; stale: boolean;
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
  const laneLabel = (id: SessionLaneId) => snapshot.laneDefinitions.find(value => value.id === id)?.name || "Window";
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
  // One quiet line above the window strip: the first-use cue for a touch gesture.
  type Notice = { text: string; hint: OverviewHint };
  let notice: Notice | undefined;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  function showNotice(next: Notice | undefined, ms = 0) {
    if (noticeTimer !== undefined) clearTimeout(noticeTimer);
    noticeTimer = undefined; notice = next;
    if (next && ms) noticeTimer = setTimeout(() => { if (notice === next) showNotice(undefined); }, ms);
    renderNotice();
  }
  function renderNotice() {
    const line = root?.querySelector<HTMLElement>(".sessionOverviewNotice");
    if (!line) return;
    line.hidden = !notice; line.replaceChildren();
    if (!notice) return;
    const current = notice;
    const text = document.createElement("span"); text.className = "sessionOverviewNoticeText"; text.textContent = current.text; line.append(text);
    const dismiss = iconButton("Dismiss", "x", () => { markOverviewHintSeen(current.hint); if (notice === current) showNotice(undefined); });
    dismiss.className = "sessionOverviewNoticeDismiss"; line.append(dismiss);
  }
  // A row with a note carries a note icon beside its title. Resting a mouse on the icon shows the
  // note and leaving hides it; a click or a tap keeps it open until the next click or tap elsewhere.
  // The icon lives inside the row's open button, so it is matched by position, not by event target.
  let noteFor: { id: string; pinned: boolean; title: string } | undefined;
  let noteShowTimer: ReturnType<typeof setTimeout> | undefined;
  let noteHideTimer: ReturnType<typeof setTimeout> | undefined;
  let noteDismissedAt = 0;
  const noteCard = (id: string) => [...root?.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard") ?? []].find(card => card.dataset.sessionId === id);
  function overNoteIcon(card: HTMLElement | undefined, x: number, y: number, slop: number) {
    const icon = card?.querySelector<HTMLElement>(".sessionLaneDrawerNoteIcon");
    if (!icon?.firstChild) return false;
    const rect = icon.getBoundingClientRect();
    return rect.width > 0 && x >= rect.left - slop && x <= rect.right + slop && y >= rect.top - slop && y <= rect.bottom + slop;
  }
  function clearNoteTimers() {
    if (noteShowTimer !== undefined) clearTimeout(noteShowTimer);
    if (noteHideTimer !== undefined) clearTimeout(noteHideTimer);
    noteShowTimer = noteHideTimer = undefined;
  }
  function closeNote() {
    clearNoteTimers();
    if (!noteFor) return;
    const card = noteCard(noteFor.id);
    card?.querySelector(".sessionLaneDrawerNoteIcon")?.classList.remove("open");
    // The row's own tooltip was set aside so that it could not cover the note.
    const opener = card?.querySelector<HTMLElement>(".sessionLaneDrawerItem"); if (opener && !opener.title) opener.title = noteFor.title;
    noteFor = undefined;
    const popover = root?.querySelector<HTMLElement>(".sessionOverviewNote"); if (popover) popover.hidden = true;
  }
  function openNote(card: HTMLElement, pinned: boolean) {
    const id = card.dataset.sessionId!; const note = snapshot.items.find(value => value.id === id)?.note;
    const icon = card.querySelector<HTMLElement>(".sessionLaneDrawerNoteIcon"); const drawer = root?.querySelector<HTMLElement>(".sessionLaneDrawer");
    const popover = drawer?.querySelector<HTMLElement>(".sessionOverviewNote"); const opener = card.querySelector<HTMLElement>(".sessionLaneDrawerItem");
    if (!note || !icon || !drawer || !popover || !opener) return;
    closeNote();
    noteFor = { id, pinned, title: opener.title }; opener.title = ""; icon.classList.add("open");
    const label = document.createElement("small"); label.textContent = "Note";
    popover.replaceChildren(label, note); popover.hidden = false; popover.style.left = popover.style.top = "0px";
    const bounds = drawer.getBoundingClientRect(), anchor = icon.getBoundingClientRect(), width = popover.offsetWidth, height = popover.offsetHeight;
    const below = anchor.bottom - bounds.top + 5;
    popover.style.left = `${Math.max(8, Math.min(bounds.width - width - 8, anchor.left - bounds.left + anchor.width / 2 - width / 2))}px`;
    // Below the icon, or above it when the window strip would be covered.
    popover.style.top = `${below + height > bounds.height - 34 ? Math.max(8, anchor.top - bounds.top - height - 5) : below}px`;
  }
  function hideNoteSoon() { if (noteFor && !noteFor.pinned && noteHideTimer === undefined) noteHideTimer = setTimeout(closeNote, 160); }
  function attachNote(card: HTMLElement) {
    const id = card.dataset.sessionId!;
    card.addEventListener("click", event => {
      // A keyboard activation has no position, so it always opens the session.
      if (!overNoteIcon(card, event.clientX, event.clientY, 6)) return;
      event.preventDefault(); event.stopPropagation();
      if (noteFor?.id === id && noteFor.pinned) closeNote(); else openNote(card, true);
    }, true);
    card.addEventListener("pointermove", event => {
      if (event.pointerType !== "mouse" || noteFor?.pinned) return;
      if (overNoteIcon(card, event.clientX, event.clientY, 2)) {
        if (noteHideTimer !== undefined) { clearTimeout(noteHideTimer); noteHideTimer = undefined; }
        if (noteFor?.id !== id && noteShowTimer === undefined) noteShowTimer = setTimeout(() => { noteShowTimer = undefined; if (card.isConnected && !card.hidden) openNote(card, false); }, 120);
      } else {
        if (noteShowTimer !== undefined) { clearTimeout(noteShowTimer); noteShowTimer = undefined; }
        if (noteFor?.id === id) hideNoteSoon();
      }
    });
    card.addEventListener("pointerleave", event => {
      if (event.pointerType !== "mouse") return;
      if (noteShowTimer !== undefined) { clearTimeout(noteShowTimer); noteShowTimer = undefined; }
      if (noteFor?.id === id) hideNoteSoon();
    });
  }
  /** Touch gestures have no hover hint, so each is named once, until it is used or dismissed. */
  function offerHint() {
    if (!(navigator.maxTouchPoints > 0)) return;
    const hint: OverviewHint = layout === "board" ? "drag" : "swipe";
    if (notice?.hint === hint) return;
    if (overviewHintSeen(hint) || hint === "swipe" && laneOrder().length < 2) { if (notice?.hint) showNotice(undefined); return; }
    showNotice({ hint, text: hint === "drag" ? "Hold a grip, then drag to a column or a window tab" : "Swipe sideways to change window" }, 12_000);
  }
  function usedGesture(hint: OverviewHint) { markOverviewHintSeen(hint); if (notice?.hint === hint) showNotice(undefined); }
  /**
   * Cards and List show one window, so a sideways swipe on the content turns to the
   * neighbouring window. The content follows the finger and the destination tab lights
   * up before release. A board scrolls sideways natively and is left alone.
   */
  function attachWindowSwipe(container: HTMLElement) {
    let swipe: { id: number; x: number; y: number; dx: number; section?: HTMLElement } | undefined;
    let suppressClickUntil = 0;
    const reduced = prefersReducedReorderMotion();
    const neighbour = (dx: number) => { const ids = laneOrder(); return ids[ids.indexOf(lane) + (dx < 0 ? 1 : -1)]; };
    const preview = (target?: SessionLaneId) => { for (const tab of root?.querySelectorAll<HTMLElement>("[role=tab][data-lane]") ?? []) tab.classList.toggle("swipe-target", tab.dataset.lane === target); };
    const settle = (animate: boolean) => {
      const section = swipe?.section; swipe = undefined; preview();
      if (!section) return;
      section.style.transition = animate && !reduced ? "transform .16s ease,opacity .16s ease" : "";
      section.style.transform = ""; section.style.opacity = "";
      if (animate) setTimeout(() => { section.style.transition = ""; }, 180);
    };
    const down = (event: PointerEvent) => {
      if (!event.isPrimary) { settle(true); return; }
      if (layout === "board" || event.pointerType !== "touch" || swipe) return;
      if (event.target instanceof Element && event.target.closest(".sessionLaneDragHandle,.sessionLaneDrawerActions,.sessionLaneDrawerHeadAction")) return;
      // The outer edges belong to the system's back gesture.
      if (event.clientX < 24 || event.clientX > window.innerWidth - 24) return;
      swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0 };
    };
    const move = (event: PointerEvent) => {
      if (swipe?.id !== event.pointerId) return;
      const dx = event.clientX - swipe.x, dy = event.clientY - swipe.y;
      if (!swipe.section) {
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { swipe = undefined; return; }
        if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        const section = [...container.querySelectorAll<HTMLElement>(".sessionLaneDrawerSection")].find(node => !node.hidden);
        if (!section || root?.querySelector(".dragging,.reorder-pressed,.reorder-ready")) { swipe = undefined; return; }
        swipe.section = section;
      }
      swipe.dx = dx;
      const target = neighbour(dx);
      // With no window on that side the content resists instead of following.
      const offset = target ? dx : dx * .2;
      if (!reduced) { swipe.section.style.transform = `translateX(${offset}px)`; swipe.section.style.opacity = String(Math.max(.4, 1 - Math.abs(offset) / container.clientWidth)); }
      preview(Math.abs(dx) > threshold() ? target : undefined);
    };
    const threshold = () => Math.min(96, container.clientWidth * .22);
    const up = (event: PointerEvent) => {
      if (swipe?.id !== event.pointerId) return;
      if (!swipe.section) { swipe = undefined; return; }
      // Use the last move: a touch release can report a stale position.
      const dx = swipe.dx; const target = Math.abs(dx) > threshold() ? neighbour(dx) : undefined;
      suppressClickUntil = performance.now() + 400;
      if (!target) { settle(true); return; }
      settle(false); usedGesture("swipe"); chooseWindow(target, false);
      const entering = [...container.querySelectorAll<HTMLElement>(".sessionLaneDrawerSection")].find(node => !node.hidden);
      if (!reduced) entering?.animate([{ transform: `translateX(${dx < 0 ? 48 : -48}px)`, opacity: .4 }, { transform: "none", opacity: 1 }], { duration: 170, easing: "cubic-bezier(.2,.8,.2,1)" });
    };
    const cancel = (event: PointerEvent) => { if (swipe?.id === event.pointerId) settle(true); };
    const click = (event: MouseEvent) => { if (performance.now() < suppressClickUntil) { event.preventDefault(); event.stopPropagation(); } };
    container.addEventListener("pointerdown", down);
    container.addEventListener("click", click, true);
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", cancel);
    return () => { settle(false); window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", cancel); };
  }
  function hide() {
    if (!root) return;
    scrollTop = restoringScroll?.top ?? body?.scrollTop ?? 0;
    restoringScroll = undefined;
    cleanup?.(); cleanup = undefined; previews.close(); root = body = undefined;
    optionsOpen = false; shownLane = undefined; showNotice(undefined); closeNote();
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
    for (const id of laneOrder()) {
      const tab = button(laneLabel(id), () => choose(id)); tab.dataset.lane = id; tab.setAttribute("role", "tab");
      const label = document.createElement("span"); label.className = "sessionOverviewTabLabel"; label.textContent = laneLabel(id);
      const count = document.createElement("span"); count.className = "sessionOverviewTabCount"; count.setAttribute("aria-hidden", "true"); tab.replaceChildren(label, count);
      if (!isBuiltinLane(id)) {
        tab.title = `${laneLabel(id)} — double-click to rename`;
        const rename = (event: Event) => { if (!snapshot.writable) return; event.preventDefault(); actions.renameLane(id); };
        tab.addEventListener("dblclick", rename); tab.addEventListener("contextmenu", rename);
      }
      tabs.append(tab);
    }
    tabs.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const ids = laneOrder(); const index = ids.indexOf(lane);
      const next = event.key === "Home" ? 0 : event.key === "End" ? ids.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + ids.length) % ids.length;
      event.preventDefault(); choose(ids[next]);
    });
    const create = iconButton("New window", "plus", actions.createLane); create.className = "sessionOverviewNewWindow"; create.dataset.createLane = "true";
    const line = document.createElement("div"); line.className = "sessionOverviewNotice"; line.setAttribute("role", "status"); line.hidden = true;
    const note = document.createElement("div"); note.className = "sessionOverviewNote"; note.setAttribute("role", "tooltip"); note.hidden = true;
    note.addEventListener("pointerenter", () => { if (noteHideTimer !== undefined) { clearTimeout(noteHideTimer); noteHideTimer = undefined; } });
    note.addEventListener("pointerleave", hideNoteSoon);
    strip.append(tabs, create); drawer.append(line, note, strip);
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
    const heading = button(laneLabel(id), () => { lane = id; actions.switchLane(id); changeView(); }); heading.className = "sessionLaneDrawerHeading"; heading.prepend(sessionLaneIcon(id));
    const count = document.createElement("span"); count.className = "sessionLaneDrawerCount"; heading.append(count); head.append(heading);
    if (!isBuiltinLane(id)) {
      const rename = iconButton(`Rename window: ${laneLabel(id)}`, "pencil", () => actions.renameLane(id));
      const remove = iconButton(`Delete window: ${laneLabel(id)}`, "trash-2", () => actions.deleteLane(id));
      for (const action of [rename, remove]) { action.className = "sessionLaneDrawerHeadAction"; action.dataset.customLaneAction = "true"; head.append(action); }
    }
    section.append(head);
    for (const entry of snapshot.entries.filter(value => value.lane === id)) {
      const card = document.createElement("div"); card.className = "sessionLaneDrawerCard"; card.dataset.sessionId = entry.sessionId; card.dataset.lane = id;
      const open = button("", () => { const item = snapshot.items.find(value => value.id === entry.sessionId); select(() => actions.openSession(entry.sessionId, item?.cwd || entry.cwd)); }); open.className = "sessionLaneDrawerItem";
      const copy = document.createElement("span"); copy.className = "sessionLaneDrawerItemCopy";
      for (const name of ["Title", "NoteIcon", "FirstMessage", "Note", "Meta", "Status"]) { const element = document.createElement("span"); element.className = `sessionLaneDrawerItem${name}`; if (name === "Status") element.className = "sessionLaneDrawerStatus"; if (name === "NoteIcon") { element.className = "sessionLaneDrawerNoteIcon"; element.setAttribute("aria-hidden", "true"); } copy.append(element); }
      const preview = document.createElement("span"); preview.className = "sessionLaneDrawerPreview"; preview.setAttribute("aria-hidden", "true");
      open.append(copy, preview); card.append(open);
      const dragHandle = button("Drag to reorder or move between lanes", () => undefined); dragHandle.className = "sessionLaneDragHandle"; dragHandle.textContent = "⠿"; card.append(dragHandle);
      attachReorder(card, dragHandle, entry, drawer, backdrop, container);
      attachNote(card);
      actions.attachInspector(card, entry.sessionId);
      const more = button("Session actions", () => actions.inspect(more, entry.sessionId)); more.className = "sessionLaneDrawerActions"; more.textContent = "⋯"; card.append(more); section.append(card);
    }
    const empty = document.createElement("p"); empty.className = "sessionLaneDrawerEmpty"; section.append(empty); return section;
  }
  function patch(next?: OverviewSnapshot) {
    if (!root?.isConnected) return;
    snapshot = next ?? actions.snapshot();
    lane = snapshot.focusedLane;
    if (snapshot.writable && !snapshot.laneDefinitions.some(value => value.id === lane)) lane = "pinned";
    if (structure !== structureKey(snapshot)) { cancelReorder?.(); rebuild(false); return; }
    if (root.querySelector(".reorder-pressed,.dragging")) { if (!snapshot.writable) cancelReorder?.(); else return; }
    const drawer = root.querySelector<HTMLElement>(".sessionLaneDrawer")!;
    renderControls(drawer);
    reconcileBuckets(drawer);
    const itemsById = new Map(snapshot.items.map(item => [item.id, item]));
    for (const card of drawer.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")) renderCard(card, itemsById.get(card.dataset.sessionId!));
    renderSections(drawer);
    if (noteFor && noteCard(noteFor.id)?.closest<HTMLElement>(".sessionLaneDrawerSection")?.hidden !== false) closeNote();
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
    for (const action of drawer.querySelectorAll<HTMLButtonElement>("[data-custom-lane-action]")) action.disabled = !snapshot.writable;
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
      const noteIcon = card.querySelector<HTMLElement>(".sessionLaneDrawerNoteIcon")!;
      if (Boolean(item.note) !== Boolean(noteIcon.firstChild)) noteIcon.replaceChildren(...(item.note ? [iconElement("sticky-note")] : []));
      card.querySelector<HTMLElement>(".sessionLaneDrawerItemMeta")!.textContent = [item.age, item.stale ? "stale" : "", snapshot.buckets.find(value => value.id === item.marker)?.label].filter(Boolean).join(" · ");
      const status = card.querySelector<HTMLElement>(".sessionLaneDrawerStatus")!; status.dataset.state = item.indicator.kind !== "none" ? item.indicator.kind : item.unread ? "unread" : "read"; status.textContent = item.indicator.kind === "running" ? "Running" : item.indicator.kind === "waiting" ? "Waiting" : item.unread ? "Unread" : "Read";
      const waiting = item.indicator.kind === "waiting" ? item.indicator.waiting : undefined; status.title = waiting ? `Waiting on ${waiting.count} spawned session${waiting.count === 1 ? "" : "s"}: ${waiting.names.join(", ")}` : ""; status.setAttribute("aria-label", status.title || status.textContent);
      const opener = card.querySelector<HTMLButtonElement>(".sessionLaneDrawerItem")!; opener.title = [item.title, isReturnTarget ? "The session you will return to" : "", item.marker ? `${snapshot.buckets.find(value => value.id === item.marker)?.label || item.marker} marker` : "", item.unread ? "Unread activity" : ""].filter(Boolean).join(" · ");
      // The note icon is a pointer affordance; the same words reach assistive technology here.
      // Running is drawn as an effect, so it is also said in words here.
      const description = [isReturnTarget ? "The session you will return to" : "", item.indicator.kind === "running" ? "Running" : "", item.note ? `Note: ${item.note}` : ""].filter(Boolean).join(". ");
      if (description) opener.setAttribute("aria-description", description); else opener.removeAttribute("aria-description");
      if (noteFor?.id === item.id) { if (card.hidden || !item.note) closeNote(); else opener.title = ""; }
      renderSessionActivity(card, item.indicator);
      const handle = card.querySelector<HTMLButtonElement>(".sessionLaneDragHandle")!;
      const reasons = [!snapshot.writable ? "Session preferences must be ready" : "", bucket ? "Show all buckets" : "", search.trim() ? "Clear search" : "", !showRead && !board ? "Enable Show read" : ""].filter(Boolean);
      handle.disabled = !snapshot.writable;
      handle.dataset.dragDisabled = String(reasons.length > 0);
      handle.title = reasons.length ? `${reasons.join("; ")} to drag; use arrow keys to reorder visible sessions when preferences are ready` : board ? "Drag or use arrow keys to reorder or move between windows" : "Drag to reorder or onto a window tab to move; arrow keys reorder";
      handle.setAttribute("aria-label", handle.title);
  }
  function renderSections(drawer: HTMLElement) {
    let total = 0;
    const board = layout === "board";
    const totals = new Map<SessionLaneId, number>();
    for (const entry of snapshot.entries) totals.set(entry.lane, (totals.get(entry.lane) || 0) + 1);
    for (const tab of drawer.querySelectorAll<HTMLElement>("[role=tab][data-lane]")) tab.querySelector(".sessionOverviewTabCount")!.textContent = String(totals.get(tab.dataset.lane!) || "");
    drawer.querySelector<HTMLElement>(".sessionBoardAddWindow")!.hidden = !board;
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
    const focusedTab = active?.getAttribute("role") === "tab" && root?.contains(active);
    const focusedHandle = active?.matches(".sessionLaneDragHandle") && root?.contains(active) ? active.closest<HTMLElement>("[data-session-id]")?.dataset.sessionId : undefined;
    closeNote(); cleanup?.(); snapshot = actions.snapshot();
    lane = snapshot.focusedLane;
    if (snapshot.writable && !snapshot.laneDefinitions.some(value => value.id === lane)) lane = "pinned";
    structure = structureKey(snapshot);
    const backdrop = document.createElement("div"); backdrop.className = "sessionLaneDrawerBackdrop"; backdrop.dataset.layout = layout;
    const drawer = document.createElement("section"); drawer.className = "sessionLaneDrawer"; drawer.tabIndex = -1; drawer.setAttribute("role", "region"); drawer.setAttribute("aria-label", "Session overview");
    buildHeader(drawer); buildControls(drawer);
    const container = document.createElement("div"); container.className = "sessionLaneDrawerBody";
    for (const id of laneOrder()) container.append(buildLaneSection(id, drawer, backdrop, container));
    const addWindow = iconButton("Add a window to the board", "plus", actions.createLane); addWindow.className = "sessionBoardAddWindow"; addWindow.dataset.createLane = "true"; container.append(addWindow);
    drawer.append(container); buildTabs(drawer); backdrop.append(drawer); document.querySelector("main.app")!.append(backdrop); root = backdrop; body = container;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector(".sessionInspectorBackdrop,.sessionNoteEditorBackdrop")) return;
      if (event.key === "Escape" && noteFor) { event.preventDefault(); closeNote(); return; }
      if (event.key === "Escape") { event.preventDefault(); const details = drawer.querySelector<HTMLDetailsElement>("details[open]"); if (details) { details.open = false; details.querySelector("summary")?.focus(); } else close(); return; }
    };
    const removeGesture = installOverviewGesture(drawer, close, "out");
    const removeSwipe = attachWindowSwipe(container);
    window.addEventListener("keydown", onKey);
    backdrop.addEventListener("pointerdown", event => {
      terminalDrag = undefined;
      // A pinned note closes on the next press anywhere else, and that press does nothing more, so
      // dismissing a note cannot open a session by accident. A press on a note icon is left to its click.
      if (!noteFor?.pinned || event.target instanceof Element && event.target.closest(".sessionOverviewNote") || overNoteIcon(noteCard(noteFor.id), event.clientX, event.clientY, 6)) return;
      closeNote();
      const pressed = event.target instanceof Element ? event.target.closest<HTMLElement>(".sessionLaneDrawerCard") ?? undefined : undefined;
      if (!overNoteIcon(pressed, event.clientX, event.clientY, 6)) noteDismissedAt = performance.now();
    }, true);
    backdrop.addEventListener("keydown", () => { terminalDrag = undefined; }, true);
    backdrop.addEventListener("click", event => {
      if (noteDismissedAt && performance.now() - noteDismissedAt < 700) { noteDismissedAt = 0; event.preventDefault(); event.stopImmediatePropagation(); return; }
      noteDismissedAt = 0;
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
    // The note is anchored to a row, so it goes when the list or a board column scrolls under it.
    container.addEventListener("scroll", closeNote, { capture: true, passive: true });
    const onPageHide = () => { if (!ownsBody()) return; scrollTop = container.scrollTop; save(); };
    window.addEventListener("pagehide", onPageHide);
    observer = new IntersectionObserver(() => {
      if (ownsBody()) updateVisiblePreviews();
    }, { root: container });
    for (const card of container.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")) observer.observe(card);
    cleanup = () => {
      removeGesture(); removeSwipe();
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
    renderNotice(); offerHint();
    scrollTop = container.scrollTop; save(); backdrop.classList.add("open");
    if (focusedHandle) drawer.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(focusedHandle)}"] .sessionLaneDragHandle`)?.focus({ preventScroll: true });
    else if (focusedSearch) drawer.querySelector<HTMLInputElement>('input[type="search"]')?.focus({ preventScroll: true });
    else if (focusedTab) drawer.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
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
            if (event?.pointerType === "touch") usedGesture("drag");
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
          cancelReorder?.(); cancelReorder = cancelDrag; closeNote();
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
