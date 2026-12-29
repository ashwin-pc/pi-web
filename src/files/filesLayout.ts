import { attachResizeHandle } from "../layout/resizeHandle.js";
import { stored, store } from "./storage.js";

const listWidthKey = "pi-web.files.tree-width";
const columnsWidthKey = "pi-web.files.columns-width";
const listHiddenKey = "pi-web.files.list-hidden";
/** Below this width the list and the viewer take turns. */
const splitWidth = 640;
/** The switch between the views has to fit. */
const minListWidth = 200;
/** Room for the way a file is shown, in three modes and with unsaved changes. The style sheet has the same number. */
const minViewerWidth = 340;
/** Everything about a file fits in one row from `roomy` on. Below `narrow` it needs two. */
const viewerWidths = { roomy: 520, narrow: 455 };

export type FilesLayout = {
  /** The list and the viewer take turns, as on a phone. */
  stacked(): boolean;
  measure(): void;
  listHidden(): boolean;
  setListHidden(hidden: boolean): void;
};

/** How the panel divides its room between the list and the file. */
export function createFilesLayout(options: {
  panel: HTMLElement;
  explorer: HTMLElement;
  divider: HTMLElement;
  viewer: HTMLElement;
  /** In a wide panel it hides and shows the list. On a small screen it goes to the list. */
  toggle: HTMLButtonElement;
  onShowList: () => void;
  onChange: () => void;
}): FilesLayout {
  const { panel, explorer, divider, viewer, toggle, onShowList, onChange } = options;
  const stacked = () => panel.dataset.filesLayout === "stacked";
  const listHidden = () => panel.classList.contains("filesPanel--listHidden");

  function describeToggle() {
    toggle.title = stacked() || listHidden() ? "Show the list" : "Hide the list";
    toggle.setAttribute("aria-label", toggle.title);
    if (stacked()) toggle.removeAttribute("aria-expanded"); else toggle.setAttribute("aria-expanded", String(!listHidden()));
  }
  function setListHidden(hidden: boolean) {
    if (hidden === listHidden()) return;
    panel.classList.toggle("filesPanel--listHidden", hidden);
    describeToggle();
    store(listHiddenKey, hidden ? "yes" : "no");
    onChange();
  }
  function measure() {
    const width = panel.clientWidth;
    if (!width) return;
    const next = width < splitWidth ? "stacked" : "split";
    if (panel.dataset.filesLayout !== next) {
      panel.dataset.filesLayout = next;
      describeToggle();
      onChange();
    }
    measureViewer();
  }
  function measureViewer() {
    const width = viewer.clientWidth;
    panel.dataset.filesViewer = stacked() || width && width < viewerWidths.narrow ? "narrow" : width && width < viewerWidths.roomy ? "medium" : "roomy";
  }

  // Columns need more room than a tree, so they have their own width.
  const widthOf = () => panel.hasAttribute("data-files-columns") ? { property: "--files-columns-width", key: columnsWidthKey } : { property: "--files-tree-width", key: listWidthKey };
  for (const [property, key] of [["--files-tree-width", listWidthKey], ["--files-columns-width", columnsWidthKey]] as const) {
    const width = Number(stored(key));
    if (width >= minListWidth && width <= 1_600) panel.style.setProperty(property, `${width}px`);
  }
  function setWidth(wanted: number) {
    const width = Math.round(Math.max(minListWidth, Math.min(panel.clientWidth - minViewerWidth, wanted)));
    panel.style.setProperty(widthOf().property, `${width}px`);
    return width;
  }
  attachResizeHandle(divider, {
    start: () => {
      if (stacked()) return undefined;
      let width: number | undefined;
      let hide = false;
      return {
        move(event) {
          const wanted = event.clientX - panel.getBoundingClientRect().left;
          hide = wanted < minListWidth / 2;
          if (hide) return "Hide list";
          width = setWidth(wanted);
          return `${width}px`;
        },
        // The divider goes away together with the list, so that waits until it is let go.
        end() { if (hide) setListHidden(true); else if (width) store(widthOf().key, String(width)); },
      };
    },
    nudge: (direction, large) => store(widthOf().key, String(setWidth(explorer.getBoundingClientRect().width + direction * (large ? 64 : 16)))),
  });
  toggle.addEventListener("click", () => { if (stacked()) onShowList(); else setListHidden(!listHidden()); });

  panel.dataset.filesLayout = "split";
  panel.classList.toggle("filesPanel--listHidden", stored(listHiddenKey) === "yes");
  describeToggle();
  new ResizeObserver(measure).observe(panel);
  new ResizeObserver(measureViewer).observe(viewer);
  return { stacked, measure, listHidden, setListHidden };
}
