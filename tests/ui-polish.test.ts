import { describe, expect, it } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { createContextMeter } from "../src/composer/contextMeter.js";
import { createModelSettings, modelSummaryParts, thinkingLevelFill } from "../src/models/modelSettings.js";
import type { AppElements } from "../src/app/elements.js";
import type { AppState } from "../src/app/types.js";

class MockElement {
  className = "";
  textContent = "";
  title = "";
  hidden = false;
  disabled = false;
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  style = { values: new Map<string, string>(), setProperty: (key: string, value: string) => this.style.values.set(key, value) };
  children: unknown[] = [];
  selectedOptions: Array<{ textContent?: string | null; dataset?: Record<string, string> }> = [];
  append(...nodes: unknown[]) {
    this.children.push(...nodes);
    this.textContent += nodes.map((node) => typeof node === "object" && node && "textContent" in node ? String(node.textContent || "") : String(node)).join("");
  }
  appendChild(node: unknown) { this.append(node); return node; }
  replaceChildren(...nodes: unknown[]) {
    this.children = [];
    this.textContent = "";
    this.append(...nodes);
  }
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  addEventListener() {}
}

globalThis.document = {
  createElement: () => new MockElement(),
  createElementNS: () => new MockElement(),
  createTextNode: (text: string) => ({ textContent: text }),
  addEventListener: () => undefined,
} as unknown as Document;

function mockContextMeter(compacting: boolean) {
  const contextMeterEl = new MockElement();
  const contextMeterLabelEl = new MockElement();
  const contextMeterPopoverEl = new MockElement();
  const controller = createContextMeter({
    elements: {
      contextMeterEl,
      contextMeterLabelEl,
      contextMeterPopoverEl,
    } as unknown as AppElements,
  });
  return { controller, contextMeterEl, contextMeterLabelEl, compacting };
}

describe("context meter compaction polish", () => {
  it("shows a compacting label and class while compaction is running", () => {
    const { controller, contextMeterEl, contextMeterLabelEl, compacting } = mockContextMeter(true);

    controller.update({ stats: { contextUsage: { tokens: 82_000, contextWindow: 100_000 } }, isCompacting: compacting });

    expect(contextMeterEl.className).toContain("compacting");
    expect(contextMeterEl.title).toBe("Compacting context…");
    expect(contextMeterEl.attributes.get("aria-label")).toBe("Compacting context…");
    expect(contextMeterLabelEl.textContent).toBe("compacting");
  });

  it("uses the normal ctx percentage label when not compacting", () => {
    const { controller, contextMeterEl, contextMeterLabelEl, compacting } = mockContextMeter(false);

    controller.update({ stats: { contextUsage: { tokens: 82_000, contextWindow: 100_000 } }, isCompacting: compacting });

    expect(contextMeterEl.className).toBe("contextMeter warning");
    expect(contextMeterLabelEl.textContent).toBe("ctx 82%");
  });
});

describe("model settings summary", () => {
  it("splits provider/model labels for the compact summary", () => {
    expect(modelSummaryParts("aws-bedrock/us.anthropic.claude-3-7-sonnet (Claude 3.7 Sonnet)")).toEqual({
      fullLabel: "aws-bedrock/us.anthropic.claude-3-7-sonnet (Claude 3.7 Sonnet)",
      model: "Claude 3.7 Sonnet",
      provider: "aws-bedrock",
      id: "us.anthropic.claude-3-7-sonnet",
      name: "Claude 3.7 Sonnet",
    });
    expect(modelSummaryParts("mock/model")).toEqual({ fullLabel: "mock/model", model: "model", provider: "mock", id: "model", name: "" });
    expect(modelSummaryParts("custom/model (preview)", { provider: "custom", id: "model (preview)" })).toEqual({
      fullLabel: "custom/model (preview)",
      model: "model (preview)",
      provider: "custom",
      id: "model (preview)",
      name: "",
    });
  });

  it("uses the selected model option instead of deriving a No model label", () => {
    const modelSettingsLabel = new MockElement();
    const modelSettingsThinking = new MockElement();
    const modelSettingsButton = new MockElement();
    const modelSelectEl = new MockElement();
    modelSelectEl.selectedOptions = [{ textContent: "aws-bedrock/us.anthropic.claude-3-7-sonnet", dataset: { provider: "aws-bedrock", modelId: "us.anthropic.claude-3-7-sonnet" } }];
    const controller = createModelSettings({
      state: { currentModelDisplay: "", currentModelKey: "", currentThinkingLevel: "off" } as AppState,
      elements: {
        modelSettingsLabel,
        modelSettingsThinking,
        modelSettingsButton,
        modelSelectEl,
        thinkingSelectEl: { value: "off" },
      } as unknown as AppElements,
      api: { headers: () => ({}) } as any,
      updateMeta: () => undefined,
      addMessage: () => undefined,
    });

    controller.updateSummary();

    expect(modelSettingsLabel.title).toBe("aws-bedrock/us.anthropic.claude-3-7-sonnet");
    expect(modelSettingsLabel.children).toMatchObject([
      { className: "modelSettingsModelName", textContent: "us.anthropic.claude-3-7-sonnet" },
    ]);
  });

  it("stores dynamic thinking fill from the API-provided option order", () => {
    const modelSettingsThinking = new MockElement();
    const controller = createModelSettings({
      state: { currentModelDisplay: "mock/model", currentModelKey: "", currentThinkingLevel: "balanced" } as AppState,
      elements: {
        modelSettingsLabel: new MockElement(),
        modelSettingsThinking,
        modelSettingsButton: new MockElement(),
        modelSelectEl: new MockElement(),
        thinkingSelectEl: {
          value: "balanced",
          options: [{ value: "off" }, { value: "short" }, { value: "balanced" }, { value: "deep" }],
        },
      } as unknown as AppElements,
      api: { headers: () => ({}) } as any,
      updateMeta: () => undefined,
      addMessage: () => undefined,
    });

    controller.updateSummary();

    expect(modelSettingsThinking.dataset.thinkingLevel).toBe("balanced");
    expect(modelSettingsThinking.dataset.thinkingActive).toBe("true");
    expect(modelSettingsThinking.style.values.get("--thinking-fill")).toBe("67%");
  });

  it("calculates thinking fill without hard-coded level names", () => {
    expect(thinkingLevelFill("off", ["off", "minimal", "low", "medium", "high", "xhigh"])).toBe(0);
    expect(thinkingLevelFill("minimal", ["off", "minimal", "low", "medium", "high", "xhigh"])).toBeCloseTo(1 / 5);
    expect(thinkingLevelFill("xhigh", ["off", "minimal", "low", "medium", "high", "xhigh"])).toBe(1);
    expect(thinkingLevelFill("balanced", ["none", "short", "balanced", "deep"])).toBeCloseTo(2 / 3);
  });

  it("leaves the model label empty when no model information is available", () => {
    const modelSettingsLabel = new MockElement();
    const controller = createModelSettings({
      state: { currentModelDisplay: "", currentModelKey: "", currentThinkingLevel: "off" } as AppState,
      elements: {
        modelSettingsLabel,
        modelSettingsThinking: new MockElement(),
        modelSettingsButton: new MockElement(),
        modelSelectEl: new MockElement(),
        thinkingSelectEl: { value: "off" },
      } as unknown as AppElements,
      api: { headers: () => ({}) } as any,
      updateMeta: () => undefined,
      addMessage: () => undefined,
    });

    controller.updateSummary();

    expect(modelSettingsLabel.textContent).toBe("");
  });
});

describe("launcher offset ownership", () => {
  it("keeps the phone offset in launcher CSS without a composer override", () => {
    const launcherCss = readFileSync(new URL("../src/styles/actionLauncher.css", import.meta.url), "utf8");
    const composerCss = readFileSync(new URL("../src/styles/composer.css", import.meta.url), "utf8");
    const phone = launcherCss.split("@media (max-width: 640px)")[1]?.split("\n}")[0];
    expect(phone).toMatch(/\.actionLauncher\s*\{\s*right:\s*-48px;/);
    expect(launcherCss.match(/right:\s*-48px/g)).toHaveLength(1);
    expect(launcherCss).not.toContain("right: -54px");
    expect(composerCss).not.toMatch(/[^{}]*\.actionLauncher[^{}]*\{[^}]*\bright\s*:/);
    expect(composerCss).toContain(".composer.compactInactive:not(.expanded) { margin-right: 56px; }");
  });
});

describe("git status colors", () => {
  const css = readFileSync(new URL("../src/git/git.css", import.meta.url), "utf8");

  it("keeps git status badges on their legacy semantic colors", () => {
    expect(css).toContain(".gitStatusBadge { flex: 0 0 auto; min-width: 14px; text-align: center; color: #7dd3fc;");
    expect(css).toContain(".gitStatusBadge.modified, .gitStatusBadge.renamed { color: #7dd3fc; }");
    expect(css).toContain(".gitStatusBadge.untracked, .gitStatusBadge.added, .gitDiffLine.add { color: #86efac; }");
  });
});

describe("tool card expand chevrons", () => {
  const css = readFileSync(new URL("../src/styles/toolCards.css", import.meta.url), "utf8");
  const toolCardsTs = readFileSync(new URL("../src/tools/toolCards.ts", import.meta.url), "utf8");
  const messagesTs = readFileSync(new URL("../src/messages/messageList.ts", import.meta.url), "utf8");

  it("renders one metallic CSS chevron while preserving expanded state semantics", () => {
    expect(css).toContain(".toolCardExpandToggle::before,\n.toolCardCollapseToggle::before {");
    expect(css).toContain("background: linear-gradient(90deg, #7e6a43, #d8c18d 50%, #7e6a43);");
    expect(css).toContain('.toolCardCollapseToggle[aria-expanded="true"]::before { transform: rotate(180deg); }');
    expect(toolCardsTs).toContain('toggle.textContent = "";');
    expect(messagesTs).toContain('toggle.textContent = "";');
  });

  it("keeps error disclosure operable outside compact density", () => {
    expect(css).toContain(".toolCard--error:not(.runtimeErrorCard) .toolCardExpandToggle");
    expect(css).toContain("display: inline-flex;");
    expect(toolCardsTs).toContain('!card.classList.contains("toolCard--error")');
    const presentationTs = readFileSync(new URL("../src/messages/presentation.ts", import.meta.url), "utf8");
    expect(toolCardsTs).toContain("createActivityHeader");
    expect(presentationTs).toContain('toggle.type = "button"');
  });
});

describe("connected transcript and header styling", () => {
  const toolCss = readFileSync(new URL("../src/styles/toolCards.css", import.meta.url), "utf8");
  const messagesCss = readFileSync(new URL("../src/styles/messages.css", import.meta.url), "utf8");
  const entryAnimationTs = readFileSync(new URL("../src/messages/entryAnimation.ts", import.meta.url), "utf8");
  const statusCss = readFileSync(new URL("../src/styles/statusBar.css", import.meta.url), "utf8");

  it("uses the midnight and champagne treatment for adjacent tool cards", () => {
    expect(toolCss).toContain(".toolCard--success { background: #15201e; }");
    expect(toolCss).toContain(".toolCard--thinking { background: #171b25; }");
    expect(toolCss).toContain("--tool-stitch-metal: #c7a86d;");
    expect(toolCss).toContain("width: 60px;");
  });

  it("uses the selected folio flip for tool and thinking card entrances", () => {
    expect(toolCss).toContain("animation: toolCardFolioFlip .55s");
    expect(toolCss).toContain("transform: perspective(800px) rotateX(-62deg)");
    expect(toolCss).toContain("transform: perspective(800px) rotateX(4deg)");
    expect(toolCss).toContain("animation-name: toolCardFolioFlipCompact;");
    expect(toolCss).toContain("transform: perspective(700px) rotateX(-78deg)");
    expect(toolCss).toContain(".toolCard--folioPending { opacity: 0; }");
    expect(toolCss).toContain("@media (prefers-reduced-motion: reduce)");
    expect(entryAnimationTs).toContain("window.requestAnimationFrame(() => {");
    expect(entryAnimationTs).toContain('card.classList.add("toolCard--folioEnter")');
  });

  it("smoothly settles tool results and completed thinking states", () => {
    expect(toolCss).toContain(".toolCard--stateChanging .toolCardHeader {");
    expect(toolCss).toContain("animation: toolCardStateSettle .42s");
    expect(toolCss).toContain("@keyframes toolCardStateIcon");
    expect(toolCss).toContain("@keyframes toolCardStateContent");
    expect(entryAnimationTs).toContain("export function playToolCardStateTransition");
    expect(entryAnimationTs).toContain('card.classList.add("toolCard--stateChanging")');
  });

  it("captions artifacts with a compact sticky row outside the frame and no nested vertical scroller", () => {
    const headerRule = messagesCss.slice(messagesCss.indexOf(".artifactPreviewHeader {"), messagesCss.indexOf(".artifactPreviewHeader::before {"));
    expect(headerRule).toContain("position: sticky;\n  top: 0;\n  z-index: 3;");
    expect(headerRule).toContain("height: var(--artifact-caption-height);\n  min-height: var(--artifact-caption-height);");
    expect(headerRule).not.toContain("border-bottom");
    expect(headerRule).not.toContain("background");
    expect(messagesCss).toContain("--artifact-caption-height: 26px;");
    // The frame starts below the caption, and the caption is backed only while stuck.
    expect(messagesCss).toContain("inset: var(--artifact-caption-height) 0 0;");
    expect(messagesCss).toContain("@container scroll-state(stuck: top) {");
    expect(messagesCss).toContain(".artifactPreviewContent { padding: 12px; max-height: 70vh; overflow: clip;");
    expect(messagesCss).toContain(".markdownBody p.artifactPreviewSource { display: none; }");
  });

  it("moves transcript fades outside the scroller and keeps phone previews flush", () => {
    expect(messagesCss).toContain(".app::before,\n.app::after {");
    expect(messagesCss).toContain("border-top: 8px solid transparent;");
    expect(messagesCss).not.toContain("mask-image: linear-gradient(to bottom, transparent 0%, black 36px");
    expect(messagesCss).toContain(".message.assistant > .body > .artifactPreview {");
    expect(messagesCss).toContain("border-right: 0;\n    border-left: 0;");
  });

  it("lets the session title use free header space before truncating", () => {
    expect(statusCss).toContain(".statusTitle {\n  flex: 1 1 auto;\n  min-width: 0;");
    expect(statusCss).not.toContain("max-width: 240px;");
    expect(statusCss).not.toContain("max-width: 28vw;");
  });
});

describe("configurable accent color", () => {
  const baseCss = readFileSync(new URL("../src/styles/base.css", import.meta.url), "utf8");
  const composerCss = readFileSync(new URL("../src/styles/composer.css", import.meta.url), "utf8");
  const sessionsCss = readFileSync(new URL("../src/styles/sessions.css", import.meta.url), "utf8");
  const settingsHtml = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const settingsTs = readFileSync(new URL("../src/settings/settings.ts", import.meta.url), "utf8");

  it("keeps the accent setting to one row with a preview/save popover", () => {
    expect(baseCss).toContain("--accent: #e2b15f;");
    expect(settingsHtml).toContain('id="settingAccentMenuButton"');
    expect(settingsHtml).toContain('id="settingAccentPopover" class="settingsAccentPopover"');
    expect(settingsHtml).toContain('class="settingsAccentSwatch"');
    expect(settingsHtml).toContain('Antique Gold');
    expect(settingsHtml).toContain('Nocturne Sky');
    expect(settingsHtml).toContain('Velvet Orchid');
    expect(settingsHtml).toContain('Palladium');
    expect(settingsHtml).toContain('Slate Smoke');
    expect(settingsHtml).toContain('class="settingsAccentSwatchLabel"');
    expect(settingsHtml).toContain('id="settingAccentColorInput" type="text"');
    expect(settingsHtml).toContain('id="settingAccentPreviewButton" type="button"');
    expect(settingsHtml).toContain('id="settingAccentCancelButton" type="button"');
    expect(settingsHtml).toContain('id="settingAccentApplyButton" type="button"');
    expect(settingsTs).toContain('setDocumentAccent(accentColor)');
    expect(settingsTs).toContain('querySelectorAll<HTMLButtonElement>(".settingsAccentSwatch")');
    expect(settingsTs).toContain("previewAccentColor(button.dataset.accentColor)");
    expect(settingsTs).toContain("closeAccentPopover({ restorePreview: true");
    expect(settingsTs).toContain("Save accent");
  });

  it("routes primary accent UI through the configurable token", () => {
    expect(composerCss).toContain(".primaryAction {\n  border-color: #a98d59;\n  border-bottom-width: 1px;\n  background-color: #24342e;");
    expect(composerCss).toContain("repeating-linear-gradient(");
    expect(composerCss).toContain(".dangerAction {\n  border-color: #9f5f67;\n  border-bottom-width: 1px;\n  background-color: #48262b;");
    expect(composerCss).toContain(".composer .dangerAction:focus-visible {\n  box-shadow:");
    expect(composerCss).toContain(".composer textarea:focus-visible {\n  box-shadow:");
    expect(composerCss).toContain(".contextMeter.active .contextMeterFill { background: var(--accent); }");
    expect(composerCss).toContain("--thinking-accent: var(--accent);");
    expect(sessionsCss).toContain(".sessionUnreadDot {");
    expect(sessionsCss).toContain("background: var(--accent);");
    expect(sessionsCss).toContain('.sessionBarTab:is(.active,.return-target),\n:is(.sessionLaneDrawer,.sessionLaneDrawerBackdrop)[data-layout="list"] .sessionLaneDrawerCard:is(.current,.return-target) {\n  border-top-color: var(--accent);');
  });

  it("keeps bucket colors prominent on marked session tabs", () => {
    expect(sessionsCss).toContain("background: color-mix(in srgb, var(--session-tab-accent) 30%, transparent);");
    expect(sessionsCss).toContain("background: color-mix(in srgb, var(--session-tab-accent) 38%, transparent);");
    expect(sessionsCss).toContain("background: color-mix(in srgb, var(--session-tab-accent) 24%, #1f1f1f);");
  });

  it("offers selectable running session tab loading animations", () => {
    expect(settingsHtml).toContain('id="settingLoadingAnimationSelect"');
    expect(settingsHtml).toContain('<option value="fireworks">Micro fireworks</option>');
    expect(settingsHtml).toContain('<option value="glow">Ember glow</option>');
    expect(settingsHtml).toContain('<option value="pulse">Pulse</option>');
    expect(settingsTs).toContain('document.documentElement.dataset.loadingAnimation');
    expect(settingsTs).toContain('patchSettings({ appearance: { loadingAnimation: elements.settingLoadingAnimationSelect.value } })');
    expect(sessionsCss).toContain("/* Running session tab loading animations */");
    expect(sessionsCss).toContain("@keyframes sessionBarRunFireworkSpark");
    expect(sessionsCss).toContain("@keyframes sessionBarRunPulse");
    expect(sessionsCss).toContain("@keyframes sessionBarRunFlame");
    expect(sessionsCss).toContain(':root[data-loading-animation="fireworks"] .sessionActivity.running .sessionBarTabSpark');
    expect(sessionsCss).toContain(':root[data-loading-animation="pulse"] .sessionActivity.running::before');
    expect(sessionsCss).toContain(':root[data-loading-animation="glow"] .sessionActivity.running::after');
    expect(sessionsCss).not.toContain("linear-gradient(\n    60deg,");
  });
});

describe("new session empty state", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../src/styles/folderPicker.css", import.meta.url), "utf8");
  const sessionsTs = readFileSync(new URL("../src/sessions/sessionDrawer.ts", import.meta.url), "utf8");

  it("shows and replays the restored new-chat animation after transcript loading", () => {
    expect(statSync(new URL("../public/avatars/current-pi/new-session.apng", import.meta.url)).size).toBeGreaterThan(0);
    expect(html).toContain('class="newChatLoadingAnimation"');
    expect(html).not.toContain('src="/avatars/current-pi/new-session.apng"');
    expect(html).toContain('id="identityNewSessionMedia"');
    expect(readFileSync(new URL("../public/new-chat-animation.css", import.meta.url), "utf8")).not.toContain("mask-image:");
    expect(html).toContain('href="/new-chat-animation.css"');
    expect(sessionsTs).toContain("function finishTranscriptLoading()");
    expect(sessionsTs).toContain("#identityNewSessionAnimation");
    expect(sessionsTs).toContain("URL.createObjectURL(blob)");
    expect(sessionsTs).toContain("const download = fetch(canonicalUrl)");
    expect(sessionsTs).toContain("current !== animation");
    expect(sessionsTs).not.toContain("?replay=");
  });

  it("makes the working directory a compact accessible control", () => {
    expect(html).toContain('class="emptyCwdButton" aria-label="Change working directory"');
    expect(html).toContain('class="emptyCwdPath"');
    expect(css).toContain("text-overflow: ellipsis;");
    expect(css).toContain("max-width: min(330px, 65vw);");
  });
});

describe("slash command compact styling", () => {
  const css = readFileSync(new URL("../src/styles/composer.css", import.meta.url), "utf8");

  it("keeps slash command rows compact", () => {
    expect(css).toContain("max-height: min(280px, 42vh)");
    expect(css).toContain("min-height: 30px");
    expect(css).toContain("padding: 5px 8px");
  });

  it("hides slash command descriptions until the active or hovered row", () => {
    expect(css).toContain(".slashCommandDescription {\n  display: none;");
    expect(css).toContain(".slashCommandItem.active .slashCommandDescription,\n.slashCommandItem:hover .slashCommandDescription { display: block; }");
  });

  it("uses the configurable accent for context usage over 50%", () => {
    expect(css).toContain(".contextMeter.active .contextMeterFill { background: var(--accent); }");
  });

  it("renders a dynamic clipped brain overlay for thinking level", () => {
    expect(css).toContain("--thinking-fill: 0%;");
    expect(css).toContain("--thinking-accent: var(--accent);");
    expect(css).toContain(".modelSettingsThinkingIcon::before {");
    expect(css).toContain("height: var(--thinking-fill, 0%)");
    expect(css).toContain(".modelSettingsThinkingIconFill {");
    expect(css).toContain("clip-path: inset(calc(100% - var(--thinking-fill, 0%)) 0 0 0)");
    expect(css).not.toContain('data-thinking-level="low"');
    expect(css).not.toContain('data-thinking-level="xhigh"');
    expect(css).toContain(".modelSettingsThinkingText { display: none; }");
  });

  it("animates the context meter while compacting with reduced-motion support", () => {
    expect(css).toContain(".contextMeter.compacting .contextMeterFill {");
    expect(css).not.toMatch(/\.contextMeter\.compacting \.contextMeterFill \{[^}]*width:\s*100%/s);
    expect(css).toContain("animation: contextMeterPulse 1.25s ease-in-out infinite");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("compact inactive composer styling", () => {
  const css = readFileSync(new URL("../src/styles/composer.css", import.meta.url), "utf8");
  const compactSelector = ".composer.compactInactive:not(:has(#prompt:focus)):not(.expanded)";

  it("collapses the inactive empty composer into a single floating bar", () => {
    expect(css).toContain(`${compactSelector} {`);
    expect(css).toContain("grid-template-columns: minmax(0, 1fr) auto");
    expect(css).toContain("isolation: isolate;");
    expect(css).toContain("background: linear-gradient(180deg, #1b1b1b, #111 58%, #0d0d0d);");
    expect(css).toContain(`${compactSelector}::before {`);
    expect(css).toContain("radial-gradient(ellipse at center, rgba(255,255,255,.07)");
    expect(css).toContain("border-radius: 999px");
    expect(css).toContain(`${compactSelector} textarea {`);
    expect(css).toContain("--composer-control-size: 44px;");
    expect(css).toContain("height: 52px;");
  });

  it("keeps model, thinking, attachment, and active stop controls available", () => {
    expect(css).toContain(`${compactSelector} .modelSettingsButton {`);
    expect(css).toContain("width: var(--pill-width);");
    expect(css).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(css).toContain("justify-content: flex-start;");
    expect(css).toContain(".modelSettingsModelName,");
    expect(css).toContain(".modelSettingsCurrent {");
    expect(css).toContain(".modelSettingsCurrentValue {");
    expect(css).toContain(`${compactSelector} #attachButton,\n${compactSelector} .composerCaptureButton,\n${compactSelector} .composerCaptureCancel,\n${compactSelector} #stopButton,\n${compactSelector}:not([data-capture-chrome="settling"]) #primaryButton {`);
    expect(css).not.toContain(`${compactSelector} #stopButton {\n  display: none !important;`);
  });

  it("keeps compact model settings popover within the viewport", () => {
    expect(css).toContain(".composer .modelSettingsPopover {\n  position: fixed;");
    expect(css).toContain("width: min(960px, calc(100vw - var(--app-layout-left-width, 0px) - var(--app-layout-right-width, 0px) - 32px));");
    expect(css).toContain("transform: translateX(-50%);");
  });

  it("preserves model label width and thinking icon in compact mobile layout", () => {
    const responsiveCss = readFileSync(new URL("../src/styles/responsive.css", import.meta.url), "utf8");
    expect(css).toContain("--pill-width: clamp(112px, 31vw, 120px);");
    expect(responsiveCss).not.toContain(`${compactSelector} .modelControl {`);
    const approvalCss = readFileSync(new URL("../src/styles/modelApproval.css", import.meta.url), "utf8");
    expect(approvalCss).not.toMatch(/--composer-(?:footer-height|action-size|control-size):/);
    expect(approvalCss).not.toContain("margin-right: 56px");
    expect(css).toContain("--composer-footer-height: 44px;");
    expect(css).toContain("--composer-action-size: 44px;");
    expect(responsiveCss).toContain(".modelSettingsThinking {\n    display: inline-flex;\n  }");
    expect(responsiveCss).toContain(".modelSettingsThinkingText {");
  });

  it("keeps send available while hiding nonessential inactive controls until focus", () => {
    expect(css).toContain(`${compactSelector} .expandButton,\n${compactSelector} #queueToggle,\n${compactSelector} #primaryButton:disabled {\n  display: none !important;\n}`);
    expect(css).not.toMatch(/#primaryButton\s*\{\s*display:\s*none/);
  });

  it("sets or restores the compact inactive state during composer initialization", () => {
    const composer = readFileSync(new URL("../src/composer/composer.ts", import.meta.url), "utf8");
    expect(composer).toContain("function updateCompactInactive()");
    expect(composer).toContain("applyCompactInactive(unfocused && !elements.promptEl.value.trim());");
    expect(composer).toContain("if (restoreFocus) applyCompactInactive(false);\n    else updateCompactInactive();");
  });

  it("routes compact actions through press handlers before focus expands the composer", () => {
    const composer = readFileSync(new URL("../src/composer/composer.ts", import.meta.url), "utf8");
    const compactInteractions = readFileSync(new URL("../src/composer/compactInteractions.ts", import.meta.url), "utf8");
    expect(composer).toContain("bindCompactInactiveAction(elements.attachButton");
    expect(composer).toContain("bindCompactInactiveAction(elements.stopButton");
    expect(compactInteractions).toContain("target.addEventListener(\"pointerdown\", handlePress)");
    expect(compactInteractions).toContain("target.addEventListener(\"mousedown\", handlePress)");
    expect(compactInteractions).toContain("target.addEventListener(\"touchstart\", handlePress, { passive: false })");
  });
});
