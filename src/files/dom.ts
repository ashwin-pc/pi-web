/** Icons of the Files panel that the shared icon set does not have. */
const shapes = {
  folder: '<path d="M3 6h6l2 2h10v10H3z"/>',
  file: '<path d="M6 2h8l4 4v16H6z"/><path d="M14 2v5h5"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 17 5-5 4 4 3-3 4 4"/>',
  html: '<path d="m8 8-4 4 4 4m8-8 4 4-4 4"/>',
  markdown: '<path d="M6 2h8l4 4v16H6z"/><path d="M9 11h6M9 15h6"/>',
  video: '<path d="m8 5 11 7-11 7z"/>',
  audio: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  pdf: '<path d="M6 2h8l4 4v16H6z"/><path d="M9 12h6v5H9z"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  up: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  home: '<path d="m3 11 9-8 9 8M5 10v10h14V10"/>',
  place: '<path d="M12 21c5-6 7-9 7-12a7 7 0 0 0-14 0c0 3 2 6 7 12z"/><circle cx="12" cy="9" r="2"/>',
  message: '<path d="M4 5h16v11H11l-5 4v-4H4z"/>',
  branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 7v10M18 10c0 5-12 3-12 7"/>',
  grid: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>',
  columns: '<path d="M3 5h18v14H3zM9 5v14M15 5v14"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m16 16 5 5"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2 6"/><path d="M20 5v6h-6"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  open: '<path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/>',
  download: '<path d="M12 4v11m-5-5 5 5 5-5M4 20h16"/>',
  wrap: '<path d="M4 6h16M4 12h13a3 3 0 0 1 0 6h-4m2-2-2 2 2 2M4 18h5"/>',
} as const;
export type ShapeName = keyof typeof shapes;

export function shape(name: ShapeName, className = "") {
  const holder = document.createElement("template");
  holder.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true" class="filesIcon${className ? ` ${className}` : ""}">${shapes[name]}</svg>`;
  return holder.content.firstElementChild as SVGSVGElement;
}

type Child = Node | string | false | null | undefined;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (element instanceof HTMLButtonElement) element.type = "button";
  element.append(...children.filter((child): child is Node | string => Boolean(child)));
  return element;
}

export function iconButton(icon: ShapeName, label: string, onClick: (event: MouseEvent) => void, className = "filesIconButton") {
  const button = el("button", className, shape(icon));
  button.title = label;
  button.setAttribute("aria-label", label);
  button.addEventListener("click", onClick);
  return button;
}

/** One quiet line in place of a list: loading, empty, or what went wrong. */
export function listState(kind: "loading" | "empty" | "error", title: string, detail = "") {
  const state = el("div", `filesState filesState--${kind}`, kind === "loading" && el("span", "filesSpinner"), el("strong", "", title), detail && el("span", "", detail));
  state.setAttribute("role", kind === "error" ? "alert" : "status");
  return state;
}
