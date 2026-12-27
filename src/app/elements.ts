export type AppElements = {
  messagesEl: HTMLDivElement;
  statusTitleEl: HTMLSpanElement;
  copySessionLinkButton: HTMLButtonElement;
  statusPathEl: HTMLSpanElement;
  activityStatusEl: HTMLSpanElement;
  connectionStatusEl: HTMLSpanElement;
  formEl: HTMLFormElement;
  pendingMessagesEl: HTMLElement;
  extensionFooterEl: HTMLDivElement;
  contextMeterEl: HTMLButtonElement;
  contextMeterFillEl: HTMLSpanElement;
  runtimeStatusEl: HTMLSpanElement;
  contextMeterLabelEl: HTMLSpanElement;
  contextMeterPopoverEl: HTMLDivElement;
  promptEl: HTMLTextAreaElement;
  slashCommandsEl: HTMLDivElement;
  primaryButton: HTMLButtonElement;
  stopButton: HTMLButtonElement;
  sessionButton: HTMLButtonElement;
  expandButton: HTMLButtonElement;
  sessionDrawer: HTMLElement;
  sessionBackdrop: HTMLDivElement;
  sessionCloseButton: HTMLButtonElement;
  sessionDrawerSettingsButton: HTMLButtonElement;
  sessionDrawerInfoButton: HTMLButtonElement;
  sessionNewButton: HTMLButtonElement;
  sessionListEl: HTMLDivElement;
  sessionBarEl: HTMLDivElement;
  queueToggle: HTMLButtonElement;
  composerExtensionInputs: HTMLDivElement;
  attachButton: HTMLButtonElement;
  imageInput: HTMLInputElement;
  attachmentsEl: HTMLDivElement;
  modelControl: HTMLDivElement;
  modelSettingsButton: HTMLButtonElement;
  modelSettingsLabel: HTMLSpanElement;
  modelSettingsThinking: HTMLSpanElement;
  modelSettingsPopover: HTMLDivElement;
  modelSelectEl: HTMLSelectElement;
  thinkingSelectEl: HTMLSelectElement;
  headerActionsEl: HTMLSpanElement;
  titleBarEl: HTMLElement;
  titleBarLeftEl: HTMLDivElement;
  titleBarCentreEl: HTMLDivElement;
  titleBarRightEl: HTMLDivElement;
  newSessionHeaderButton: HTMLButtonElement;
  conversationTreeButton: HTMLButtonElement;
  filesButton: HTMLButtonElement;
  filesPanel: HTMLElement;
  gitButton: HTMLButtonElement;
  currentSessionBucketButton: HTMLButtonElement;
  settingsButton: HTMLButtonElement;
  zenButton: HTMLButtonElement;
  zenExitButton: HTMLButtonElement;
  settingsPanel: HTMLElement;
  settingsBackdrop: HTMLDivElement;
  settingsCloseButton: HTMLButtonElement;
  settingDensitySelect: HTMLSelectElement;
  settingLoadingAnimationSelect: HTMLSelectElement;
  settingAccentMenuButton: HTMLButtonElement;
  settingAccentMenuName: HTMLSpanElement;
  settingAccentMenuValue: HTMLSpanElement;
  settingAccentPopover: HTMLDivElement;
  settingAccentColorInput: HTMLInputElement;
  settingAccentPreviewButton: HTMLButtonElement;
  settingAccentCancelButton: HTMLButtonElement;
  settingAccentApplyButton: HTMLButtonElement;
  settingQueueModeSelect: HTMLSelectElement;
  settingComposerExpandedCheckbox: HTMLInputElement;
  settingRunNotificationsCheckbox: HTMLInputElement;
  settingCompletionSoundCheckbox: HTMLInputElement;
  settingCompletionVibrationCheckbox: HTMLInputElement;
  settingRunNotificationsStatus: HTMLParagraphElement;
  settingRunNotificationsTestButton: HTMLButtonElement;
  settingDefaultBucketColorSelect: HTMLSelectElement;
  settingPinNewSessionsCheckbox: HTMLInputElement;
  settingModelDefaultsValue: HTMLSpanElement;
  settingSaveModelDefaultsButton: HTMLButtonElement;
  settingClearModelDefaultsButton: HTMLButtonElement;
  settingHelperModelSelect: HTMLSelectElement;
  extensionStatusBadge: HTMLSpanElement;
  extensionStatusMessage: HTMLParagraphElement;
  extensionStatusDetails: HTMLDivElement;
  extensionReloadButton: HTMLButtonElement;
  waitingSessionsEl: HTMLElement;
  settingsStatusEl: HTMLSpanElement;
  extensionSettingsContainer: HTMLElement;
  securitySettings: HTMLElement;
  gitPanel: HTMLElement;
  emptyCwdChooserEl: HTMLDivElement;
  emptyCwdPathEl: HTMLSpanElement;
  emptyCwdButton: HTMLButtonElement;
};

export function requiredElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing required DOM node: ${selector}`);
  return element;
}

export function getAppElements(): AppElements {
  return {
    messagesEl: requiredElement<HTMLDivElement>("#messages"),
    statusTitleEl: requiredElement<HTMLSpanElement>("#statusTitle"),
    copySessionLinkButton: requiredElement<HTMLButtonElement>("#copySessionLinkButton"),
    statusPathEl: requiredElement<HTMLSpanElement>("#statusPath"),
    activityStatusEl: requiredElement<HTMLSpanElement>("#activityStatus"),
    connectionStatusEl: requiredElement<HTMLSpanElement>("#connectionStatus"),
    formEl: requiredElement<HTMLFormElement>("#promptForm"),
    pendingMessagesEl: requiredElement<HTMLElement>("#pendingMessages"),
    extensionFooterEl: requiredElement<HTMLDivElement>("#extensionFooter"),
    contextMeterEl: requiredElement<HTMLButtonElement>("#contextMeter"),
    contextMeterFillEl: requiredElement<HTMLSpanElement>("#contextMeterFill"),
    runtimeStatusEl: requiredElement<HTMLSpanElement>("#runtimeStatus"),
    contextMeterLabelEl: requiredElement<HTMLSpanElement>("#contextMeterLabel"),
    contextMeterPopoverEl: requiredElement<HTMLDivElement>("#contextMeterPopover"),
    promptEl: requiredElement<HTMLTextAreaElement>("#prompt"),
    slashCommandsEl: requiredElement<HTMLDivElement>("#slashCommands"),
    primaryButton: requiredElement<HTMLButtonElement>("#primaryButton"),
    stopButton: requiredElement<HTMLButtonElement>("#stopButton"),
    sessionButton: requiredElement<HTMLButtonElement>("#sessionButton"),
    expandButton: requiredElement<HTMLButtonElement>("#expandButton"),
    sessionDrawer: requiredElement<HTMLElement>("#sessionDrawer"),
    sessionBackdrop: requiredElement<HTMLDivElement>("#sessionBackdrop"),
    sessionCloseButton: requiredElement<HTMLButtonElement>("#sessionCloseButton"),
    sessionDrawerSettingsButton: requiredElement<HTMLButtonElement>("#sessionDrawerSettingsButton"),
    sessionDrawerInfoButton: requiredElement<HTMLButtonElement>("#sessionDrawerInfoButton"),
    sessionNewButton: requiredElement<HTMLButtonElement>("#sessionNewButton"),
    sessionListEl: requiredElement<HTMLDivElement>("#sessionList"),
    sessionBarEl: requiredElement<HTMLDivElement>("#sessionBar"),
    queueToggle: requiredElement<HTMLButtonElement>("#queueToggle"),
    composerExtensionInputs: requiredElement<HTMLDivElement>("#composerExtensionInputs"),
    attachButton: requiredElement<HTMLButtonElement>("#attachButton"),
    imageInput: requiredElement<HTMLInputElement>("#imageInput"),
    attachmentsEl: requiredElement<HTMLDivElement>("#attachments"),
    modelControl: requiredElement<HTMLDivElement>("#modelControl"),
    modelSettingsButton: requiredElement<HTMLButtonElement>("#modelSettingsButton"),
    modelSettingsLabel: requiredElement<HTMLSpanElement>("#modelSettingsLabel"),
    modelSettingsThinking: requiredElement<HTMLSpanElement>("#modelSettingsThinking"),
    modelSettingsPopover: requiredElement<HTMLDivElement>("#modelSettingsPopover"),
    modelSelectEl: requiredElement<HTMLSelectElement>("#modelSelect"),
    thinkingSelectEl: requiredElement<HTMLSelectElement>("#thinkingSelect"),
    headerActionsEl: requiredElement<HTMLSpanElement>("#headerActions"),
    titleBarEl: requiredElement<HTMLElement>("#titleBar"),
    titleBarLeftEl: requiredElement<HTMLDivElement>("#titleBarLeft"),
    titleBarCentreEl: requiredElement<HTMLDivElement>("#titleBarCentre"),
    titleBarRightEl: requiredElement<HTMLDivElement>("#titleBarRight"),
    newSessionHeaderButton: requiredElement<HTMLButtonElement>("#newSessionHeaderButton"),
    conversationTreeButton: requiredElement<HTMLButtonElement>("#conversationTreeButton"),
    filesButton: requiredElement<HTMLButtonElement>("#filesButton"),
    filesPanel: requiredElement<HTMLElement>("#filesPanel"),
    gitButton: requiredElement<HTMLButtonElement>("#gitButton"),
    currentSessionBucketButton: requiredElement<HTMLButtonElement>("#currentSessionBucketButton"),
    settingsButton: requiredElement<HTMLButtonElement>("#settingsButton"),
    zenButton: requiredElement<HTMLButtonElement>("#zenButton"),
    zenExitButton: requiredElement<HTMLButtonElement>("#zenExitButton"),
    settingsPanel: requiredElement<HTMLElement>("#settingsPanel"),
    settingsBackdrop: requiredElement<HTMLDivElement>("#settingsBackdrop"),
    settingsCloseButton: requiredElement<HTMLButtonElement>("#settingsCloseButton"),
    settingDensitySelect: requiredElement<HTMLSelectElement>("#settingDensitySelect"),
    settingLoadingAnimationSelect: requiredElement<HTMLSelectElement>("#settingLoadingAnimationSelect"),
    settingAccentMenuButton: requiredElement<HTMLButtonElement>("#settingAccentMenuButton"),
    settingAccentMenuName: requiredElement<HTMLSpanElement>("#settingAccentMenuName"),
    settingAccentMenuValue: requiredElement<HTMLSpanElement>("#settingAccentMenuValue"),
    settingAccentPopover: requiredElement<HTMLDivElement>("#settingAccentPopover"),
    settingAccentColorInput: requiredElement<HTMLInputElement>("#settingAccentColorInput"),
    settingAccentPreviewButton: requiredElement<HTMLButtonElement>("#settingAccentPreviewButton"),
    settingAccentCancelButton: requiredElement<HTMLButtonElement>("#settingAccentCancelButton"),
    settingAccentApplyButton: requiredElement<HTMLButtonElement>("#settingAccentApplyButton"),
    settingQueueModeSelect: requiredElement<HTMLSelectElement>("#settingQueueModeSelect"),
    settingComposerExpandedCheckbox: requiredElement<HTMLInputElement>("#settingComposerExpandedCheckbox"),
    settingRunNotificationsCheckbox: requiredElement<HTMLInputElement>("#settingRunNotificationsCheckbox"),
    settingCompletionSoundCheckbox: requiredElement<HTMLInputElement>("#settingCompletionSoundCheckbox"),
    settingCompletionVibrationCheckbox: requiredElement<HTMLInputElement>("#settingCompletionVibrationCheckbox"),
    settingRunNotificationsStatus: requiredElement<HTMLParagraphElement>("#settingRunNotificationsStatus"),
    settingRunNotificationsTestButton: requiredElement<HTMLButtonElement>("#settingRunNotificationsTestButton"),
    settingDefaultBucketColorSelect: requiredElement<HTMLSelectElement>("#settingDefaultBucketColorSelect"),
    settingPinNewSessionsCheckbox: requiredElement<HTMLInputElement>("#settingPinNewSessionsCheckbox"),
    settingModelDefaultsValue: requiredElement<HTMLSpanElement>("#settingModelDefaultsValue"),
    settingSaveModelDefaultsButton: requiredElement<HTMLButtonElement>("#settingSaveModelDefaultsButton"),
    settingClearModelDefaultsButton: requiredElement<HTMLButtonElement>("#settingClearModelDefaultsButton"),
    settingHelperModelSelect: requiredElement<HTMLSelectElement>("#settingHelperModelSelect"),
    extensionStatusBadge: requiredElement<HTMLSpanElement>("#extensionStatusBadge"),
    extensionStatusMessage: requiredElement<HTMLParagraphElement>("#extensionStatusMessage"),
    extensionStatusDetails: requiredElement<HTMLDivElement>("#extensionStatusDetails"),
    extensionReloadButton: requiredElement<HTMLButtonElement>("#extensionReloadButton"),
    waitingSessionsEl: requiredElement<HTMLElement>("#waitingSessions"),
    settingsStatusEl: requiredElement<HTMLSpanElement>("#settingsStatus"),
    extensionSettingsContainer: requiredElement<HTMLElement>("#extensionSettingsContainer"),
    securitySettings: requiredElement<HTMLElement>("#securitySettings"),
    gitPanel: requiredElement<HTMLElement>("#gitPanel"),
    emptyCwdChooserEl: requiredElement<HTMLDivElement>("#emptyCwdChooser"),
    emptyCwdPathEl: requiredElement<HTMLSpanElement>("#emptyCwdChooser .emptyCwdPath"),
    emptyCwdButton: requiredElement<HTMLButtonElement>("#emptyCwdChooser .emptyCwdButton"),
  };
}

/**
 * The height of whatever sits above the app, such as the installed app's
 * title bar row; 0 everywhere else. It is --app-top in base.css, which the
 * stylesheets use. A script that places something in window coordinates and
 * keeps it on screen must keep it below this, not below the window's edge.
 */
export function appTop() {
  try {
    return Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--app-top")) || 0;
  } catch {
    return 0;
  }
}

export function syncAppHeight() {
  // What sits above the app is not part of the app's height.
  const height = (window.visualViewport?.height || window.innerHeight) - appTop();
  document.documentElement.style.setProperty("--app-height", `${height}px`);
}

export function initAppHeightSync() {
  syncAppHeight();
  window.addEventListener("resize", syncAppHeight);
  window.visualViewport?.addEventListener("resize", syncAppHeight);
  window.visualViewport?.addEventListener("scroll", syncAppHeight);
}
