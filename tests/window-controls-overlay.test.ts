import { describe, expect, it } from "vitest";
import { commandBarPaletteRect, initWindowControlsOverlay, titlebarInsets } from "../src/app/windowControlsOverlay.js";

function fakeWindow(overlay: (EventTarget & { visible: boolean; getTitlebarAreaRect(): { x: number; width: number; height: number } }) | undefined, innerWidth = 1200) {
  const classes = new Set<string>();
  const style = new Map<string, string>();
  const win = new EventTarget() as EventTarget & { innerWidth: number; navigator: object; document: object; getComputedStyle(): { getPropertyValue(name: string): string } };
  // The page declares a theme colour; the stylesheet, once loaded, says what colour the title bar is.
  const themeColour = { content: "#1a1a1a" };
  const stylesheet = { titleBarColour: " #090909" };
  win.getComputedStyle = () => ({ getPropertyValue: name => name === "--title-bar-colour" ? stylesheet.titleBarColour : "" });
  win.innerWidth = innerWidth;
  win.navigator = overlay ? { windowControlsOverlay: overlay } : {};
  win.document = {
    documentElement: {
      classList: { toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name), on) },
      style: { setProperty: (name: string, value: string) => style.set(name, value), removeProperty: (name: string) => style.delete(name) },
    },
    querySelector: (selector: string) => selector === 'meta[name="theme-color"]' ? themeColour : null,
  };
  return { win: win as unknown as Window, classes, style, themeColour, stylesheet };
}

function fakeOverlay(rect: { x: number; width: number; height: number }) {
  const overlay = new EventTarget() as EventTarget & { visible: boolean; rect: typeof rect; getTitlebarAreaRect(): typeof rect };
  overlay.visible = true;
  overlay.rect = rect;
  overlay.getTitlebarAreaRect = () => overlay.rect;
  return overlay;
}

describe("window controls overlay", () => {
  it("turns the free title bar strip into the covered corners", () => {
    expect(titlebarInsets({ x: 85, width: 1015, height: 40 }, 1200)).toEqual({ left: 85, right: 100, height: 40 });
    // Windows: caption buttons on the right only.
    expect(titlebarInsets({ x: 0, width: 962, height: 33 }, 1200)).toEqual({ left: 0, right: 238, height: 33 });
    // The overlay is off or the window is in full screen.
    expect(titlebarInsets({ x: 0, width: 0, height: 0 }, 1200)).toBeUndefined();
  });

  it("publishes the insets while the overlay is on and clears them when it is switched off", () => {
    const overlay = fakeOverlay({ x: 85, width: 1015, height: 40 });
    const { win, classes, style } = fakeWindow(overlay);
    initWindowControlsOverlay(win);
    expect(classes.has("windowControlsOverlay")).toBe(true);
    expect(Object.fromEntries(style)).toEqual({ "--wco-inset-left": "85px", "--wco-inset-right": "100px", "--wco-height": "40px" });

    overlay.visible = false;
    overlay.dispatchEvent(new Event("geometrychange"));
    expect(classes.has("windowControlsOverlay")).toBe(false);
    expect(style.size).toBe(0);

    overlay.visible = true;
    overlay.rect = { x: 85, width: 615, height: 40 };
    (win as unknown as { innerWidth: number }).innerWidth = 800;
    win.dispatchEvent(new Event("resize"));
    expect(style.get("--wco-inset-right")).toBe("100px");
  });

  it("does nothing in browsers without the API", () => {
    const { win, classes, style, themeColour } = fakeWindow(undefined);
    initWindowControlsOverlay(win);
    expect(classes.size).toBe(0);
    expect(style.size).toBe(0);
    expect(themeColour.content).toBe("#1a1a1a");
  });

  it("gives the browser the title bar's colour for the corners it paints, only while the overlay is on", () => {
    const overlay = fakeOverlay({ x: 85, width: 1015, height: 40 });
    const { win, themeColour, stylesheet } = fakeWindow(overlay);
    initWindowControlsOverlay(win);
    expect(themeColour.content).toBe("#090909");

    // Switched off: the window has the browser's title bar again, in the colour the page declares.
    overlay.visible = false;
    overlay.dispatchEvent(new Event("geometrychange"));
    expect(themeColour.content).toBe("#1a1a1a");

    // Before the stylesheet has loaded there is no colour to read; the declared one stays until there is.
    stylesheet.titleBarColour = "";
    overlay.visible = true;
    overlay.dispatchEvent(new Event("geometrychange"));
    expect(themeColour.content).toBe("#1a1a1a");
    stylesheet.titleBarColour = " #090909";
    win.dispatchEvent(new Event("pageshow"));
    expect(themeColour.content).toBe("#090909");
  });

  it("opens the palette in the command bar's place, widened about its centre and clear of the window buttons", () => {
    const mac = { left: 85, right: 100, height: 40 };
    // Room to spare: 600px wide, centred on the bar, on the bar's own row.
    expect(commandBarPaletteRect({ top: 7, left: 540, width: 360, height: 26 }, 1440, mac)).toEqual({ top: 7, left: 420, width: 600, height: 26 });
    // A bar near the right edge: the palette slides left to stay off Chrome's menu.
    expect(commandBarPaletteRect({ top: 7, left: 1100, width: 200, height: 26 }, 1440, mac)).toEqual({ top: 7, left: 732, width: 600, height: 26 });
    // A narrower window: as wide as the free strip between the buttons.
    expect(commandBarPaletteRect({ top: 7, left: 300, width: 28, height: 26 }, 600, mac)).toEqual({ top: 7, left: 93, width: 399, height: 26 });
    // Too little room between the buttons: it opens under the title bar instead.
    expect(commandBarPaletteRect({ top: 7, left: 200, width: 28, height: 26 }, 500, mac)).toEqual({ top: 44, left: 8, width: 484, height: 32 });
  });
});
