import { afterEach, expect, it, vi } from "vitest";
import { initAppHeightSync } from "../src/app/elements.js";

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const keyboard = Object.assign(new EventTarget(), { overlaysContent: false, boundingRect: { height: 0 } });
  const win = new EventTarget();
  const style = { setProperty: vi.fn(), removeProperty: vi.fn() };
  const toggle = vi.fn();
  const doc = Object.assign(new EventTarget(), {
    activeElement: { id: "search" },
    documentElement: { classList: { toggle, add: vi.fn() }, style },
  });
  vi.stubGlobal("navigator", { virtualKeyboard: keyboard, maxTouchPoints: 5 });
  vi.stubGlobal("window", Object.assign(win, { top: win, innerWidth: 700, innerHeight: 800, clearTimeout, setTimeout }));
  vi.stubGlobal("document", doc);
  initAppHeightSync();
  const tap = () => {
    const event = new Event("click");
    Object.defineProperty(event, "target", { value: doc.activeElement });
    doc.dispatchEvent(event);
  };
  return { keyboard, doc, toggle, style, tap };
}

it("limits keyboard overlay to the chat prompt and restores resizing on blur", async () => {
  const { keyboard, doc, toggle } = setup();
  expect(keyboard.overlaysContent).toBe(false);
  doc.activeElement.id = "prompt";
  doc.dispatchEvent(new Event("focus"));
  expect(keyboard.overlaysContent).toBe(true);
  expect(toggle).toHaveBeenLastCalledWith("chatKeyboardOverlay", true);
  doc.activeElement.id = "";
  doc.dispatchEvent(new Event("focusout"));
  await Promise.resolve();
  expect(keyboard.overlaysContent).toBe(false);
  expect(toggle).toHaveBeenLastCalledWith("chatKeyboardOverlay", false);
});

it("anticipates repeat opens only for a measured viewport and defers to live geometry", () => {
  const { keyboard, doc, style, tap } = setup();
  doc.activeElement.id = "prompt";
  doc.dispatchEvent(new Event("focus"));
  style.setProperty.mockClear();
  tap();
  expect(style.setProperty).not.toHaveBeenCalled();
  const geometry = (height: number) => {
    keyboard.boundingRect.height = height;
    keyboard.dispatchEvent(new Event("geometrychange"));
  };
  geometry(330);
  geometry(0);
  tap();
  expect(style.setProperty).toHaveBeenCalledWith("--keyboard-preview", "330px");
  style.removeProperty.mockClear();
  geometry(350);
  expect(style.removeProperty).toHaveBeenCalledWith("--keyboard-preview");
  geometry(0);
  Object.assign(window, { innerWidth: 360 });
  tap();
  expect(style.setProperty).toHaveBeenCalledTimes(1);
});
