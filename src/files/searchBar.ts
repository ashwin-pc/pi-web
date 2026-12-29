import { el, iconButton, shape } from "./dom.js";

export type SearchBar = { active(): boolean; close(): void };

/** The search field that takes the place of the switches above the list. */
export function createSearchBar(options: {
  bar: HTMLElement;
  button: HTMLButtonElement;
  placeholder: () => string;
  onChange: (value: string) => void;
  /** Enter. */
  onSubmit: (value: string) => void;
  /** Arrow down: go from the field to what it found. */
  onLeave: () => void;
  onToggle: () => void;
}): SearchBar {
  const { bar, button, placeholder, onChange, onSubmit, onLeave, onToggle } = options;
  const input = el("input", "filesSearch");
  input.type = "search";
  input.autocomplete = "off";
  input.spellcheck = false;
  const row = el("div", "filesSearchRow", shape("search"), input, iconButton("close", "Close search", () => { close(); button.focus(); }));
  row.hidden = true;
  bar.prepend(row);
  let active = false;

  function show(next: boolean) {
    active = next;
    row.hidden = !next;
    button.setAttribute("aria-pressed", String(next));
  }
  function open() {
    show(true);
    input.placeholder = placeholder();
    input.setAttribute("aria-label", input.placeholder);
    onToggle();
    input.focus();
  }
  function close() {
    if (!active) return;
    show(false);
    input.value = "";
    onChange("");
    onToggle();
  }
  input.addEventListener("input", () => onChange(input.value.trim()));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.stopPropagation(); close(); button.focus(); }
    else if (event.key === "Enter") onSubmit(input.value.trim());
    else if (event.key === "ArrowDown") onLeave();
    else return;
    event.preventDefault();
  });
  button.append(shape("search"));
  button.addEventListener("click", () => { if (active) { close(); button.focus(); } else open(); });
  return { active: () => active, close };
}
