import { createModelPicker } from "./modelPicker.js";
import type { ApiClient } from "../app/api.js";
import type { AppElements } from "../app/elements.js";
import { iconElement } from "../app/icons.js";
import { blurActiveEditableOnMobile } from "../app/focus.js";
import type { AppState } from "../app/types.js";
import { activeSessionState, type SessionStateController } from "../app/sessionState.js";
import { bindCompactInactiveAction } from "../composer/compactInteractions.js";

export type ModelSettings = {
  init: () => void;
  updateSummary: () => void;
  updateThinkingOptions: (levels?: string[]) => void;
  populateModelSelect: (models: any[], activeKey: string) => void;
  refreshModels: () => Promise<void>;
};

export function modelKey(model: any): string {
  return model ? `${model.provider}/${model.id}` : "";
}

export function modelLabel(model: any): string {
  const name = model?.name && model.name !== model.id ? ` (${model.name})` : "";
  return `${model.provider}/${model.id}${name}`;
}

type ModelSummarySource = { provider?: unknown; id?: unknown; modelId?: unknown; name?: unknown; modelName?: unknown };

function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function modelSummaryParts(label: string, source?: ModelSummarySource) {
  const provider = stringValue(source?.provider);
  const id = stringValue(source?.id) || stringValue(source?.modelId);
  const name = stringValue(source?.name) || stringValue(source?.modelName);
  const fullLabel = label.trim() || (provider && id ? modelLabel({ provider, id, name }) : name || id || provider);

  if (provider || id || name) {
    return {
      fullLabel,
      model: name && name !== id ? name : id || name || fullLabel,
      provider,
      id,
      name,
    };
  }

  if (!fullLabel) return { fullLabel: "", model: "", provider: "", id: "", name: "" };
  const slashIndex = fullLabel.indexOf("/");
  if (slashIndex <= 0) return { fullLabel, model: fullLabel, provider: "", id: fullLabel, name: "" };

  const fallbackProvider = fullLabel.slice(0, slashIndex).trim();
  const idWithName = fullLabel.slice(slashIndex + 1).trim();
  const nameMatch = idWithName.match(/^(.*?)\s+\(([^()]+)\)$/);
  const fallbackId = (nameMatch?.[1] || idWithName).trim();
  const fallbackName = (nameMatch?.[2] || "").trim();
  return { fullLabel, model: fallbackName || fallbackId, provider: fallbackProvider, id: fallbackId, name: fallbackName };
}

const offThinkingLevels = new Set(["", "off", "none", "disabled", "false", "no", "0"]);

function normalizeThinkingLevel(level: string | undefined | null) {
  return String(level || "").trim().toLowerCase();
}

function isOffThinkingLevel(level: string | undefined | null) {
  return offThinkingLevels.has(normalizeThinkingLevel(level));
}

export function thinkingLevelFill(level: string | undefined | null, levels: string[]) {
  const normalizedLevel = normalizeThinkingLevel(level);
  if (isOffThinkingLevel(normalizedLevel)) return 0;

  const activeLevels = levels
    .map(normalizeThinkingLevel)
    .filter((value, index, values) => value && !isOffThinkingLevel(value) && values.indexOf(value) === index);

  if (!activeLevels.length) return 1;
  const levelIndex = activeLevels.indexOf(normalizedLevel);
  if (levelIndex === -1) return 1;
  return (levelIndex + 1) / activeLevels.length;
}

function thinkingOptionsFromSelect(select: HTMLSelectElement) {
  return Array.from(select.options || [])
    .map((option) => (option.value || option.textContent || "").trim())
    .filter(Boolean);
}

function createThinkingIcon() {
  const icon = document.createElement("span");
  icon.className = "modelSettingsThinkingIcon";

  const baseIcon = iconElement("brain");
  baseIcon.setAttribute("class", "modelSettingsThinkingIconBase");

  const fill = document.createElement("span");
  fill.className = "modelSettingsThinkingIconFill";
  fill.append(iconElement("brain"));

  icon.append(baseIcon, fill);
  return icon;
}

export function createModelSettings(options: {
  state: AppState;
  elements: AppElements;
  api: ApiClient;
  sessionState: SessionStateController;
  addMessage: (role: "system", text: string, extraClass?: string) => void;
}): ModelSettings {
  const { state, elements, api, sessionState, addMessage } = options;
  let picker: ReturnType<typeof createModelPicker> | undefined;

  function ensureCurrentModelSummary() {
    const popover = elements.modelSettingsPopover as HTMLElement | undefined;
    if (!popover?.querySelector) return undefined;
    const existing = popover.querySelector<HTMLElement>(".modelSettingsCurrent");
    if (existing) return existing;

    const summary = document.createElement("div");
    summary.className = "modelSettingsCurrent";
    summary.setAttribute("aria-label", "Current model details");
    for (const [key, label] of [["name", "Current model"], ["provider", "Provider"], ["id", "Model ID"]] as const) {
      const item = document.createElement("div");
      item.className = "modelSettingsCurrentItem";
      const itemLabel = document.createElement("span");
      itemLabel.className = "modelSettingsCurrentLabel";
      itemLabel.textContent = label;
      const value = document.createElement("strong");
      value.className = "modelSettingsCurrentValue";
      value.dataset.modelSummaryValue = key;
      value.textContent = "—";
      item.append(itemLabel, value);
      summary.append(item);
    }
    (popover.querySelector(".modelSettingsContent") || popover).prepend(summary);
    return summary;
  }

  function updateCurrentModelSummary(summary: ReturnType<typeof modelSummaryParts>) {
    const container = ensureCurrentModelSummary();
    if (!container) return;
    const values = {
      name: summary.model || "—",
      provider: summary.provider || "—",
      id: summary.id || "—",
    };
    for (const [key, value] of Object.entries(values)) {
      const element = container.querySelector<HTMLElement>(`[data-model-summary-value="${key}"]`);
      if (!element) continue;
      element.textContent = value;
      element.title = value === "—" ? "" : value;
    }
  }

  function updateSummary() {
    const supportsThinking = activeSessionState(state)?.capabilities?.thinkingLevel !== false;
    elements.thinkingSelectEl.hidden = !supportsThinking;
    elements.thinkingSelectEl.closest?.<HTMLElement>("label")?.toggleAttribute("hidden", !supportsThinking);
    elements.modelSettingsThinking.hidden = !supportsThinking;
    const level = elements.thinkingSelectEl.value || state.currentThinkingLevel || "off";
    const selectedModelOption = elements.modelSelectEl.selectedOptions[0] as HTMLOptionElement | undefined;
    const selectedModelLabel = selectedModelOption?.textContent?.trim();
    const label = state.currentModelDisplay || selectedModelLabel || state.currentModelKey || "";
    const summary = modelSummaryParts(label, selectedModelOption?.dataset);
    elements.modelSettingsLabel.replaceChildren();
    elements.modelSettingsLabel.title = summary.fullLabel;
    if (summary.model) {
      const model = document.createElement("span");
      model.className = "modelSettingsModelName";
      model.textContent = summary.model;
      elements.modelSettingsLabel.append(model);
    }
    updateCurrentModelSummary(summary);
    const fill = thinkingLevelFill(level, thinkingOptionsFromSelect(elements.thinkingSelectEl));
    elements.modelSettingsThinking.textContent = "";
    elements.modelSettingsThinking.style.setProperty("--thinking-fill", `${Math.round(fill * 100)}%`);
    const thinkingText = document.createElement("span");
    thinkingText.className = "modelSettingsThinkingText";
    thinkingText.textContent = level;
    elements.modelSettingsThinking.append(createThinkingIcon(), thinkingText);
    elements.modelSettingsThinking.dataset.thinkingLevel = level;
    elements.modelSettingsThinking.dataset.thinkingActive = fill > 0 ? "true" : "false";
    elements.modelSettingsButton.dataset.thinkingLevel = level;
    elements.modelSettingsButton.title = summary.fullLabel ? `${summary.fullLabel} · reasoning: ${level}` : `Reasoning: ${level}`;
    elements.modelSettingsButton.setAttribute("aria-label", summary.fullLabel
      ? `Model and reasoning settings: ${summary.fullLabel}, reasoning ${level}`
      : `Model and reasoning settings: reasoning ${level}`);
  }

  let modelTransition: ViewTransition | undefined;
  let modelSettingsOpen = false;

  function setModelSettingsOpen(open: boolean) {
    if (open === modelSettingsOpen) return;
    modelSettingsOpen = open;
    if (open) {
      blurActiveEditableOnMobile();
      picker?.open();
    }
    const button = elements.modelSettingsButton;
    const popover = elements.modelSettingsPopover;
    const apply = () => {
      popover.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
    };
    // Rapid toggles should settle immediately rather than queue stale snapshots.
    if (modelTransition) {
      modelTransition.skipTransition();
      apply();
      if (open) void picker?.refresh(false);
      return;
    }
    if (!document.startViewTransition || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      apply();
      if (open) void picker?.refresh(false);
      return;
    }
    const content = popover.querySelector<HTMLElement>(".modelSettingsContent");
    const source = open ? button : popover;
    const destination = open ? popover : button;
    const buttonTitle = button.querySelector<HTMLElement>(".modelSettingsModelName");
    const popupTitle = popover.querySelector<HTMLElement>('[data-model-summary-value="name"]');
    const sourceTitle = open ? buttonTitle : popupTitle;
    const destinationTitle = open ? popupTitle : buttonTitle;
    document.documentElement.dataset.modelTransition = "true";
    document.documentElement.dataset.modelTransitionDirection = open ? "opening" : "closing";
    source.style.viewTransitionName = "model-picker-surface";
    if (sourceTitle) sourceTitle.style.viewTransitionName = "model-picker-title";
    if (content && !open) content.style.viewTransitionName = "model-picker-content";
    const transition = document.startViewTransition(() => {
      source.style.viewTransitionName = "";
      if (sourceTitle) sourceTitle.style.viewTransitionName = "";
      if (content) content.style.viewTransitionName = "";
      // Read the latest intent in case a second interaction interrupted capture.
      popover.hidden = !modelSettingsOpen;
      button.setAttribute("aria-expanded", String(modelSettingsOpen));
      if (modelSettingsOpen === open) {
        destination.style.viewTransitionName = "model-picker-surface";
        if (destinationTitle) destinationTitle.style.viewTransitionName = "model-picker-title";
        if (content && open) content.style.viewTransitionName = "model-picker-content";
      }
    });
    modelTransition = transition;
    void transition.finished.catch(() => undefined).finally(() => {
      button.style.viewTransitionName = "";
      popover.style.viewTransitionName = "";
      if (buttonTitle) buttonTitle.style.viewTransitionName = "";
      if (popupTitle) popupTitle.style.viewTransitionName = "";
      delete document.documentElement.dataset.modelTransition;
      delete document.documentElement.dataset.modelTransitionDirection;
      if (content) content.style.viewTransitionName = "";
      modelTransition = undefined;
      if (modelSettingsOpen) void picker?.refresh(false);
    });
  }

  function updateThinkingOptions(levels: string[] = [state.currentThinkingLevel]) {
    const options = levels.length ? levels : [state.currentThinkingLevel];
    elements.thinkingSelectEl.textContent = "";
    for (const level of options) {
      const option = document.createElement("option");
      option.value = level;
      option.textContent = level;
      elements.thinkingSelectEl.append(option);
    }
    elements.thinkingSelectEl.value = options.includes(state.currentThinkingLevel) ? state.currentThinkingLevel : options[0] || "off";
    updateSummary();
  }

  function populateModelSelect(models: any[], activeKey: string) {
    elements.modelSelectEl.textContent = "";
    for (const model of models) {
      if (!model) continue;
      const option = document.createElement("option");
      option.value = modelKey(model);
      option.textContent = modelLabel(model);
      option.dataset.provider = stringValue(model.provider);
      option.dataset.modelId = stringValue(model.id);
      option.dataset.modelName = stringValue(model.name);
      elements.modelSelectEl.append(option);
    }
    elements.modelSelectEl.value = activeKey;
    if (!elements.modelSelectEl.value && activeKey) {
      const option = document.createElement("option");
      option.value = activeKey;
      option.textContent = activeKey;
      const [provider, ...idParts] = activeKey.split("/");
      option.dataset.provider = provider || "";
      option.dataset.modelId = idParts.join("/");
      elements.modelSelectEl.prepend(option);
      elements.modelSelectEl.value = activeKey;
    }
    picker?.render();
  }

  async function refreshModels(refreshCatalog = false, force = false) {
    const sessionId = state.currentSessionId;
    const params = new URLSearchParams();
    if (sessionId) params.set("sessionId", sessionId);
    if (refreshCatalog) params.set("refresh", "1");
    if (force) params.set("force", "1");
    const query = params.size ? `?${params}` : "";
    const request = sessionState.captureSnapshotRequest(sessionId);
    const res = await fetch(`/api/models${query}`, { headers: api.headers(), cache: refreshCatalog ? "no-store" : "default" });
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    const view = sessionState.applySnapshot({ sessionId, cwd: data.cwd || "", model: data.current, thinkingLevel: data.thinkingLevel }, { request });
    if (!view) return;
    if (sessionId !== state.currentSessionId) return;
    populateModelSelect(data.models || [], state.currentModelKey);
    updateThinkingOptions(data.thinkingLevels || [state.currentThinkingLevel]);
    if (refreshCatalog && data.catalogRefreshFailed) throw new Error("Model catalog refresh failed");
  }

  async function setModelFromControls() {
    const [provider, ...idParts] = elements.modelSelectEl.value.split("/");
    const id = idParts.join("/");
    if (!provider || !id) return;

    elements.modelSelectEl.disabled = true;
    elements.thinkingSelectEl.disabled = true;
    elements.modelSettingsButton.disabled = true;
    picker?.render();
    try {
      const request = sessionState.captureSnapshotRequest(state.currentSessionId);
      const res = await fetch("/api/model", {
        method: "POST",
        headers: api.headers(),
        body: JSON.stringify({ sessionId: state.currentSessionId, provider, id, thinkingLevel: elements.thinkingSelectEl.value }),
      });
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      const view = sessionState.applySnapshot(data, { request });
      if (!view) return;
      updateThinkingOptions(data.thinkingLevels || [data.thinkingLevel]);
      await refreshModels();
    } catch (error) {
      addMessage("system", error instanceof Error ? error.message : String(error), "error");
      await refreshModels().catch(() => undefined);
    } finally {
      elements.modelSelectEl.disabled = false;
      elements.thinkingSelectEl.disabled = false;
      elements.modelSettingsButton.disabled = false;
      picker?.render();
    }
  }

  function init() {
    const content = document.createElement("div");
    content.className = "modelSettingsContent";
    content.append(...Array.from(elements.modelSettingsPopover.childNodes));
    elements.modelSettingsPopover.append(content);
    picker = createModelPicker(elements.modelSelectEl, () => setModelSettingsOpen(false), (force) => refreshModels(true, force));
    picker.render();
    const consumeCompactSettingsClick = bindCompactInactiveAction(elements.modelSettingsButton, elements.formEl, () => {
      setModelSettingsOpen(!modelSettingsOpen);
    }, { stopPropagation: true, minIntervalMs: 0 });
    elements.modelSettingsButton.addEventListener("click", (event) => {
      event.stopPropagation();
      if (consumeCompactSettingsClick(event)) return;
      setModelSettingsOpen(!modelSettingsOpen);
    });
    elements.modelSettingsPopover.addEventListener("click", (event) => event.stopPropagation());
    document.addEventListener("pointerdown", (event) => {
      if (!elements.modelSettingsPopover.hidden && !elements.modelControl.contains(event.target as Node)) setModelSettingsOpen(false);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !elements.modelSettingsPopover.hidden) {
        setModelSettingsOpen(false);
        elements.modelSettingsButton.focus();
      }
    });
    elements.modelSelectEl.addEventListener("change", () => {
      const selected = elements.modelSelectEl.selectedOptions[0]?.textContent;
      if (selected) state.currentModelDisplay = selected;
      updateSummary();
      setModelFromControls();
    });
    elements.thinkingSelectEl.addEventListener("change", () => {
      state.currentThinkingLevel = elements.thinkingSelectEl.value;
      updateSummary();
      setModelFromControls();
    });
  }

  return {
    init,
    updateSummary,
    updateThinkingOptions,
    populateModelSelect,
    refreshModels,
  };
}
