import { afterEach, expect, it, vi } from "vitest";
import { initChatKeyboardOverlay } from "../src/app/chatKeyboard.js";

afterEach(() => vi.unstubAllGlobals());

function setup(maxTouchPoints = 5) {
  const keyboard = { overlaysContent: false };
  const win = {};
  const classes = { toggle: vi.fn(), add: vi.fn() };
  const doc = Object.assign(new EventTarget(), {
    activeElement: { id: "search" },
    documentElement: { classList: classes },
  });
  vi.stubGlobal("navigator", { virtualKeyboard: keyboard, maxTouchPoints });
  vi.stubGlobal("window", Object.assign(win, { top: win }));
  vi.stubGlobal("document", doc);
  initChatKeyboardOverlay();
  const focus = (id: string) => {
    doc.dispatchEvent(new Event("focusout"));
    doc.activeElement.id = id;
    if (id) doc.dispatchEvent(new Event("focus"));
  };
  return { keyboard, classes, focus };
}

it("enables overlay only for the prompt across search, prompt and blur", async () => {
  const { keyboard, classes, focus } = setup();
  expect(keyboard.overlaysContent).toBe(false);
  focus("prompt");
  await Promise.resolve();
  expect(keyboard.overlaysContent).toBe(true);
  expect(classes.toggle).toHaveBeenLastCalledWith("chatKeyboardOverlay", true);
  focus("search");
  expect(keyboard.overlaysContent).toBe(false);
  focus("prompt");
  focus("");
  await Promise.resolve();
  expect(keyboard.overlaysContent).toBe(false);
  expect(classes.toggle).toHaveBeenLastCalledWith("chatKeyboardOverlay", false);
});

it("leaves non-touch browsers alone even when the API is present", () => {
  const { keyboard, classes, focus } = setup(0);
  focus("prompt");
  expect(keyboard.overlaysContent).toBe(false);
  expect(classes.add).not.toHaveBeenCalled();
});
