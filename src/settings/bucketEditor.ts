import { orderedSessionMarkerColors, type SessionMarkerColorId, type SessionUiState } from "../app/types.js";
import { edgeScrollVelocity, insertionIndex, prefersReducedReorderMotion } from "../components/reorderMotion.js";
import type { UiIntent } from "../sessions/sessionUiSync.js";

type BucketSnapshot = Pick<SessionUiState, "bucketLabels" | "bucketOrder"> & { writable: boolean };
type BucketPatch = Pick<Partial<SessionUiState>, "bucketLabels" | "bucketOrder">;
type BucketColors = ReturnType<typeof orderedSessionMarkerColors>;

/** One owner for retained rows, draft/gesture reconciliation and settling cleanup. */
export function createBucketEditor(options: {
  container: HTMLElement;
  scrollFallback: HTMLElement;
  getSnapshot: () => BucketSnapshot;
  savePreference: (patch: BucketPatch, order?: UiIntent) => Promise<boolean>;
  setStatus: (message: string, isError?: boolean) => void;
}) {
  const { container, scrollFallback, getSnapshot, savePreference, setStatus } = options;
  let pendingSettle: (() => void) | undefined;
  const finishSettling = () => pendingSettle?.();
  const orderFromRows = () => Array.from(container.querySelectorAll<HTMLElement>(".settingsBucketNameRow"))
    .map(item => item.dataset.bucketColor as SessionMarkerColorId);

  function reconcileBucketRows(snapshot: BucketSnapshot, colors: BucketColors): boolean {
    const rows = Array.from(container.querySelectorAll<HTMLElement>(".settingsBucketNameRow"));
    const { writable, bucketLabels } = snapshot;
    const gestureOwned = rows.some(row => row.classList.contains("isDragging") || row.classList.contains("isSettling"));
    const active = document.activeElement;
    const editing = active instanceof HTMLInputElement && container.contains(active)
      && active.value !== active.dataset.bucketCanonicalValue;
    // Release/blur reconciles current canonical state, never a gesture snapshot.
    if (writable && (gestureOwned || editing)) return true;
    const byColor = new Map(rows.map(row => [row.dataset.bucketColor, row]));
    if (rows.length !== colors.length || !colors.every(color => byColor.has(color.id)) || (gestureOwned && !writable)) return false;
    const focused = active instanceof HTMLElement && container.contains(active) ? active : undefined;
    colors.forEach((color, index) => {
      const row = byColor.get(color.id)!;
      const input = row.querySelector<HTMLInputElement>("input")!;
      const handle = row.querySelector<HTMLButtonElement>(".settingsBucketDragHandle")!;
      input.disabled = handle.disabled = !writable;
      const canonical = bucketLabels[color.id] || "";
      if (input.value !== canonical) input.value = canonical;
      input.dataset.bucketCanonicalValue = canonical;
      const label = input.value.trim() || color.label;
      handle.setAttribute("aria-label", `Reorder ${label} bucket`); handle.title = `Drag to reorder ${label}`;
      const current = container.querySelectorAll(".settingsBucketNameRow")[index];
      if (current !== row) container.insertBefore(row, current || null);
    });
    // A synchronous DOM move can blur its owner. Never override newer focus.
    if (focused?.isConnected && document.activeElement === document.body) focused.focus({ preventScroll: true });
    return true;
  }

  async function commitOrder(next: SessionMarkerColorId[], previous: SessionMarkerColorId[], movedColor: SessionMarkerColorId, delayMs = 0) {
    if (!getSnapshot().writable) { setStatus("Session preferences are read-only; reload before editing buckets.", true); render(); return; }
    if (next.every((id, index) => id === previous[index])) { render(); return; }
    const index = next.indexOf(movedColor);
    const savedPromise = savePreference({ bucketOrder: next }, {
      kind: "order", field: "bucketOrder", id: movedColor, before: next[index + 1], after: next[index - 1],
    });
    const [saved] = await Promise.all([savedPromise, new Promise<void>(resolve => window.setTimeout(resolve, delayMs))]);
    // Failure restores canonical state, not an obsolete pre-gesture snapshot.
    render();
    setStatus(saved ? "Bucket order saved" : "Bucket order was not saved. Reload before retrying.", !saved);
  }

  function buildBucketRow(color: BucketColors[number], snapshot: BucketSnapshot, colors: BucketColors, instructions: HTMLElement, live: HTMLElement) {
    const row = document.createElement("div");
    row.className = `settingsBucketNameRow marker-${color.id}`;
    row.dataset.bucketColor = color.id;
    const swatch = document.createElement("span");
    swatch.className = "settingsBucketNameSwatch";
    swatch.setAttribute("aria-hidden", "true");
    const copy = document.createElement("span");
    copy.className = "settingsBucketNameDefault";
    copy.textContent = color.label;
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 40;
    input.value = snapshot.bucketLabels[color.id] || "";
    input.dataset.bucketCanonicalValue = input.value;
    input.disabled = !snapshot.writable;
    input.placeholder = color.label;
    input.setAttribute("aria-label", `${color.label} bucket name`);
    input.addEventListener("change", async () => {
      if (!getSnapshot().writable) { setStatus("Session preferences are read-only; reload before editing buckets.", true); render(); return; }
      const label = input.value.trim().slice(0, 40);
      input.value = !label || label === color.label ? "" : label;
      input.dataset.bucketCanonicalValue = input.value;
      updateHandleLabel();
      const bucketLabels = { ...getSnapshot().bucketLabels };
      if (!label || label === color.label) delete bucketLabels[color.id];
      else bucketLabels[color.id] = label;
      try {
        const saved = await savePreference({ bucketLabels });
        if (!saved) throw new Error("Bucket names were not saved. Reload before retrying.");
        render();
        setStatus("Bucket names saved");
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error), true);
        render();
      }
    });

    const handle = document.createElement("button");
    handle.type = "button";
    handle.disabled = !snapshot.writable;
    handle.className = "settingsBucketDragHandle";
    handle.textContent = "⠿";
    handle.setAttribute("aria-describedby", instructions.id ||= "bucketOrderInstructions");
    const updateHandleLabel = () => {
      const bucketLabel = input.value.trim() || color.label;
      handle.setAttribute("aria-label", `Reorder ${bucketLabel} bucket`);
      handle.title = `Drag to reorder ${bucketLabel}`;
    };
    updateHandleLabel();
    input.addEventListener("input", updateHandleLabel);

    let pointerId: number | undefined;
    let pointerIndex = 0;
    let originalOrder: SessionMarkerColorId[] = [];
    let keyboardGrabbed = false;
    let dragStartY = 0;
    let dragClientY = 0;
    let dragScrollTop = 0;
    let dragRows: HTMLElement[] = [];
    let dragRects: DOMRect[] = [];
    let dragFrame: number | undefined;
    let autoScrollFrame: number | undefined;
    let scrollport: HTMLElement | undefined;
    let reducedMotion = prefersReducedReorderMotion();
    const announcePosition = () => {
      const position = Array.from(container.querySelectorAll(".settingsBucketNameRow")).indexOf(row) + 1;
      live.textContent = `${input.value.trim() || color.label} bucket, position ${position} of ${colors.length}.`;
    };
    const clearDragFrames = () => {
      if (dragFrame !== undefined) cancelAnimationFrame(dragFrame);
      if (autoScrollFrame !== undefined) cancelAnimationFrame(autoScrollFrame);
      dragFrame = autoScrollFrame = undefined;
    };
    const clearDragStyles = () => {
      clearDragFrames();
      dragRows.forEach(item => { item.style.transform = ""; });
      row.classList.remove("isDragging", "isSettling");
      container.classList.remove("isReordering");
      render();
    };
    const paintDrag = () => {
      dragFrame = undefined;
      if (pointerId === undefined) return;
      const originalIndex = dragRows.indexOf(row);
      const scrollDelta = (scrollport?.scrollTop || 0) - dragScrollTop;
      const rawDy = dragClientY - dragStartY + scrollDelta;
      const minDy = dragRects[0].top - dragRects[originalIndex].top;
      const maxDy = dragRects.at(-1)!.bottom - dragRects[originalIndex].bottom;
      const dy = Math.max(minDy, Math.min(maxDy, rawDy));
      const center = dragRects[originalIndex].top + dragRects[originalIndex].height / 2 + dy;
      pointerIndex = insertionIndex(dragRects, center, "y", originalIndex);
      row.style.transform = `translateY(${dy}px)${reducedMotion ? "" : " scale(1.015)"}`;
      dragRows.forEach((item, index) => {
        if (item === row) return;
        let shift = 0;
        if (index > originalIndex && index <= pointerIndex) shift = dragRects[index - 1].top - dragRects[index].top;
        else if (index < originalIndex && index >= pointerIndex) shift = dragRects[index + 1].top - dragRects[index].top;
        item.style.transform = shift ? `translateY(${shift}px)` : "";
      });
      live.textContent = `${input.value.trim() || color.label} bucket, position ${pointerIndex + 1} of ${colors.length}.`;
    };
    const schedulePaint = () => { if (dragFrame === undefined) dragFrame = requestAnimationFrame(paintDrag); };
    const autoScroll = () => {
      if (pointerId === undefined || !scrollport) return;
      const rect = scrollport.getBoundingClientRect();
      const velocity = edgeScrollVelocity(dragClientY, rect.top, rect.bottom, Math.min(56, rect.height / 4), 12);
      if (velocity) { scrollport.scrollTop += velocity; schedulePaint(); }
      autoScrollFrame = requestAnimationFrame(autoScroll);
    };
    const cancelDrag = () => {
      if (pointerId === undefined) return;
      pointerId = undefined;
      clearDragStyles();
      live.textContent = "Reordering cancelled.";
    };
    handle.addEventListener("pointerdown", event => {
      if (event.button !== 0 || pointerId !== undefined) return;
      finishSettling();
      if (!handle.isConnected || handle.disabled) return;
      pointerId = event.pointerId;
      reducedMotion = prefersReducedReorderMotion();
      originalOrder = [...getSnapshot().bucketOrder];
      pointerIndex = originalOrder.indexOf(color.id);
      dragStartY = dragClientY = event.clientY;
      dragRows = Array.from(container.querySelectorAll<HTMLElement>(".settingsBucketNameRow"));
      dragRects = dragRows.map(item => item.getBoundingClientRect());
      scrollport = Array.from(container.parentElement ? [container.parentElement, ...Array.from(container.parentElement.closest(".settingsContent") ? [container.parentElement.closest(".settingsContent")!] : [])] : [])
        .find((item): item is HTMLElement => item instanceof HTMLElement && item.scrollHeight > item.clientHeight) || scrollFallback;
      dragScrollTop = scrollport.scrollTop;
      handle.setPointerCapture(event.pointerId);
      row.classList.add("isDragging");
      container.classList.add("isReordering");
      autoScrollFrame = requestAnimationFrame(autoScroll);
      event.preventDefault();
    });
    handle.addEventListener("pointermove", event => {
      if (event.pointerId !== pointerId) return;
      dragClientY = event.clientY;
      schedulePaint();
      event.preventDefault();
    });
    handle.addEventListener("pointerup", event => {
      if (event.pointerId !== pointerId) return;
      pointerId = undefined;
      clearDragFrames();
      const originalIndex = dragRows.indexOf(row);
      row.classList.remove("isDragging");
      row.classList.add("isSettling");
      row.style.transform = `translateY(${dragRects[pointerIndex].top - dragRects[originalIndex].top}px)`;
      try { handle.releasePointerCapture(event.pointerId); } catch { /* capture may already be gone */ }
      const next = [...originalOrder];
      next.splice(next.indexOf(color.id), 1);
      next.splice(pointerIndex, 0, color.id);
      live.textContent = `${input.value.trim() || color.label} bucket dropped.`;
      const delay = reducedMotion ? 0 : 180;
      void commitOrder(next, originalOrder, color.id, delay);
      const finish = () => {
        if (pendingSettle !== finish) return;
        window.clearTimeout(timer);
        pendingSettle = undefined;
        clearDragStyles();
      };
      const timer = window.setTimeout(finish, delay);
      pendingSettle = finish;
    });
    handle.addEventListener("pointercancel", cancelDrag);
    handle.addEventListener("lostpointercapture", () => { if (pointerId !== undefined) cancelDrag(); });
    handle.addEventListener("keydown", event => {
      if (event.key === " " || event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        if (!keyboardGrabbed) {
          finishSettling();
          if (!handle.isConnected || handle.disabled) return;
          keyboardGrabbed = true;
          originalOrder = [...getSnapshot().bucketOrder];
          row.classList.add("isDragging");
          handle.setAttribute("aria-pressed", "true");
          live.textContent = `${input.value.trim() || color.label} bucket picked up.`;
        } else {
          keyboardGrabbed = false;
          row.classList.remove("isDragging");
          handle.removeAttribute("aria-pressed");
          live.textContent = `${input.value.trim() || color.label} bucket dropped.`;
          void commitOrder(orderFromRows(), originalOrder, color.id);
        }
      } else if (keyboardGrabbed && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
        event.preventDefault();
        event.stopPropagation();
        const sibling = event.key === "ArrowUp" ? row.previousElementSibling : row.nextElementSibling;
        if (sibling?.classList.contains("settingsBucketNameRow")) {
          if (event.key === "ArrowUp") container.insertBefore(row, sibling);
          else container.insertBefore(sibling, row);
          handle.focus({ preventScroll: true });
          announcePosition();
        } else live.textContent = "Already at the boundary.";
      } else if (keyboardGrabbed && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        keyboardGrabbed = false;
        row.classList.remove("isDragging"); handle.removeAttribute("aria-pressed");
        live.textContent = "Reordering cancelled.";
        render();
      }
    });
    row.addEventListener("focusout", () => queueMicrotask(() => {
      if (keyboardGrabbed && document.activeElement !== handle) {
        keyboardGrabbed = false; row.classList.remove("isDragging"); handle.removeAttribute("aria-pressed");
      }
      render();
    }));
    row.append(handle, swatch, copy, input);
    container.append(row);
  }

  function render() {
    const snapshot = getSnapshot();
    const colors = orderedSessionMarkerColors(snapshot.bucketOrder);
    if (reconcileBucketRows(snapshot, colors)) return;
    container.replaceChildren();
    const instructions = document.createElement("p");
    instructions.className = "settingsBucketOrderInstructions";
    instructions.textContent = "Drag the grip to reorder. Keyboard: Space to pick up, arrow keys to move, Space to drop, Escape to cancel.";
    const live = document.createElement("span");
    live.className = "srOnly";
    live.setAttribute("aria-live", "polite");
    live.setAttribute("aria-atomic", "true");
    container.append(instructions, live);
    colors.forEach(color => buildBucketRow(color, snapshot, colors, instructions, live));
  }

  return { render, finishSettling };
}
