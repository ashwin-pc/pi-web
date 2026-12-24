import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { blurActiveEditableOnMobile, focusIfKeyboardFriendly, isEditableElement } from "../src/app/focus.js";

class MockHTMLElement {
  focusCalls = 0;
  blurCalls = 0;
  isContentEditable = false;

  focus() {
    this.focusCalls += 1;
  }

  blur() {
    this.blurCalls += 1;
  }
}

class MockInputElement extends MockHTMLElement {
  constructor(public type = "text") {
    super();
  }
}
class MockTextAreaElement extends MockHTMLElement {}
class MockSelectElement extends MockHTMLElement {}

function installDomGlobals(options: { touch?: boolean; activeElement?: unknown } = {}) {
  const touch = Boolean(options.touch);
  const windowMock: Record<string, unknown> = {
    matchMedia: vi.fn(() => ({ matches: touch })),
  };
  if (touch) windowMock.ontouchstart = vi.fn();

  vi.stubGlobal("window", windowMock);
  vi.stubGlobal("navigator", { maxTouchPoints: touch ? 1 : 0 });
  vi.stubGlobal("document", { activeElement: options.activeElement ?? null });
  vi.stubGlobal("HTMLElement", MockHTMLElement);
  vi.stubGlobal("HTMLInputElement", MockInputElement);
  vi.stubGlobal("HTMLTextAreaElement", MockTextAreaElement);
  vi.stubGlobal("HTMLSelectElement", MockSelectElement);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mobile focus helpers", () => {
  it("allows programmatic text input focus on desktop", () => {
    installDomGlobals();
    const input = new MockInputElement();

    expect(focusIfKeyboardFriendly(input as unknown as HTMLElement)).toBe(true);
    expect(input.focusCalls).toBe(1);
  });

  it("skips programmatic text input focus on touch devices", () => {
    installDomGlobals({ touch: true });
    const input = new MockInputElement();

    expect(focusIfKeyboardFriendly(input as unknown as HTMLElement)).toBe(false);
    expect(input.focusCalls).toBe(0);
  });

  it("blurs an active editable field on touch devices", () => {
    const input = new MockInputElement();
    installDomGlobals({ touch: true, activeElement: input });

    expect(blurActiveEditableOnMobile()).toBe(true);
    expect(input.blurCalls).toBe(1);
  });

  it("leaves non-editable active elements alone on touch devices", () => {
    const button = new MockHTMLElement();
    installDomGlobals({ touch: true, activeElement: button });

    expect(blurActiveEditableOnMobile()).toBe(false);
    expect(button.blurCalls).toBe(0);
  });

  it("does not classify file inputs as keyboard editables", () => {
    installDomGlobals({ touch: true });
    const fileInput = new MockInputElement("file");

    expect(isEditableElement(fileInput as unknown as Element)).toBe(false);
    expect(focusIfKeyboardFriendly(fileInput as unknown as HTMLElement)).toBe(true);
    expect(fileInput.focusCalls).toBe(1);
  });
});

describe("mobile focus wiring", () => {
  it("keeps command refocus mobile-safe while preserving explicit editor focus", () => {
    const composer = readFileSync(new URL("../src/composer/composer.ts", import.meta.url), "utf8");
    const commands = composer.slice(composer.indexOf('if (rawMessage.startsWith("!")'), composer.indexOf("const clearedPromptRevision"));

    expect(composer).toContain("function settlePromptFocusAfterSubmit()");
    expect(commands.match(/settlePromptFocusAfterSubmit\(\);/g) || []).toHaveLength(2);
    expect(composer).toContain("function setPromptText(text: string)");
    expect(composer).toContain("    elements.promptEl.focus();\n  }\n\n  function slashCommandName");
  });

  it("collapses accepted touch prompts but refocuses desktop without changing failed drafts", () => {
    const composer = readFileSync(new URL("../src/composer/composer.ts", import.meta.url), "utf8");
    const dispatch = composer.indexOf('const res = await fetch(editing ? "/api/prompt/edit" : "/api/prompt"');
    expect(dispatch).toBeGreaterThan(-1);
    const promptSend = composer.slice(dispatch, composer.indexOf('elements.promptEl.addEventListener("keydown"'));
    const [accepted, failed] = promptSend.split("} catch (error) {");

    // Runtime coverage lives in composer-send-collapse.spec.ts; this wiring
    // guard keeps responsive success behavior out of the failure path.
    expect(accepted).toContain("if (!res.ok) {");
    expect(accepted).toContain("const text = await res.text();");
    expect(accepted).toContain("const publicError = editing ? await responseErrorMessage(res.clone()) : undefined;");
    expect(accepted).toContain("throw new Error(publicError ?? text);");
    expect(accepted.indexOf("throw new Error(publicError ?? text);")).toBeLessThan(accepted.indexOf("promptRevision === clearedPromptRevision"));
    expect(accepted).toContain("promptRevision === clearedPromptRevision");
    expect(accepted).toContain("setEditorExpanded(false);");
    expect(accepted).toContain("active.blur();");
    expect(accepted).toContain("applyCompactInactive(true);");
    expect(failed).toContain("elements.promptEl.value = rawMessage;");
    expect(failed).not.toContain(".blur()");
    expect(failed).not.toContain("setEditorExpanded(false)");
    expect(accepted).toContain("if (shouldAvoidProgrammaticKeyboardFocus()) {");
    expect(accepted).toContain("} else {\n            settlePromptFocusAfterSubmit();");
    expect(promptSend).not.toContain(".focus(");
  });

  it("blurs mobile editables before opening panels and popovers", () => {
    const files = [
      "../src/sessions/sessionDrawer.ts",
      "../src/settings/settings.ts",
      "../src/models/modelSettings.ts",
      "../src/composer/contextMeter.ts",
      "../src/git/panel.ts",
      "../src/tree/conversationTree.ts",
    ];

    for (const file of files) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source, file).toContain("blurActiveEditableOnMobile");
    }
  });

  it("only auto-focuses conversation tree search on keyboard-friendly devices", () => {
    const tree = readFileSync(new URL("../src/tree/conversationTree.ts", import.meta.url), "utf8");

    expect(tree).toContain("focusIfKeyboardFriendly(search);");
    expect(tree).not.toContain("search.focus();");
  });
});
