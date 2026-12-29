/*
 * Window Controls Overlay: an installed desktop Chromium app that draws into
 * its own title bar. The window buttons (macOS traffic lights on the left,
 * Chrome's app menu and overlay toggle on the right, caption buttons on
 * Windows) float over the top corners of the page, so the page has to keep
 * those corners clear and say which parts of the top strip drag the window.
 */

type TitlebarOverlay = EventTarget & {
  readonly visible: boolean;
  getTitlebarAreaRect(): DOMRect;
};

export type TitlebarInsets = { left: number; right: number; height: number };

const CLASS_NAME = "windowControlsOverlay";
const PROPERTIES = ["--wco-inset-left", "--wco-inset-right", "--wco-height"] as const;

/**
 * The page-relative size of each covered corner. `getTitlebarAreaRect` gives
 * the free strip between the window buttons; the corners are what is left of
 * the viewport on either side of it.
 */
export function titlebarInsets(rect: Pick<DOMRect, "x" | "width" | "height">, viewportWidth: number): TitlebarInsets | undefined {
  if (!(rect.height > 0) || !(rect.width > 0)) return undefined;
  const left = Math.max(0, Math.round(rect.x));
  const right = Math.max(0, Math.round(viewportWidth - rect.x - rect.width));
  return { left, right, height: Math.round(rect.height) };
}

function overlayOf(win: Window): TitlebarOverlay | undefined {
  const overlay = (win.navigator as Navigator & { windowControlsOverlay?: TitlebarOverlay }).windowControlsOverlay;
  return overlay && typeof overlay.getTitlebarAreaRect === "function" ? overlay : undefined;
}

/**
 * Publishes the covered corners as CSS custom properties on the root element
 * and marks it with `windowControlsOverlay` while the overlay is on. The user
 * can switch the overlay off and on from the window, so this follows
 * `geometrychange` rather than reading the state once.
 *
 * The browser paints the corners under the window buttons in the page's theme
 * colour. While the overlay is on, the theme colour is the title bar's own
 * colour, so the strip is one surface; otherwise it is what the page declares,
 * which a browser tab, a phone and a window with a normal title bar still use.
 */
export function initWindowControlsOverlay(win: Window = window, onChange?: () => void): () => void {
  const overlay = overlayOf(win);
  if (!overlay) return () => {};
  const root = win.document.documentElement;
  const themeColour = win.document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const declaredThemeColour = themeColour?.content;
  const sync = () => {
    const insets = overlay.visible ? titlebarInsets(overlay.getTitlebarAreaRect(), win.innerWidth) : undefined;
    root.classList.toggle(CLASS_NAME, Boolean(insets));
    if (!insets) for (const property of PROPERTIES) root.style.removeProperty(property);
    else {
      root.style.setProperty("--wco-inset-left", `${insets.left}px`);
      root.style.setProperty("--wco-inset-right", `${insets.right}px`);
      root.style.setProperty("--wco-height", `${insets.height}px`);
    }
    if (themeColour && declaredThemeColour !== undefined) {
      // The colour the title bar is painted with; there is none until the stylesheet has loaded.
      const colour = insets ? win.getComputedStyle(root).getPropertyValue("--title-bar-colour").trim() : "";
      themeColour.content = colour || declaredThemeColour;
    }
    onChange?.();
  };
  sync();
  // There is no colour to read until the stylesheet has loaded, and a page brought
  // back from the back-forward cache may have missed a switch of the overlay.
  win.addEventListener("pageshow", sync);
  overlay.addEventListener("geometrychange", sync);
  // geometrychange is debounced by the browser; resize keeps the right inset
  // exact while the window is being dragged wider or narrower.
  win.addEventListener("resize", sync);
  return () => {
    overlay.removeEventListener("geometrychange", sync);
    win.removeEventListener("resize", sync);
    win.removeEventListener("pageshow", sync);
  };
}

/* ---------------------------------------------------------------------------
 * Command palette from the title bar. An extension can put a search field in
 * the title bar row (slot "title-bar", effect "open-command-palette"). While
 * one is there, Ctrl/Cmd+K or a click opens the palette in the field's place
 * instead of in the middle of the window.
 */

type PalettePlacement = { top: number; left: number; width: number; height: number };

/** The palette's preferred width when it opens from the title bar. */
const PALETTE_WIDTH = 600;
/** Narrower than this between the window buttons, the palette opens under the bar. */
const MIN_INLINE_WIDTH = 360;
const EDGE = 8;

/**
 * Where the palette opens from a title bar field. It takes the field's place
 * and widens about its centre, staying clear of the window buttons. When that
 * leaves too little room, it opens just under the title bar instead.
 */
export function commandBarPaletteRect(
  field: Pick<DOMRect, "top" | "left" | "width" | "height">,
  viewportWidth: number,
  insets: Pick<TitlebarInsets, "left" | "right" | "height">,
): PalettePlacement {
  const minLeft = insets.left + EDGE;
  const maxRight = viewportWidth - insets.right - EDGE;
  if (maxRight - minLeft >= MIN_INLINE_WIDTH) {
    const width = Math.min(Math.max(field.width, PALETTE_WIDTH), maxRight - minLeft);
    const centre = field.left + field.width / 2;
    const left = Math.min(Math.max(centre - width / 2, minLeft), maxRight - width);
    return { top: field.top, left, width, height: field.height };
  }
  const width = Math.min(PALETTE_WIDTH, viewportWidth - 2 * EDGE);
  return { top: insets.height + 4, left: (viewportWidth - width) / 2, width, height: 32 };
}

function currentInsets(win: Window): TitlebarInsets | undefined {
  const root = win.document.documentElement;
  if (!root.classList.contains(CLASS_NAME)) return undefined;
  const style = win.getComputedStyle(root);
  const read = (name: string) => Number.parseFloat(style.getPropertyValue(name)) || 0;
  return { left: read("--wco-inset-left"), right: read("--wco-inset-right"), height: read("--wco-height") };
}

/**
 * A placement while a title bar field that opens the palette is on screen;
 * otherwise undefined, and the palette centres. `reposition` skips the
 * is-it-covered check, because the open palette is what covers the field then.
 */
export function commandBarPlacement(field: HTMLElement | null, reposition = false, win: Window = window): PalettePlacement | undefined {
  const insets = currentInsets(win);
  if (!insets || !field) return undefined;
  const box = field.getBoundingClientRect();
  if (!box.width || !box.height) return undefined;
  if (!reposition) {
    const hit = win.document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    if (!hit || !field.contains(hit)) return undefined;
  }
  return commandBarPaletteRect(box, win.innerWidth, insets);
}
