import { sessionLaneIcons, type SessionLaneIcon } from "../../server/shared/sessionLanes.js";
import { iconElement } from "../app/icons.js";

const iconLabels: Record<SessionLaneIcon, string> = {
  "app-window": "Window", pin: "Pin", pause: "Pause", bookmark: "Bookmark", star: "Star", flag: "Flag", bell: "Bell", heart: "Heart",
  zap: "Bolt", rocket: "Rocket", brain: "Brain", "flask-conical": "Flask", code: "Code", "book-open": "Book", archive: "Archive", search: "Search",
  inbox: "Inbox", clock: "Clock", bug: "Bug", wrench: "Wrench", terminal: "Terminal", "git-branch": "Branch", "message-circle": "Chat", lightbulb: "Idea",
};
/** The icons are laid out in rows of this many, so Up and Down move by one row. */
const columns = 8;

type WindowEditorOptions = {
  name: string;
  /** The window's icon. Leave it out where no icon can be stored; then none is offered. */
  icon?: SessionLaneIcon;
  /** Returns what is wrong with a name, or nothing when it can be saved. */
  validate: (name: string) => string | undefined;
  onSave: (name: string, icon?: SessionLaneIcon) => void;
};

let closeOpen: (() => void) | undefined;

/**
 * The dialog that edits a window: its name and its icon.
 * The name field shows the chosen icon in front of the name, the way the window's tab will show them.
 */
export function openWindowEditor({ name, icon, validate, onSave }: WindowEditorOptions) {
  closeOpen?.();
  const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined;
  const backdrop = document.createElement("div"); backdrop.className = "sessionNoteEditorBackdrop";
  const form = document.createElement("form"); form.className = "sessionNoteEditor windowEditor"; form.setAttribute("role", "dialog"); form.setAttribute("aria-modal", "true"); form.setAttribute("aria-label", "Edit window");
  const title = document.createElement("div"); title.className = "windowEditorTitle"; title.textContent = "Edit window";
  const field = document.createElement("div"); field.className = "windowEditorName";
  const input = document.createElement("input"); input.className = "sessionNoteEditorInput single"; input.type = "text"; input.value = name; input.maxLength = 40; input.autocomplete = "off"; input.enterKeyHint = "done"; input.setAttribute("aria-label", "Window name");
  field.append(input); form.append(title, field);

  let chosen = icon;
  if (icon) {
    field.classList.add("has-icon");
    const head = document.createElement("div"); head.className = "windowEditorIconHead"; const caption = document.createElement("span"); caption.textContent = "Icon";
    const chosenName = document.createElement("span"); chosenName.className = "windowEditorIconName"; chosenName.setAttribute("aria-hidden", "true"); head.append(caption, chosenName);
    const group = document.createElement("div"); group.className = "windowIconChooser"; group.setAttribute("role", "radiogroup"); group.setAttribute("aria-label", "Icon");
    const choices = sessionLaneIcons.map(value => {
      const choice = document.createElement("button"); choice.type = "button"; choice.setAttribute("role", "radio"); choice.dataset.icon = value;
      choice.title = iconLabels[value]; choice.setAttribute("aria-label", iconLabels[value]); choice.append(iconElement(value));
      choice.addEventListener("click", () => select(value, false));
      return choice;
    });
    const select = (value: SessionLaneIcon, focus: boolean) => {
      chosen = value; chosenName.textContent = iconLabels[value];
      const preview = iconElement(value); preview.classList.add("windowEditorNameIcon"); field.querySelector(".windowEditorNameIcon")?.remove(); field.prepend(preview);
      for (const choice of choices) { const on = choice.dataset.icon === value; choice.setAttribute("aria-checked", String(on)); choice.tabIndex = on ? 0 : -1; if (on && focus) choice.focus(); }
    };
    group.addEventListener("keydown", event => {
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key];
      if (!step) return;
      event.preventDefault();
      const count = sessionLaneIcons.length, at = sessionLaneIcons.indexOf(chosen!);
      // Left and Right run through every icon and wrap. Up and Down stay in their column and stop at the first and last row.
      const next = Math.abs(step) === 1 ? (at + step + count) % count : at + step;
      if (next >= 0 && next < count) select(sessionLaneIcons[next], true);
    });
    group.append(...choices); select(icon, false); form.append(head, group);
  }

  const actions = document.createElement("div"); actions.className = "sessionNoteEditorActions";
  const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = "Cancel";
  const save = document.createElement("button"); save.type = "submit"; save.textContent = "Save"; actions.append(cancel, save); form.append(actions);
  backdrop.append(form); document.body.append(backdrop);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key !== "Tab") return;
    // Tab stays inside the dialog: it turns around at the name field and at Save.
    if (!form.contains(document.activeElement) || event.shiftKey && document.activeElement === input) { event.preventDefault(); (event.shiftKey ? save : input).focus(); }
    else if (!event.shiftKey && document.activeElement === save) { event.preventDefault(); input.focus(); }
  };
  function close() {
    document.removeEventListener("keydown", onKeyDown, true);
    backdrop.remove();
    if (closeOpen === close) closeOpen = undefined;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    else document.querySelector<HTMLElement>('.sessionLaneDrawer [role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
  }
  closeOpen = close;
  document.addEventListener("keydown", onKeyDown, true);
  cancel.addEventListener("click", close); backdrop.addEventListener("click", event => { if (event.target === backdrop) close(); });
  input.addEventListener("input", () => input.setCustomValidity(""));
  form.addEventListener("submit", event => {
    event.preventDefault();
    const value = input.value.trim(); const error = validate(value); input.setCustomValidity(error || "");
    if (error) { input.reportValidity(); return; }
    close(); onSave(value, chosen);
  });
  requestAnimationFrame(() => { if (backdrop.isConnected) { input.focus(); input.select(); input.scrollIntoView({ block: "nearest" }); } });
}
