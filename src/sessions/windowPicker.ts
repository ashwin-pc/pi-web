import { iconElement, type IconName } from "../app/icons.js";
import { safeAreaBounds } from "../app/safeArea.js";

export type WindowChoice = { id: string; name: string; icon: IconName; count?: number };

type WindowPickerOptions = {
  /** The control the list hangs from. Focus returns to it when a window is chosen or the list is dismissed with Escape. */
  anchor: HTMLElement;
  /** What choosing does, for example "Move to window". It names the list. */
  label: string;
  choices: WindowChoice[];
  selected?: string;
  /** Which edge of the anchor the list lines up with. */
  align?: "start" | "end";
  /** The anchor opens this list directly, so pressing it again closes the list instead of reopening it. */
  toggle?: boolean;
  onPick: (id: string) => void;
};

/** From this many windows on, a field above the list narrows it by name. Fewer are all in view at once. */
const findFrom = 9;
/** Distances in pixels: from the screen edge, from the anchor, the tallest the list gets, and the least height worth opening into. */
const margin = 8, gap = 4, tallest = 348, comfortable = 208;

let closeOpen: (() => void) | undefined;
/** The anchor whose own press just closed its list. The click that follows must not open it again. */
let dismissedBy: HTMLElement | undefined;

export const closeWindowPicker = () => closeOpen?.();

/**
 * One list of every window, for moving a session, filtering by window, or going to a window.
 * It stays one line per window and scrolls, so it reads the same with three windows or thirty.
 */
export function openWindowPicker({ anchor, label, choices, selected, align = "start", toggle = false, onPick }: WindowPickerOptions) {
  closeOpen?.();
  const again = toggle && dismissedBy === anchor; dismissedBy = undefined;
  if (again) return;

  const picker = document.createElement("div"); picker.className = "windowPicker"; picker.setAttribute("role", "dialog"); picker.setAttribute("aria-label", label);
  const list = document.createElement("div"); list.className = "windowPickerList"; list.setAttribute("role", "listbox"); list.setAttribute("aria-label", label);
  const empty = document.createElement("div"); empty.className = "windowPickerEmpty"; empty.textContent = "No window matches"; empty.hidden = true;
  const options = choices.map(choice => {
    const option = document.createElement("button"); option.type = "button"; option.className = "windowPickerOption"; option.dataset.window = choice.id; option.title = choice.name;
    option.setAttribute("role", "option"); option.setAttribute("aria-selected", String(choice.id === selected));
    const icon = iconElement(choice.icon); icon.setAttribute("data-window-icon", choice.icon);
    const name = document.createElement("span"); name.className = "windowPickerName"; name.textContent = choice.name; option.append(icon, name);
    if (choice.count) { const count = document.createElement("span"); count.className = "windowPickerCount"; count.setAttribute("aria-hidden", "true"); count.textContent = String(choice.count); option.append(count); }
    if (choice.id === selected) { const check = iconElement("check"); check.classList.add("windowPickerCheck"); option.append(check); }
    // Focus goes back to the anchor first, so the keyboard keeps its place when the choice changes nothing around it.
    option.addEventListener("click", () => { close(true); onPick(choice.id); });
    return option;
  });
  list.append(...options);
  // A fade at the bottom edge says that more windows follow below.
  const cue = () => picker.classList.toggle("more", list.scrollTop + list.clientHeight < list.scrollHeight - 1);
  list.addEventListener("scroll", cue, { passive: true });

  let find: HTMLInputElement | undefined;
  if (choices.length >= findFrom) {
    const field = find = document.createElement("input"); field.type = "search"; field.className = "windowPickerFind"; field.placeholder = "Find a window"; field.setAttribute("aria-label", "Find a window"); field.autocomplete = "off"; field.enterKeyHint = "go";
    field.addEventListener("input", () => {
      const query = field.value.trim().toLocaleLowerCase();
      options.forEach((option, index) => { option.hidden = !choices[index].name.toLocaleLowerCase().includes(query); });
      empty.hidden = options.some(option => !option.hidden); cue();
    });
    picker.append(field);
  }
  picker.append(list, empty);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); close(true); return; }
    if (!picker.contains(document.activeElement)) return;
    const shown = options.filter(option => !option.hidden); const at = shown.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Enter" && at < 0) { event.preventDefault(); shown[0]?.click(); return; }
    const next = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 : at < 0 ? undefined : event.key === "Home" ? 0 : event.key === "End" ? shown.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    // Above the first window is the field, when there is one; otherwise the list wraps around.
    if (next < 0 && find) find.focus(); else shown[(next + shown.length) % shown.length]?.focus();
  };
  const onPointerDown = (event: PointerEvent) => {
    const target = event.target as Node | null;
    if (target && picker.contains(target)) return;
    if (toggle && target && anchor.contains(target)) {
      dismissedBy = anchor;
      // A click is dispatched right after its pointerup, so this forgets the press only once that click has passed.
      const forget = () => { window.setTimeout(() => { dismissedBy = undefined; }, 0); };
      document.addEventListener("pointerup", forget, { once: true, capture: true }); document.addEventListener("pointercancel", forget, { once: true, capture: true });
    }
    close();
  };
  const onFocusOut = (event: FocusEvent) => { if (event.relatedTarget instanceof Node && !picker.contains(event.relatedTarget)) close(); };
  const onResize = () => close();
  function close(refocus = false) {
    window.removeEventListener("keydown", onKeyDown, true); document.removeEventListener("pointerdown", onPointerDown, true); window.removeEventListener("resize", onResize);
    picker.removeEventListener("focusout", onFocusOut); picker.remove();
    if (closeOpen === close) closeOpen = undefined;
    if (refocus && anchor.isConnected) anchor.focus({ preventScroll: true });
  }
  closeOpen = close;

  document.body.append(picker);
  // Open towards the side with more room. Where that side holds only a few lines, such as on a phone held sideways,
  // the list takes the height it needs and lies over its anchor. Either way it stays on the screen and scrolls inside itself.
  const rect = anchor.getBoundingClientRect();
  // The app's top edge, not the window's: nothing may open over what sits above the app.
  const bounds = safeAreaBounds(margin);
  const top = bounds.top;
  const below = bounds.bottom - rect.bottom - gap, above = rect.top - top - gap;
  const want = Math.min(picker.scrollHeight, tallest, bounds.bottom - top);
  const up = below < want && above > below; const room = up ? above : below;
  const height = room >= Math.min(want, comfortable) ? Math.min(want, room) : want;
  picker.style.maxHeight = `${height}px`;
  picker.style.maxWidth = `${Math.max(0, bounds.right - bounds.left)}px`;
  const width = picker.offsetWidth;
  picker.style.left = `${Math.max(bounds.left, Math.min(bounds.right - width, align === "end" ? rect.right - width : rect.left))}px`;
  // Hanging from its bottom edge keeps a list that opens upwards against its anchor while it is narrowed.
  if (up) picker.style.bottom = `${window.innerHeight - Math.max(rect.top - gap, top + height)}px`;
  else picker.style.top = `${Math.max(top, Math.min(rect.bottom + gap, bounds.bottom - height))}px`;

  window.addEventListener("keydown", onKeyDown, true); document.addEventListener("pointerdown", onPointerDown, true); window.addEventListener("resize", onResize);
  picker.addEventListener("focusout", onFocusOut);
  const current = options.find(option => option.getAttribute("aria-selected") === "true");
  current?.scrollIntoView({ block: "nearest" }); cue();
  // Typing narrows the list at once with a keyboard. On a touch screen the field waits for a tap, so no keyboard covers the list.
  if (find && window.matchMedia("(hover: hover) and (pointer: fine)").matches) find.focus({ preventScroll: true });
  else (current ?? options[0])?.focus({ preventScroll: true });
}
