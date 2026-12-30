import type { SessionLaneId, SessionMarkerColorId } from "../app/types.js";
import { iconElement } from "../app/icons.js";
import { closeWindowPicker, openWindowPicker, type WindowChoice } from "./windowPicker.js";
import { safeAreaBounds } from "../app/safeArea.js";

export type SessionInspectorItem = {
  sessionId: string;
  name: string;
  lane?: SessionLaneId;
  bucket?: SessionMarkerColorId;
  note?: string;
  unread?: boolean;
};

export type SessionInspectorInvocationContext = "tab" | "lane" | "session";

type InspectorOptions = {
  windows: () => WindowChoice[];
  item: (sessionId: string) => SessionInspectorItem;
  moveToLane: (sessionId: string, lane: SessionLaneId) => void;
  setBucket: (sessionId: string, color: SessionMarkerColorId) => void;
  bucketColors: () => { id: SessionMarkerColorId; label: string }[];
  editNote: (sessionId: string) => void;
  removeFromLanes: (sessionId: string) => void;
  openSession: (sessionId: string) => void;
  setUnread: (sessionId: string, unread: boolean) => void;
};

export function buildSessionInspector(options: InspectorOptions) {
  let backdrop: HTMLDivElement | undefined;
  let suppressClickUntil = 0;
  let cancelActivePress: (() => void) | undefined;
  const close = () => { cancelActivePress?.(); closeWindowPicker(); backdrop?.remove(); backdrop = undefined; };
  // One pending/armed Inspector hold for this controller, across attachments.
  // A new contact anywhere cancels the old eligibility before local admission.
  document.addEventListener("pointerdown", () => cancelActivePress?.(), true);
  document.addEventListener("touchstart", event => { if (event.touches.length > 1) cancelActivePress?.(); }, { capture: true, passive: true });
  document.addEventListener("pointercancel", () => cancelActivePress?.(), true);
  document.addEventListener("pointerup", () => cancelActivePress?.());
  window.addEventListener("blur", () => cancelActivePress?.());

  const show = (clientX: number, clientY: number, item: SessionInspectorItem, context: SessionInspectorInvocationContext, openingPointer?: PointerEvent) => {
    close();
    // Where the keyboard was before the card opened, so that a move can hand focus back there.
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined;
    backdrop = document.createElement("div"); backdrop.className = "sessionInspectorBackdrop";
    if (openingPointer && openingPointer.pointerType !== "mouse") {
      // A finger or a pen opens the card when it lifts, and Chromium can send
      // that lift's click to the new card, even to Remove before the card's
      // first positioning frame. Consume only that gesture's click; a new
      // pointerdown admits the next real tap.
      const { pointerId, pointerType } = openingPointer;
      let openingClickPending = true;
      backdrop.addEventListener("pointerdown", () => { openingClickPending = false; }, { capture: true, once: true });
      backdrop.addEventListener("click", event => {
        if (openingClickPending && event instanceof PointerEvent && event.pointerType === pointerType && event.pointerId === pointerId) {
          event.preventDefault(); event.stopImmediatePropagation();
        }
      }, { capture: true, once: true });
    }
    const card = document.createElement("section"); card.className = "sessionInspector"; card.setAttribute("role", "dialog"); card.setAttribute("aria-label", `Actions for ${item.name}`);
    const header = document.createElement("header"); const title = document.createElement("strong"); title.textContent = item.name; header.append(title); card.append(header);

    const laneRow = document.createElement("div"); laneRow.className = "sessionInspectorRow"; const laneLabel = document.createElement("span"); laneLabel.textContent = "Window"; laneRow.append(laneLabel);
    // One control for any number of windows: it names the session's window and opens the list of windows.
    // "Remove" in the footer takes the session out of its window.
    const current = options.windows().find(value => value.id === item.lane);
    const lanes = document.createElement("button"); lanes.type = "button"; lanes.className = "sessionInspectorWindow"; lanes.title = "Move to another window";
    lanes.setAttribute("aria-haspopup", "listbox"); lanes.setAttribute("aria-label", `Window: ${current?.name ?? "none"}`);
    const name = document.createElement("span"); name.textContent = current?.name ?? "Not in a window";
    if (current) { const icon = iconElement(current.icon); icon.setAttribute("data-window-icon", current.icon); lanes.append(icon); } else lanes.classList.add("empty");
    lanes.append(name, iconElement("chevrons-up-down"));
    lanes.addEventListener("click", () => openWindowPicker({
      anchor: lanes, label: "Move to window", choices: options.windows(), selected: item.lane, toggle: true,
      onPick: lane => { if (lane !== item.lane) options.moveToLane(item.sessionId, lane); close(); (opener?.isConnected ? opener : document.querySelector<HTMLElement>(".sessionLaneDrawer"))?.focus({ preventScroll: true }); },
    }));
    laneRow.append(lanes); card.append(laneRow);

    const bucketRow = document.createElement("div"); bucketRow.className = "sessionInspectorRow"; const bucketLabel = document.createElement("span"); bucketLabel.textContent = "Bucket"; bucketRow.append(bucketLabel);
    const buckets = document.createElement("div"); buckets.className = "sessionInspectorBuckets";
    for (const color of options.bucketColors()) { const button = document.createElement("button"); button.type = "button"; button.className = `marker-${color.id}${item.bucket === color.id ? " selected" : ""}`; button.title = `${color.label} bucket`; button.setAttribute("aria-label", button.title); button.addEventListener("click", () => { options.setBucket(item.sessionId, color.id); close(); }); buckets.append(button); }
    bucketRow.append(buckets); card.append(bucketRow);

    const noteSection = document.createElement("div"); noteSection.className = "sessionInspectorNoteSection";
    const noteLabel = document.createElement("span"); noteLabel.className = "sessionInspectorNoteLabel"; noteLabel.textContent = "Note";
    const note = document.createElement("button"); note.type = "button"; note.className = `sessionInspectorNote${item.note ? " has-note" : " empty"}`;
    const noteText = document.createElement("span"); noteText.className = "sessionInspectorNoteText"; noteText.textContent = item.note || "Add a note…";
    const editHint = document.createElement("span"); editHint.className = "sessionInspectorNoteEdit"; editHint.textContent = item.note ? "Edit" : "Add";
    note.title = item.note ? `Edit note: ${item.note}` : "Add session note";
    note.setAttribute("aria-label", note.title);
    note.append(noteText, editHint);
    note.addEventListener("click", () => { close(); options.editNote(item.sessionId); });
    noteSection.append(noteLabel, note); card.append(noteSection);

    const actions = document.createElement("footer");
    const unread = document.createElement("button"); unread.type = "button"; unread.textContent = item.unread ? "Mark as read" : "Mark as unread"; unread.addEventListener("click", () => { options.setUnread(item.sessionId, !item.unread); close(); });
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "danger"; remove.textContent = "Remove"; remove.disabled = !item.lane; remove.addEventListener("click", () => { options.removeFromLanes(item.sessionId); close(); });
    actions.append(unread);
    if (context !== "tab") { const open = document.createElement("button"); open.type = "button"; open.textContent = "↗ Open"; open.addEventListener("click", () => { options.openSession(item.sessionId); close(); }); actions.append(open); }
    actions.append(remove); actions.dataset.actionCount = String(actions.childElementCount); card.append(actions);
    backdrop.append(card); document.body.append(backdrop);

    requestAnimationFrame(() => {
      const bounds = safeAreaBounds(8);
      card.style.maxHeight = `${Math.max(0, bounds.bottom - bounds.top)}px`;
      card.style.overflowY = "auto";
      const rect = card.getBoundingClientRect();
      const left = Math.max(bounds.left, Math.min(bounds.right - rect.width, clientX - rect.width / 2));
      const top = Math.max(bounds.top, Math.min(bounds.bottom - rect.height, clientY + rect.height + 8 <= bounds.bottom ? clientY + 8 : clientY - rect.height - 8));
      card.style.left = `${left}px`; card.style.top = `${top}px`; backdrop?.classList.add("open");
    });
    backdrop.addEventListener("pointerdown", (event) => { if (event.target === backdrop) close(); });
  };

  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && backdrop?.isConnected && !event.defaultPrevented) { event.preventDefault(); close(); } });
  const attach = (element: HTMLElement, sessionId: string, context: SessionInspectorInvocationContext, holdDelayMs = 280, touchHoldOwner: "inspector" | "external" = "inspector") => {
    let timer: number | undefined; let startX = 0; let startY = 0; let touchHoldReady = false;
    const cancel = () => { if (timer !== undefined) window.clearTimeout(timer); timer = undefined; touchHoldReady = false; element.classList.remove("sessionInspectorPressing"); if (cancelActivePress === cancel) cancelActivePress = undefined; };
    element.addEventListener("pointerdown", (event) => {
      // A second contact belongs to pinch, never a second Inspector hold. Clear
      // the prior timer before admitting another press so it cannot outlive the
      // card's navigation/detachment as an orphaned timeout.
      cancel();
      if (event.pointerType === "touch" && !event.isPrimary) return;
      if (event.button !== 0 || (context === "tab" && event.pointerType !== "mouse" && touchHoldOwner === "external") || (event.target as Element | null)?.closest(".sessionLaneDragHandle,.sessionLaneDrawerActions,.sessionBarTabAction")) return;
      startX = event.clientX; startY = event.clientY; element.classList.add("sessionInspectorPressing");
      cancelActivePress = cancel;
      timer = window.setTimeout(() => {
        if (!element.isConnected) { cancel(); return; }
        timer = undefined; element.classList.remove("sessionInspectorPressing"); suppressClickUntil = performance.now() + 350;
        if (context === "tab" && event.pointerType !== "mouse") touchHoldReady = true;
        else { element.dispatchEvent(new CustomEvent("session-inspector-open", { bubbles: true })); show(startX, startY, options.item(sessionId), context, event); }
      }, holdDelayMs);
    });
    element.addEventListener("pointermove", (event) => { if ((timer !== undefined || touchHoldReady) && Math.hypot(event.clientX - startX, event.clientY - startY) > 10) cancel(); });
    element.addEventListener("pointerup", (event) => { if (touchHoldReady) show(startX, startY, options.item(sessionId), context, event); cancel(); });
    element.addEventListener("pointercancel", cancel);
    element.addEventListener("contextmenu", (event) => { if ((event.target as Element | null)?.closest(".sessionLaneDragHandle,.sessionLaneDrawerActions,.sessionBarTabAction")) return; event.preventDefault(); cancel(); if (context === "tab" && element.classList.contains("touch-gesture-active")) return; show(event.clientX, event.clientY, options.item(sessionId), context); });
    element.addEventListener("click", (event) => { if (performance.now() < suppressClickUntil) { event.preventDefault(); event.stopPropagation(); } }, true);
  };
  const openAt = (element: HTMLElement, sessionId: string, context: SessionInspectorInvocationContext, openingPointer?: PointerEvent) => { const rect = element.getBoundingClientRect(); show(rect.left + rect.width / 2, rect.bottom, options.item(sessionId), context, openingPointer); };
  return { attach, openAt, close };
}
