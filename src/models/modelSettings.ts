import '../styles/modelApproval.css';
import { responseErrorMessage } from '../app/apiErrors.js';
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
  onSelectionSettled?: () => void;
}): ModelSettings {
  const { state, elements, api, sessionState, addMessage } = options;
  let picker: ReturnType<typeof createModelPicker> | undefined;
  let pickerContext = '';
  let approvalButton: HTMLButtonElement | undefined;
  let approvalDiscoveryError = '';
  let approvalDiscoveryKey = '';
  const pendingOperations = new Map<string, number>();
  const pendingSelections = new Map<string, number>();
  const preparations = new Map<string, Promise<void>>();
  function operationKey(sessionId = state.currentSessionId) { const view = state.sessionsById?.[sessionId]; return JSON.stringify([sessionId, view?.harnessId || view?.capabilities?.harness || 'pi', view?.cwd || '', view?.isCreationDraft ?? null, view?.isCreationDraft ? view.creationRevision : null]); }
  function renderMutationState() {
    // Metadata-only consumers can render a summary without a composer surface.
    if (!elements.formEl) return;
    const key = operationKey();
    if (key !== pickerContext) { pickerContext = key; picker?.invalidateRefresh(); }
    const busy = (pendingOperations.get(key) || 0) > 0;
    if (busy) { elements.formEl.dataset.modelSelectionPending = 'true'; elements.primaryButton.disabled = true; }
    else delete elements.formEl.dataset.modelSelectionPending;
    const empty = document.getElementById?.('emptyCwdChooser'); if (empty) empty.inert = busy;
    elements.modelSelectEl.disabled = busy; elements.thinkingSelectEl.disabled = busy;
    elements.modelSettingsButton.disabled = (pendingSelections.get(operationKey()) || 0) > 0 || (activeSessionState(state)?.capabilities?.models === false && !activeSessionState(state)?.approvalMode) || activeSessionState(state)?.creationLocked === true;
    renderApprovalMode();
  }
  function beginMutation(sessionId: string, preparing = false) {
    const key = operationKey(sessionId);
    pendingOperations.set(key, (pendingOperations.get(key) || 0) + 1);
    if (!preparing) pendingSelections.set(key, (pendingSelections.get(key) || 0) + 1);
    renderMutationState(); picker?.render();
    return () => { const count = (pendingOperations.get(key) || 1) - 1; if (count) pendingOperations.set(key, count); else pendingOperations.delete(key); if (!preparing) { const selections = (pendingSelections.get(key) || 1) - 1; if (selections) pendingSelections.set(key, selections); else pendingSelections.delete(key); } renderMutationState(); picker?.render(); options.onSelectionSettled?.(); };
  }
  function prepareModels(sessionId: string): Promise<void> {
    const key = operationKey(sessionId), existing = preparations.get(key); if (existing) return existing;
    const view = activeSessionState(state), revision = view?.creationRevision;
    if (view?.id !== sessionId || !view.isCreationDraft || !view.capabilities?.modelPreparation || revision === undefined) return Promise.resolve();
    // Keep the toggle usable during metadata setup (close/backout); disabling
    // it on pointerdown can swallow the compact composer's matching click.
    const finish = beginMutation(sessionId, true), request = sessionState.captureSnapshotRequest(sessionId);
    const work = (async () => {
      const res = await fetch('/api/session/prepare-models', { method: 'POST', headers: api.headers(), body: JSON.stringify({ sessionId, creationRevision: revision }) });
      if (!res.ok) throw new Error(await responseErrorMessage(res, 'Unable to prepare models'));
      const data = await res.json();
      if (sessionId !== state.currentSessionId || operationKey(sessionId) !== key) return;
      sessionState.applySnapshot(data, { request });
      if (data.modelSelectionInvalid && data.error) addMessage('system', String(data.error), 'error');
    })().catch(error => { if (sessionId === state.currentSessionId && operationKey(sessionId) === key) addMessage('system', error instanceof Error ? error.message : String(error), 'error'); throw error; }).finally(() => { if (preparations.get(key) === work) preparations.delete(key); finish(); });
    preparations.set(key, work); return work;
  }

  function approvalModeBlocked() {
    const view = activeSessionState(state);
    return !view || view.creationLocked === true || Boolean(view.activeExecution || view.runtime?.isRunning || view.runtime?.pendingMessageCount || view.queue?.steering.length || view.queue?.followUp.length) || (pendingOperations.get(operationKey()) || 0) > 0;
  }

  function renderApprovalMode() {
    const popover = elements.modelSettingsPopover;
    if (!popover?.querySelector) return;
    const mode = activeSessionState(state)?.approvalMode;
    let section = popover.querySelector<HTMLElement>('.modelApproval');
    const view = activeSessionState(state);
    const supported = Boolean(mode || (view?.isCreationDraft && view.capabilities?.approvalModes));
    if (approvalDiscoveryKey !== operationKey()) { approvalDiscoveryKey = operationKey(); approvalDiscoveryError = ''; }
    if (approvalButton) {
      approvalButton.hidden = !supported;
      const selected = mode?.pending ?? mode?.current;
      const label = mode ? mode.choices.find(choice => choice.id === selected)?.label || (selected ? 'Custom' : 'Inherited default') : undefined;
      approvalButton.replaceChildren();
      const heading = document.createElement('span'); heading.textContent = 'Approvals';
      approvalButton.append(heading);
      if (label) { const current = document.createElement('span'); current.className = 'approvalProfilesCurrent'; current.textContent = mode?.pending ? `Next: ${label}` : label; approvalButton.append(current); }
      approvalButton.title = label ? `Approval profile: ${label}${mode?.pending ? ', next turn' : ''}` : 'Approval profile';
      approvalButton.setAttribute('aria-label', label ? `Approval profile: ${label}${mode?.pending ? ', next turn' : ''}` : 'Approval profile');
      approvalButton.setAttribute('aria-expanded', String(modelSettingsOpen));
      approvalButton.disabled = view?.creationLocked === true;
    }
    if (!supported) { section?.remove(); return; }
    if (!section) {
      section = document.createElement('section');
      section.className = 'modelApproval';
      const label = document.createElement('label');
      label.htmlFor = 'approvalModeSelect'; label.textContent = 'Approval profile';
      const select = document.createElement('select');
      select.id = 'approvalModeSelect'; select.setAttribute('aria-describedby', 'approvalModeDescription approvalModeContext');
      const description = document.createElement('p'); description.id = 'approvalModeDescription';
      const context = document.createElement('p'); context.id = 'approvalModeContext';
      context.setAttribute('aria-live', 'polite');
      section.append(label, select, description, context);
      const content = popover.querySelector('.modelSettingsContent') || popover;
      content.prepend(section);
    }
    const select = section.querySelector('select')!;
    if (!mode) {
      select.hidden = true;
      section.querySelector('label')!.removeAttribute('for');
      // Discovery starts after the picker transition. Absence of a catalog
      // before that request finishes is not evidence of unavailable profiles.
      section.querySelector('#approvalModeDescription')!.textContent = approvalDiscoveryError || 'Loading approval profiles…';
      section.querySelector('#approvalModeContext')!.textContent = 'Only profiles advertised by this session are shown.';
      return;
    }
    select.hidden = false;
    section.querySelector('label')!.setAttribute('for', 'approvalModeSelect');
    const sessionId = state.currentSessionId, key = operationKey(), revision = mode.revision;
    const selected = mode.pending ?? mode.current;
    select.replaceChildren();
    if (!selected || !mode.choices.some(choice => choice.id === selected)) {
      const placeholder = new Option(selected ? `Current: ${selected}` : 'Inherited default', '');
      placeholder.disabled = true; select.append(placeholder);
    }
    for (const choice of mode.choices) select.append(new Option(choice.label, choice.id));
    select.value = mode.choices.some(choice => choice.id === selected) ? selected! : '';
    select.disabled = approvalModeBlocked() || !mode.choices.length;
    section.querySelector('#approvalModeDescription')!.textContent = !mode.choices.length ? 'This session does not advertise editable approval profiles.' : mode.choices.find(choice => choice.id === selected)?.description || (selected ? 'The current approval profile is not an editable choice.' : 'Using the session’s inherited approval policy.');
    section.querySelector('#approvalModeContext')!.textContent = [mode.pending ? `Effective: ${mode.choices.find(choice => choice.id === mode.current)?.label || mode.current || 'Inherited default'}. Selected for next turn.` : mode.timing === 'next-turn' ? 'Changes apply next turn.' : 'Changes apply immediately.', mode.sandbox ? `Sandbox: ${mode.sandbox} (unchanged).` : '', mode.reviewer ? `Reviewer: ${mode.reviewer}.` : ''].filter(Boolean).join(' ');
    select.onchange = async () => {
      const choice = select.value;
      if (state.currentSessionId !== sessionId || operationKey() !== key || activeSessionState(state)?.approvalMode?.revision !== revision || approvalModeBlocked() || !mode.choices.some(item => item.id === choice)) { renderApprovalMode(); return; }
      const finish = beginMutation(sessionId), request = sessionState.captureSnapshotRequest(sessionId);
      try {
        const res = await fetch('/api/session/approval-mode', { method: 'POST', headers: api.headers(), body: JSON.stringify({ sessionId, revision, mode: choice }) });
        if (!res.ok) throw new Error(await responseErrorMessage(res, 'Unable to change approval profile'));
        const data = await res.json();
        if (state.currentSessionId !== sessionId || operationKey() !== key) return;
        sessionState.applySnapshot(data, { request });
        updateSummary();
      } catch (error) {
        if (state.currentSessionId === sessionId && operationKey() === key) addMessage('system', error instanceof Error ? error.message : String(error), 'error');
      } finally { finish(); }
    };
  }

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
    const view = activeSessionState(state);
    const supportsThinking = view?.capabilities?.modelScopedThinking
      ? Boolean(view.thinkingLevels?.length && (view.pendingModel || view.model))
      : view?.capabilities?.thinkingLevel !== false;
    elements.thinkingSelectEl.hidden = !supportsThinking;
    elements.thinkingSelectEl.closest?.<HTMLElement>("label")?.toggleAttribute("hidden", !supportsThinking);
    elements.modelSettingsThinking.hidden = !supportsThinking;
    const level = elements.thinkingSelectEl.value || state.currentThinkingLevel || "off";
    const selectedModelOption = elements.modelSelectEl.selectedOptions[0] as HTMLOptionElement | undefined;
    const selectedModelLabel = selectedModelOption?.textContent?.trim();
    const observedModel = activeSessionState(state)?.model;
    const pendingModel = activeSessionState(state)?.pendingModel;
    const unavailable = view?.capabilities?.models === false;
    const label = pendingModel ? modelLabel(pendingModel) : state.currentModelDisplay || (unavailable ? 'No models' : view?.isCreationDraft && !observedModel ? 'Default model' : selectedModelLabel || state.currentModelKey || '');
    // A selected control label must not borrow another model's display name.
    // Native observed/pending metadata remains authoritative when it owns the label.
    const summary = modelSummaryParts(label, pendingModel || (observedModel && label === modelLabel(observedModel) ? observedModel : selectedModelOption?.dataset));
    elements.modelSettingsLabel.replaceChildren();
    elements.modelSettingsLabel.title = summary.fullLabel;
    if (summary.model) {
      const model = document.createElement("span");
      model.className = "modelSettingsModelName";
      model.textContent = summary.model;
      elements.modelSettingsLabel.append(model);
    }
    updateCurrentModelSummary(observedModel ? modelSummaryParts(modelLabel(observedModel), observedModel) : summary);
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
    elements.modelSettingsButton.title = summary.fullLabel ? `${summary.fullLabel}${pendingModel ? ' (selected for next turn)' : ''} · reasoning: ${level}` : `Reasoning: ${level}`;
    elements.modelSettingsButton.setAttribute("aria-label", summary.fullLabel
      ? `Model and reasoning settings: ${summary.fullLabel}${pendingModel ? ', Next turn' : ''}, reasoning ${level}`
      : `Model and reasoning settings: reasoning ${level}`);
    if (!supportsThinking) {
      const reason = unavailable ? 'Model selection unavailable' : 'Model settings';
      const description = `${reason}: ${summary.fullLabel || 'Default model'}${pendingModel ? ', Next turn' : ''}`;
      elements.modelSettingsButton.title = description;
      elements.modelSettingsButton.setAttribute('aria-label', description);
    }
    if (view?.approvalMode) {
      elements.modelSettingsButton.title += ' · Approval profile';
      elements.modelSettingsButton.setAttribute('aria-label', `${elements.modelSettingsButton.getAttribute('aria-label')}, approval profile`);
    }
    renderMutationState();
  }

  let modelTransition: ViewTransition | undefined;
  let modelSettingsOpen = false;

  function setModelSettingsOpen(open: boolean) {
    if (open === modelSettingsOpen) return;
    modelSettingsOpen = open;
    approvalButton?.setAttribute('aria-expanded', String(open));
    if (open) {
      blurActiveEditableOnMobile();
      approvalDiscoveryError = '';
      renderApprovalMode();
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
    if (!elements.modelSelectEl.value && activeKey && !activeSessionState(state)?.capabilities?.modelPreparation) {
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
    const sessionId = state.currentSessionId, key = operationKey(sessionId);
    if (refreshCatalog) await prepareModels(sessionId);
    if (sessionId !== state.currentSessionId || operationKey(sessionId) !== key) return;
    const params = new URLSearchParams();
    if (sessionId) params.set("sessionId", sessionId);
    if (refreshCatalog) params.set("refresh", "1");
    if (force) params.set("force", "1");
    const query = params.size ? `?${params}` : "";
    const request = sessionState.captureSnapshotRequest(sessionId);
    const res = await fetch(`/api/models${query}`, { headers: api.headers(), cache: refreshCatalog ? "no-store" : "default" });
    if (!res.ok) throw new Error(await responseErrorMessage(res, 'Unable to load models'));
    const data = await res.json();
    if (sessionId !== state.currentSessionId || operationKey(sessionId) !== key) return;
    const view = sessionState.applySnapshot({ sessionId, cwd: data.cwd || "", ...('approvalMode' in data ? { approvalMode: data.approvalMode } : {}), model: data.current, pendingModel: data.pendingModel ?? null, thinkingLevel: data.thinkingLevel, thinkingLevels: data.thinkingLevels, ...(typeof data.creationRevision === 'number' ? { creationRevision: data.creationRevision, modelSelectionInvalid: data.modelSelectionInvalid === true } : {}) }, { request });
    if (!view) return;
    if (sessionId !== state.currentSessionId) return;
    populateModelSelect(data.models || [], data.pendingModel ? modelKey(data.pendingModel) : state.currentModelKey);
    updateThinkingOptions(data.thinkingLevels || [state.currentThinkingLevel]);
    if (refreshCatalog && data.catalogRefreshFailed) throw new Error("Model catalog refresh failed");
  }

  async function setModelFromControls(changedThinking = false) {
    const [provider, ...idParts] = elements.modelSelectEl.value.split("/");
    const id = idParts.join("/");
    if (!provider || !id) return;
    const sessionId = state.currentSessionId;
    const capabilities = activeSessionState(state)?.capabilities;
    // A model change may replace the complete reasoning catalog. Do not carry
    // the old model's value into a native selection; wait for its new choices.
    const includeThinking = capabilities?.modelScopedThinking ? changedThinking : capabilities?.thinkingLevel !== false;
    const key = operationKey(sessionId), finish = beginMutation(sessionId);
    try {
      const request = sessionState.captureSnapshotRequest(sessionId);
      const res = await fetch("/api/model", {
        method: "POST",
        headers: api.headers(),
        body: JSON.stringify({ sessionId, provider, id, ...(activeSessionState(state)?.isCreationDraft ? { creationRevision: activeSessionState(state)?.creationRevision } : {}), ...(includeThinking ? { thinkingLevel: elements.thinkingSelectEl.value } : {}) }),
      });
      if (!res.ok) throw new Error(await responseErrorMessage(res, 'Unable to change model'));
      const data = await res.json();
      const view = sessionState.applySnapshot(data, { request });
      if (!view) return;
      if (sessionId !== state.currentSessionId) return;
      updateThinkingOptions(data.thinkingLevels || [data.thinkingLevel]);
      await refreshModels();
    } catch (error) {
      if (sessionId === state.currentSessionId && operationKey(sessionId) === key) {
        addMessage("system", error instanceof Error ? error.message : String(error), "error");
        await refreshModels().catch(() => undefined);
      }
    } finally {
      finish();
    }
  }

  function init() {
    approvalButton = document.createElement('button');
    approvalButton.id = 'approvalProfilesButton';
    approvalButton.type = 'button';
    approvalButton.className = 'approvalProfilesButton';
    approvalButton.hidden = true;
    approvalButton.setAttribute('aria-haspopup', 'dialog');
    approvalButton.setAttribute('aria-controls', 'modelSettingsPopover');
    elements.modelSettingsButton.after(approvalButton);
    const openApprovals = () => {
      const open = !modelSettingsOpen;
      setModelSettingsOpen(open);
      if (!open) return;
      elements.modelSettingsPopover.querySelector<HTMLElement>('.modelApproval')?.scrollIntoView?.({ block: 'nearest' });
    };
    const consumeApprovalClick = bindCompactInactiveAction(approvalButton, elements.formEl, openApprovals, { stopPropagation: true, minIntervalMs: 0 });
    approvalButton.addEventListener('click', event => {
      event.stopPropagation();
      if (!consumeApprovalClick(event)) openApprovals();
    });
    const content = document.createElement("div");
    content.className = "modelSettingsContent";
    content.append(...Array.from(elements.modelSettingsPopover.childNodes));
    elements.modelSettingsPopover.append(content);
    picker = createModelPicker(elements.modelSelectEl, () => setModelSettingsOpen(false), async (force) => {
      const key = operationKey();
      approvalDiscoveryError = '';
      try {
        await refreshModels(true, force);
        if (operationKey() === key && !activeSessionState(state)?.approvalMode) {
          approvalDiscoveryError = 'This session did not offer any approval profiles. Reopen Approvals to check again.';
        }
      } catch (error) {
        if (operationKey() === key) approvalDiscoveryError = error instanceof Error ? error.message : String(error);
        throw error;
      } finally { renderApprovalMode(); }
    }, () => activeSessionState(state)?.isCreationDraft === true && activeSessionState(state)?.capabilities?.modelScopedThinking === true);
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
      if (!elements.modelSettingsPopover.hidden && !elements.modelControl.contains(event.target as Node) && !approvalButton?.contains(event.target as Node)) setModelSettingsOpen(false);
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
      setModelFromControls(true);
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
