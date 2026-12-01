import type { SessionLaneEntry, SessionLaneId, SessionMarkerColorId } from "../app/types.js";
import { sessionLaneIcon, sessionLaneMeta } from "./lanes.js";
import { renderSessionActivity, type SessionActivityIndicator } from "./sessionActivity.js";
import { readOverviewPreferences, writeOverviewPreferences } from "./overviewPreferences.js";
import { animateReorderLayout, prefersReducedReorderMotion } from "../components/reorderMotion.js";

import { ResponsePreviews } from "./responsePreviews.js";
import { renderTranscriptPreview } from "./transcriptPreview.js";
import type { ResponsePreview } from "../../server/shared/responsePreview.js";

const laneOrder: SessionLaneId[] = ["pinned", "parked", "bookmarks"];
export interface OverviewItem {
  id: string; title: string; firstMessage?: string; note?: string; cwd?: string; age?: string; stale: boolean;
  marker?: SessionMarkerColorId; unread: boolean;
  indicator: SessionActivityIndicator;
}
export interface OverviewSnapshot {
  entries: SessionLaneEntry[]; items: OverviewItem[]; returnSessionId: string; writable: boolean; layoutReady: boolean;
  buckets: { id: SessionMarkerColorId; label: string }[];
}
interface OverviewActions {
  snapshot(): OverviewSnapshot;
  loadMetadata(): Promise<void>;
  loadPreviews(ids: string[], signal: AbortSignal): Promise<Record<string, ResponsePreview>>;
  subscribePreviews(socketId: string, revision: number, ids: string[]): Promise<void>;
  close(): void;
  openSession(id: string, cwd?: string): void;
  openRecents(): void;
  switchLane(lane: SessionLaneId): void;
  attachInspector(element: HTMLElement, id: string): void;
  inspect(element: HTMLElement, id: string): void;
  reorder(entries: SessionLaneEntry[], movedId: string): void;
}
export function matchesOverviewItem(item: OverviewItem, filter: { search: string; showRead: boolean; bucket?: SessionMarkerColorId; returnSessionId?: string }) {
  return (!filter.bucket || item.marker === filter.bucket)
    && `${item.title} ${item.firstMessage || ""} ${item.note || ""}`.toLowerCase().includes(filter.search.trim().toLowerCase())
    && (filter.showRead || item.id === filter.returnSessionId || item.unread || item.indicator.kind !== "none");
}

/** Presentation lifetime only; navigation/history owns which main view is active. */
export function createSessionOverview(actions: OverviewActions) {
  const saved = readOverviewPreferences();
  let lane: SessionLaneId | "all" = saved?.lane || "all";
  let layout = saved?.layout || "cards";
  let search = saved?.search || "";
  let showRead = saved?.showRead || false;
  let bucket = saved?.bucket;
  let scrollTop = saved?.scrollTop || 0;
  let restoringScroll: { top: number; revealReturn: boolean } | undefined;
  let root: HTMLElement | undefined;
  let body: HTMLElement | undefined;
  let returnFocus: HTMLElement | undefined;
  let cleanup: (() => void) | undefined;
  let cancelReorder: (() => void) | undefined;
  let structure = "";
  let snapshot: OverviewSnapshot;
  let observer: IntersectionObserver | undefined;
  const previewCards = new Set<HTMLElement>();
  const previews = new ResponsePreviews(paintPreviews, actions.loadPreviews, actions.subscribePreviews);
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
    if (!root || !body) return;
    const viewport = body.getBoundingClientRect();
    const ids = [...previewCards].filter(card => {
      const rect = card.getBoundingClientRect();
      return layout === "cards" && !card.hidden && !card.closest<HTMLElement>(".sessionLaneDrawerSection")?.hidden && rect.bottom > viewport.top && rect.top < viewport.bottom;
    }).slice(0, 32).map(card => card.dataset.sessionId!);
    previews.visible(ids); paintPreviews();
  }
  const structureKey = (value: OverviewSnapshot) => value.entries.map(entry => `${entry.sessionId}:${entry.lane}`).join("|");
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let savedKey = "";
  function save() {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = undefined;
    const preferences = { lane, layout, search, showRead, bucket, scrollTop: restoringScroll?.top ?? scrollTop };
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
  function hide() {
    if (!root) return;
    scrollTop = restoringScroll?.top ?? body?.scrollTop ?? 0;
    restoringScroll = undefined;
    cleanup?.(); cleanup = undefined; root = body = undefined;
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
    header.append(title, summary, button("Recents", () => select(actions.openRecents)), button("Close session overview", close)); drawer.append(header);
  }
  function buildTabs(drawer: HTMLElement) {
    const tabs = document.createElement("div"); tabs.className = "sessionOverviewTabs"; tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", "Session lanes");
    const choose = (next: SessionLaneId | "all") => { cancelReorder?.(); lane = next; changeView(); const tab = tabs.querySelector<HTMLButtonElement>(`[data-lane="${next}"]`); tab?.focus({ preventScroll: true }); tab?.scrollIntoView({ block: "nearest", inline: "nearest" }); };
    for (const id of ["all", ...laneOrder] as const) {
      const tab = button(id === "all" ? "All lanes" : sessionLaneMeta[id].label, () => choose(id)); tab.dataset.lane = id; tab.setAttribute("role", "tab"); tabs.append(tab);
    }
    tabs.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      const ids = ["all", ...laneOrder] as const; const index = ids.indexOf(lane);
      const next = event.key === "Home" ? 0 : event.key === "End" ? ids.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + ids.length) % ids.length;
      event.preventDefault(); choose(ids[next]);
    }); drawer.append(tabs);
  }
  function buildControls(drawer: HTMLElement) {
    const controls = document.createElement("div"); controls.className = "sessionLaneDrawerControls";
    const input = document.createElement("input"); input.type = "search"; input.placeholder = "Search lanes"; input.setAttribute("aria-label", "Search lanes"); input.value = search;
    input.addEventListener("input", () => { cancelReorder?.(); search = input.value; changeView(); });
    const read = button("Show read", () => { cancelReorder?.(); showRead = !showRead; changeView(); }); read.dataset.showRead = "true";
    const modes = document.createElement("div"); modes.className = "sessionOverviewModes"; modes.setAttribute("role", "group"); modes.setAttribute("aria-label", "View mode");
    for (const mode of ["cards", "list"] as const) { const control = button(mode === "cards" ? "Cards" : "List", () => { cancelReorder?.(); layout = mode; changeView(); }); control.dataset.mode = mode; modes.append(control); }
    const buckets = document.createElement("details"); buckets.className = "sessionOverviewBuckets";
    const toggle = document.createElement("summary"); toggle.textContent = "Buckets"; toggle.setAttribute("aria-label", "Filter lanes by bucket"); toggle.setAttribute("role", "button"); toggle.setAttribute("aria-expanded", "false"); buckets.addEventListener("toggle", () => toggle.setAttribute("aria-expanded", String(buckets.open)));
    const filters = document.createElement("div"); filters.className = "sessionLaneDrawerBucketFilters"; filters.setAttribute("role", "group"); filters.setAttribute("aria-label", "Filter lanes by bucket");
    filters.append(button("All buckets", () => { cancelReorder?.(); bucket = undefined; changeView(); }));
    for (const color of snapshot.buckets) { const control = button(`Show ${color.label} bucket`, () => { cancelReorder?.(); bucket = bucket === color.id ? undefined : color.id; changeView(); }); control.className = `marker-${color.id}`; control.dataset.bucket = color.id; filters.append(control); }
    buckets.append(toggle, filters); controls.append(input, read, modes, buckets); drawer.append(controls);
  }
  function buildLaneSection(id: SessionLaneId, drawer: HTMLElement, backdrop: HTMLElement, container: HTMLElement) {
    const section = document.createElement("section"); section.className = `sessionLaneDrawerSection lane-${id}`; section.dataset.lane = id;
    const heading = button(sessionLaneMeta[id].label, () => select(() => actions.switchLane(id))); heading.className = "sessionLaneDrawerHeading"; heading.prepend(sessionLaneIcon(id));
    const count = document.createElement("span"); count.className = "sessionLaneDrawerCount"; heading.append(count); section.append(heading);
    for (const entry of snapshot.entries.filter(value => value.lane === id)) {
      const card = document.createElement("div"); card.className = "sessionLaneDrawerCard"; card.dataset.sessionId = entry.sessionId; card.dataset.lane = id;
      let suppressOpenUntil = 0;
      const open = button("", () => { if (performance.now() < suppressOpenUntil) return; const item = snapshot.items.find(value => value.id === entry.sessionId); select(() => actions.openSession(entry.sessionId, item?.cwd || entry.cwd)); }); open.className = "sessionLaneDrawerItem";
      const copy = document.createElement("span"); copy.className = "sessionLaneDrawerItemCopy";
      for (const name of ["Title", "FirstMessage", "Note", "Meta", "Status"]) { const element = document.createElement("span"); element.className = `sessionLaneDrawerItem${name}`; if (name === "Status") element.className = "sessionLaneDrawerStatus"; copy.append(element); }
      const preview = document.createElement("span"); preview.className = "sessionLaneDrawerPreview"; preview.setAttribute("aria-hidden", "true");
      open.append(copy, preview); card.append(open);
      const dragHandle = button("Drag to reorder or move between lanes", () => undefined); dragHandle.className = "sessionLaneDragHandle"; dragHandle.textContent = "⠿"; card.append(dragHandle);
      attachReorder(card, dragHandle, entry, drawer, backdrop, container, () => { suppressOpenUntil = performance.now() + 350; });
      actions.attachInspector(card, entry.sessionId);
      const more = button("Session actions", () => actions.inspect(more, entry.sessionId)); more.className = "sessionLaneDrawerActions"; more.textContent = "⋯"; card.append(more); section.append(card);
    }
    const empty = document.createElement("p"); empty.className = "sessionLaneDrawerEmpty"; section.append(empty); return section;
  }
  function patch(next?: OverviewSnapshot) {
    if (!root?.isConnected) return;
    snapshot = next ?? actions.snapshot();
    if (structure !== structureKey(snapshot)) { cancelReorder?.(); rebuild(false); return; }
    if (root.querySelector(".reorder-pressed,.dragging")) { if (!snapshot.writable) cancelReorder?.(); else return; }
    const drawer = root.querySelector<HTMLElement>(".sessionLaneDrawer")!;
    renderControls(drawer);
    reconcileBuckets(drawer);
    const itemsById = new Map(snapshot.items.map(item => [item.id, item]));
    for (const card of drawer.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")) renderCard(card, itemsById.get(card.dataset.sessionId!));
    renderSections(drawer);
    updateVisiblePreviews();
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
  }
  function renderControls(drawer: HTMLElement) {
    drawer.dataset.layout = layout; root!.dataset.layout = layout; drawer.dataset.singleLane = String(lane !== "all");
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
      card.hidden = !matchesOverviewItem(item, { search, showRead, bucket, returnSessionId: snapshot.returnSessionId });
      card.classList.toggle("return-target", isReturnTarget);
      for (const name of [...card.classList]) if (name.startsWith("marker-")) card.classList.remove(name);
      card.classList.toggle("marked", Boolean(item.marker)); if (item.marker) card.classList.add(`marker-${item.marker}`);
      card.querySelector<HTMLElement>(".sessionLaneDrawerItemTitle")!.textContent = item.title;
      card.querySelector<HTMLElement>(".sessionLaneDrawerItemFirstMessage")!.textContent = item.firstMessage || "";
      card.querySelector<HTMLElement>(".sessionLaneDrawerItemNote")!.textContent = item.note || "";
      card.querySelector<HTMLElement>(".sessionLaneDrawerItemMeta")!.textContent = [item.age, item.stale ? "stale" : "", snapshot.buckets.find(value => value.id === item.marker)?.label].filter(Boolean).join(" · ");
      const status = card.querySelector<HTMLElement>(".sessionLaneDrawerStatus")!; status.textContent = item.indicator.kind === "running" ? "Running" : item.indicator.kind === "waiting" ? "Waiting" : item.unread ? "Unread" : "Read";
      const waiting = item.indicator.kind === "waiting" ? item.indicator.waiting : undefined; status.title = waiting ? `Waiting on ${waiting.count} spawned session${waiting.count === 1 ? "" : "s"}: ${waiting.names.join(", ")}` : ""; status.setAttribute("aria-label", status.title || status.textContent);
      const opener = card.querySelector<HTMLButtonElement>(".sessionLaneDrawerItem")!; opener.title = [item.title, isReturnTarget ? "The session you will return to" : "", item.marker ? `${snapshot.buckets.find(value => value.id === item.marker)?.label || item.marker} marker` : "", item.unread ? "Unread activity" : ""].filter(Boolean).join(" · ");
      if (isReturnTarget) opener.setAttribute("aria-description", "The session you will return to"); else opener.removeAttribute("aria-description");
      renderSessionActivity(card, item.indicator);
      const handle = card.querySelector<HTMLButtonElement>(".sessionLaneDragHandle")!;
      const reasons = [!snapshot.writable ? "Session preferences must be ready" : "", bucket ? "Show all buckets" : "", search.trim() ? "Clear search" : "", !showRead ? "Enable Show read" : ""].filter(Boolean);
      handle.disabled = reasons.length > 0;
      handle.title = reasons.length ? `${reasons.join("; ")} to reorder sessions` : "Drag to reorder or move between lanes";
      handle.setAttribute("aria-label", handle.title);
  }
  function renderSections(drawer: HTMLElement) {
    let total = 0;
    for (const section of drawer.querySelectorAll<HTMLElement>(".sessionLaneDrawerSection")) {
      section.hidden = lane !== "all" && section.dataset.lane !== lane;
      const count = [...section.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")].filter(card => !card.hidden).length;
      section.querySelector(".sessionLaneDrawerCount")!.textContent = String(count);
      const empty = section.querySelector<HTMLElement>(".sessionLaneDrawerEmpty")!; empty.hidden = count > 0; empty.textContent = search.trim() ? "No matching sessions" : showRead ? "No sessions" : "No unread or active sessions";
      if (!section.hidden) total += count;
    }
    drawer.querySelector(".sessionLaneDrawerSummary")!.textContent = `${total} sessions`;
  }
  function rebuild(restoring = false) {
    const previousScroll = restoringScroll?.top ?? body?.scrollTop ?? scrollTop; const active = document.activeElement as HTMLElement | null;
    const focusedSearch = active?.matches('input[type="search"]') && root?.contains(active);
    cleanup?.(); snapshot = actions.snapshot(); structure = structureKey(snapshot);
    const backdrop = document.createElement("div"); backdrop.className = "sessionLaneDrawerBackdrop"; backdrop.dataset.layout = layout;
    const drawer = document.createElement("section"); drawer.className = "sessionLaneDrawer"; drawer.tabIndex = -1; drawer.setAttribute("role", "region"); drawer.setAttribute("aria-label", "Session overview");
    buildHeader(drawer); buildTabs(drawer); buildControls(drawer);
    const container = document.createElement("div"); container.className = "sessionLaneDrawerBody";
    for (const id of laneOrder) container.append(buildLaneSection(id, drawer, backdrop, container)); drawer.append(container); backdrop.append(drawer); document.querySelector("main.app")!.append(backdrop); root = backdrop; body = container;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector(".sessionInspectorBackdrop,.sessionNoteEditorBackdrop")) return;
      if (event.key === "Escape") { event.preventDefault(); const details = drawer.querySelector<HTMLDetailsElement>("details[open]"); if (details) { details.open = false; details.querySelector("summary")?.focus(); } else close(); return; }
    };
    window.addEventListener("keydown", onKey);
    backdrop.addEventListener("click", event => { if (event.target === backdrop) close(); });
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
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) { if (entry.isIntersecting) previewCards.add(entry.target as HTMLElement); else previewCards.delete(entry.target as HTMLElement); }
      updateVisiblePreviews();
    }, { root: container });
    for (const card of container.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard")) observer.observe(card);
    cleanup = () => {
      observer?.disconnect(); observer = undefined; previewCards.clear(); previews.close();
      if (saveTimer !== undefined) clearTimeout(saveTimer);
      saveTimer = undefined;
      cancelReorder?.(); cancelReorder = undefined;
      container.removeEventListener("scroll", onScroll);
      container.removeEventListener("keydown", onScrollKey);
      container.removeEventListener("pointerdown", cancelScrollRestore);
      container.removeEventListener("wheel", cancelScrollRestore);
      container.removeEventListener("touchstart", cancelScrollRestore);
      window.removeEventListener("keydown", onKey); window.removeEventListener("pagehide", onPageHide); backdrop.remove();
    };
    const hadPendingPosition = restoringScroll !== undefined;
    patch(snapshot);
    if (!hadPendingPosition || restoringScroll !== undefined) container.scrollTop = previousScroll;
    scrollTop = container.scrollTop; save(); backdrop.classList.add("open");
    if (focusedSearch) drawer.querySelector<HTMLInputElement>('input[type="search"]')?.focus({ preventScroll: true }); else if (!restoring && !document.querySelector(".sessionInspectorBackdrop,.sessionNoteEditorBackdrop")) drawer.focus({ preventScroll: true });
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
  function attachReorder(card: HTMLElement, dragHandle: HTMLButtonElement, entry: SessionLaneEntry, drawer: HTMLElement, backdrop: HTMLElement, container: HTMLElement, suppressOpen: () => void) {
    const lane = entry.lane;
        let dragPointer: number | undefined; let dragStartX = 0; let dragClientX = 0; let dragStartY = 0; let dragClientY = 0; let dragScrollTop = 0; let dragging = false; let originLane: SessionLaneId = lane;
        let dragRect: DOMRect | undefined; let destinationSlot: HTMLElement | undefined; let dragFrame: number | undefined;
        const reducedReorderMotion = prefersReducedReorderMotion();
        const clearDragFrame = () => { if (dragFrame !== undefined) cancelAnimationFrame(dragFrame); dragFrame = undefined; };
        const clearFloatingStyles = () => {
          Object.assign(card.style, { position: "", left: "", top: "", width: "", height: "", margin: "", transform: "" });
        };
        const finishDrag = () => {
          if (dragPointer === undefined) return;
          if (!snapshot.writable || structure !== structureKey(actions.snapshot())) { cancelDrag(); return; }
          clearDragFrame();
          if (dragging && destinationSlot) {
            suppressOpen();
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
            const orderedIds = (["pinned", "parked", "bookmarks"] as SessionLaneId[]).flatMap((laneId) =>
              Array.from(drawer.querySelectorAll<HTMLElement>(`.sessionLaneDrawerSection[data-lane="${laneId}"] .sessionLaneDrawerCard`)).map((node) => node.dataset.sessionId!).filter(Boolean));
            const nextLanes = orderedIds.map((id) => {
              const item = byId.get(id)!; const nextLane = drawer.querySelector<HTMLElement>(`.sessionLaneDrawerCard[data-session-id="${CSS.escape(id)}"]`)?.dataset.lane as SessionLaneId || item.lane;
              return { ...item, lane: nextLane, since: item.lane === nextLane ? item.since : new Date().toISOString() };
            });
            actions.reorder(nextLanes, entry.sessionId);
          }
          if (cancelReorder === cancelDrag) cancelReorder = undefined;
          card.classList.remove("reorder-pressed");
          dragPointer = undefined; dragging = false; dragRect = undefined;
          patch();
        };
        const paintDrag = () => {
          dragFrame = undefined;
          if (!dragging || !dragRect || !destinationSlot) return;
          const bodyRect = container.getBoundingClientRect();
          if (dragClientY < bodyRect.top + 48) container.scrollTop -= 18;
          else if (dragClientY > bodyRect.bottom - 48) container.scrollTop += 18;
          const sections = Array.from(drawer.querySelectorAll<HTMLElement>(".sessionLaneDrawerSection")).filter(section => !section.hidden);
          const targetSection = sections.reduce((target, candidate) => candidate.querySelector<HTMLElement>(".sessionLaneDrawerHeading")!.getBoundingClientRect().top <= dragClientY ? candidate : target, sections[0]);
          const siblings = Array.from(targetSection.querySelectorAll<HTMLElement>(".sessionLaneDrawerCard"));
          const before = siblings.find(node => {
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
          const scale = reducedReorderMotion || layout === "list" ? "" : " scale(1.015)";
          card.style.transform = `translate(${dragClientX - dragStartX}px, ${translateY}px)${scale}`;
          translateY += dragRect.top + dragClientY - dragStartY - card.getBoundingClientRect().top;
          card.style.transform = `translate(${dragClientX - dragStartX}px, ${translateY}px)${scale}`;
        };
        const moveDrag = (event: PointerEvent) => {
          if (dragPointer !== event.pointerId) return;
          dragClientY = event.clientY; dragClientX = event.clientX;
          if (!dragging && Math.hypot(dragClientY - dragStartY, dragClientX - dragStartX) < 8) return;
          if (!dragging) {
            dragRect = card.getBoundingClientRect(); dragScrollTop = container.scrollTop; originLane = card.dataset.lane as SessionLaneId || lane;
            destinationSlot = document.createElement("div"); destinationSlot.className = "sessionLaneDrawerDropSlot"; destinationSlot.style.height = `${dragRect.height}px`;
            dragging = true; card.after(destinationSlot); backdrop.append(card);
            Object.assign(card.style, { position: "fixed", left: `${dragRect.left}px`, top: `${dragRect.top}px`, width: `${dragRect.width}px`, height: `${dragRect.height}px`, margin: "0" });
            const fixedRect = card.getBoundingClientRect();
            card.style.left = `${dragRect.left + dragRect.left - fixedRect.left}px`; card.style.top = `${dragRect.top + dragRect.top - fixedRect.top}px`;
            suppressOpen(); card.classList.add("dragging"); card.classList.remove("reorder-pressed");
          }
          event.preventDefault();
          if (dragFrame === undefined) dragFrame = requestAnimationFrame(paintDrag);
        };
        const onBlur = () => { cancelDrag(); patch(); };
        const removeDragListeners = () => { window.removeEventListener("pointermove", moveDrag); window.removeEventListener("pointerup", endDrag); window.removeEventListener("pointercancel", cancelDrag); window.removeEventListener("blur", onBlur); };
        const endDrag = (event: PointerEvent) => { if (dragPointer !== event.pointerId) return; removeDragListeners(); paintDrag(); finishDrag(); };
        const cancelDrag = (event?: PointerEvent) => {
          if (dragPointer === undefined || event && dragPointer !== event.pointerId) return;
          removeDragListeners(); clearDragFrame(); destinationSlot?.remove(); destinationSlot = undefined;
          const originSection = drawer.querySelector<HTMLElement>(`.sessionLaneDrawerSection[data-lane="${originLane}"]`);
          if (originSection) {
            const originIds = snapshot.entries.filter((item) => item.lane === originLane).map((item) => item.sessionId);
            const originIndex = originIds.indexOf(entry.sessionId);
            const nextCard = originIds.slice(originIndex + 1).map((id) => originSection.querySelector<HTMLElement>(`.sessionLaneDrawerCard[data-session-id="${CSS.escape(id)}"]`)).find(Boolean) || null;
            originSection.insertBefore(card, nextCard);
          }
          card.dataset.lane = originLane; clearFloatingStyles(); card.classList.remove("dragging", "settling", "reorder-pressed");
          dragPointer = undefined; dragging = false; dragRect = undefined;
          if (cancelReorder === cancelDrag) cancelReorder = undefined;
          queueMicrotask(() => { if (root?.isConnected) patch(); });
        };
        card.addEventListener("session-inspector-open", () => cancelDrag());
        dragHandle.addEventListener("lostpointercapture", () => cancelDrag());
        dragHandle.addEventListener("pointerdown", (event) => {
          if (!snapshot.writable || dragPointer !== undefined || (event.pointerType === "mouse" && event.button !== 0)) return;
          if (dragHandle.disabled) return;
          cancelReorder?.(); cancelReorder = cancelDrag;
          dragPointer = event.pointerId; dragStartX = dragClientX = event.clientX; dragStartY = dragClientY = event.clientY; originLane = card.dataset.lane as SessionLaneId || lane; card.classList.add("reorder-pressed");
          window.addEventListener("pointermove", moveDrag, { passive: false }); window.addEventListener("pointerup", endDrag); window.addEventListener("pointercancel", cancelDrag); window.addEventListener("blur", onBlur);
        });
  }
  return {
    open, hide, patch,
    previewTarget: (socketId?: string) => previews.target(socketId),
    previewSnapshot: (revision: number, id: string, value: ResponsePreview) => previews.envelope(revision, id, value),
    showError(message: string) {
      const drawer = root?.querySelector(".sessionLaneDrawer");
      if (!drawer) return;
      let alert = drawer.querySelector<HTMLElement>(".overviewNavigationError");
      if (!alert) { alert = document.createElement("p"); alert.className = "overviewNavigationError"; alert.setAttribute("role", "alert"); drawer.prepend(alert); }
      alert.textContent = message;
    },
  };
}
