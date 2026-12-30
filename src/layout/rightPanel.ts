import { blurActiveEditableOnMobile } from "../app/focus.js";
import { attachResizeHandle, type ResizeHandleDrag } from "./resizeHandle.js";
import { panelPaneModeQuery } from "./responsive.js";

export type AppPanelSide = "left" | "right";

export type AppPanelRegistration = {
  id: string;
  side?: AppPanelSide;
  panel: HTMLElement;
  trigger?: HTMLElement;
  backdrop?: HTMLElement;
  closeButton?: HTMLElement;
  width?: string;
  minWidth?: number;
  maxWidth?: number;
  activeClass?: string;
  closeOnEscape?: boolean;
  canCloseOnEscape?: () => boolean;
  onEscape?: () => boolean;
  onBeforeOpen?: () => void;
  onOpen?: () => void;
  onBeforeClose?: () => void;
  onClose?: () => void;
  focusOnOpen?: HTMLElement | (() => HTMLElement | undefined);
  focusOnClose?: HTMLElement | (() => HTMLElement | undefined);
};

export type AppPanelHandle = {
  id: string;
  side: AppPanelSide;
  open: () => void;
  close: (focusTrigger?: boolean) => void;
  toggle: () => void;
  setOpen: (open: boolean) => void;
  isOpen: () => boolean;
};

export type AppPanelManager = {
  register: (registration: AppPanelRegistration) => AppPanelHandle;
  closeActive: () => void;
  /** Open a registered panel by id, as its trigger would. Unknown ids are ignored. */
  open: (id: string) => void;
  activeId: (side?: AppPanelSide) => string | undefined;
  isOpen: (id: string) => boolean;
};

export type RightPanelRegistration = AppPanelRegistration;
export type RightPanelHandle = AppPanelHandle;
export type RightPanelManager = AppPanelManager;

type RegisteredPanel = AppPanelRegistration & {
  side: AppPanelSide;
  activeClass: string;
  currentWidth?: string;
  widthBeforeMaximize?: string;
  maximized?: boolean;
};

// Width determines whether panels share the screen. The visual viewport height
// shrinks when a software keyboard opens and must not turn a split pane into an overlay.
const multiSideQuery = "(min-width: 1280px)";
const defaultMinWidth = 280;
const defaultMaxWidth = 980;
const minChatWidth = 360;
const maximizeDragThreshold = 0.78;
const closeDragThreshold = 0.18;
const dragEdgeThreshold = 48;
const keyboardResizeStep = 16;
const keyboardResizeLargeStep = 64;
const panelHistoryStateKey = "piWebPanels";

type PanelHistoryState = Record<string, unknown> & { [panelHistoryStateKey]?: string[] };

function historyState(): PanelHistoryState {
  return history.state && typeof history.state === "object" ? history.state as PanelHistoryState : {};
}

function resolveElement(value?: HTMLElement | (() => HTMLElement | undefined)) {
  return typeof value === "function" ? value() : value;
}

function focusElement(element?: HTMLElement) {
  if (!element || element.hidden || !element.isConnected) return;
  element.focus({ preventScroll: true });
}

function storageKey(id: string) {
  return `pi-web.layout.panel-width.${id}`;
}

function readStoredWidth(id: string) {
  try {
    const value = localStorage.getItem(storageKey(id));
    return value && /^\d+(?:\.\d+)?px$/.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function storeWidth(id: string, width: string) {
  try {
    localStorage.setItem(storageKey(id), width);
  } catch {
    // Ignore storage failures.
  }
}

function panelWidth(registration: RegisteredPanel) {
  const configured = registration.currentWidth
    || readStoredWidth(registration.id)
    || registration.width
    || registration.panel.dataset.panelWidth
    || registration.panel.dataset.rightPanelWidth
    || getComputedStyle(registration.panel).getPropertyValue("--app-side-panel-width").trim()
    || (registration.side === "left" ? "360px" : "420px");
  const pixelWidth = /^(\d+(?:\.\d+)?)px$/.exec(configured);
  if (!pixelWidth) return configured;
  const min = registration.minWidth ?? defaultMinWidth;
  const max = registration.maxWidth ?? defaultMaxWidth;
  return `${Math.min(Math.max(Number(pixelWidth[1]), min), max)}px`;
}

function oppositeSide(side: AppPanelSide): AppPanelSide {
  return side === "left" ? "right" : "left";
}

export function createAppPanelManager(): AppPanelManager {
  const registrations = new Map<string, RegisteredPanel>();
  const active: Partial<Record<AppPanelSide, RegisteredPanel>> = {};
  let lastOpenedSide: AppPanelSide | undefined;

  const paneMode = window.matchMedia(panelPaneModeQuery);
  const multiSideMode = window.matchMedia(multiSideQuery);

  // One handle per side, shared by every panel that opens there. It lives on
  // the body, not inside the panel, so a panel that clips its own overflow
  // cannot clip its handle.
  const resizeHandles: Partial<Record<AppPanelSide, HTMLDivElement>> = {};

  function resizeHandleFor(side: AppPanelSide) {
    const existing = resizeHandles[side];
    if (existing) return existing;
    const handle = document.createElement("div");
    // The readout sits on the chat side of the line.
    handle.className = `appPanelResizeHandle appPanelResizeHandle--${side}${side === "right" ? " resizeHandle--readoutBefore" : ""}`;
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "vertical");
    handle.setAttribute("aria-label", `Resize ${side} panel`);
    handle.title = "Resize panel. Drag to the screen edge to maximize.";
    handle.hidden = true;
    attachResizeHandle(handle, {
      start: (event) => {
        const registration = active[side];
        return registration ? beginResize(registration, event) : undefined;
      },
      nudge: (direction, large) => {
        const registration = active[side];
        if (registration) nudgeWidth(registration, direction, large);
      },
      activate: () => {
        const registration = active[side];
        if (registration && paneMode.matches) togglePanelMaximized(registration);
      },
    });
    document.body.append(handle);
    resizeHandles[side] = handle;
    return handle;
  }

  function syncResizeHandle(side: AppPanelSide, registration?: RegisteredPanel) {
    const handle = resizeHandles[side];
    if (!handle) return;
    handle.hidden = !registration;
    if (!registration) return;
    if (registration.panel.id) handle.setAttribute("aria-controls", registration.panel.id);
    else handle.removeAttribute("aria-controls");
    // The configured width, not the measured one: the panel may still be animating toward it.
    const configured = /^(\d+(?:\.\d+)?)px$/.exec(panelWidth(registration));
    const width = Math.round(registration.maximized || !configured
      ? registration.panel.getBoundingClientRect().width
      : Math.min(Number(configured[1]), window.innerWidth));
    handle.setAttribute("aria-valuenow", String(width));
    handle.setAttribute("aria-valuemin", String(registration.minWidth ?? defaultMinWidth));
    handle.setAttribute("aria-valuemax", String(Math.round(clampWidth(registration, Number.POSITIVE_INFINITY))));
    handle.setAttribute("aria-valuetext", registration.maximized ? "Maximized" : `${width} pixels`);
  }

  function setBodyPanelState(side: AppPanelSide, registration?: RegisteredPanel) {
    const className = side === "left" ? "appLeftPanelOpen" : "appRightPanelOpen";
    const dataName = side === "left" ? "leftPanel" : "rightPanel";
    const widthProperty = side === "left" ? "--app-side-left-active-width" : "--app-side-right-active-width";

    document.body.classList.toggle(className, Boolean(registration));
    if (registration) {
      document.body.dataset[dataName] = registration.id;
      document.body.style.setProperty(widthProperty, panelWidth(registration));
    } else {
      delete document.body.dataset[dataName];
      document.body.style.removeProperty(widthProperty);
    }
    document.body.classList.toggle("appPanelOpen", Boolean(active.left || active.right));
    syncResizeHandle(side, registration);
  }

  function setTriggerState(registration: RegisteredPanel, open: boolean) {
    registration.trigger?.classList.toggle(registration.activeClass, open);
    registration.trigger?.setAttribute("aria-expanded", String(open));
  }

  function setPanelMaximized(registration: RegisteredPanel, maximized: boolean) {
    if (registration.maximized === maximized) return;
    if (maximized) {
      const other = active[oppositeSide(registration.side)];
      if (other?.maximized) setPanelMaximized(other, false);
      registration.widthBeforeMaximize = registration.currentWidth || panelWidth(registration);
    }
    registration.maximized = maximized;
    registration.panel.classList.toggle("appSidePanel--maximized", maximized);
    document.body.classList.toggle(registration.side === "left" ? "appLeftPanelMaximized" : "appRightPanelMaximized", maximized);
    syncResizeHandle(registration.side, active[registration.side]);
  }

  function togglePanelMaximized(registration: RegisteredPanel) {
    if (registration.maximized) {
      setPanelMaximized(registration, false);
      if (registration.widthBeforeMaximize) registration.currentWidth = registration.widthBeforeMaximize;
      setBodyPanelState(registration.side, registration);
      return;
    }
    setPanelMaximized(registration, true);
  }

  function closeRegistration(registration: RegisteredPanel, focusTrigger = true) {
    if (registration.panel.hidden) return;
    registration.onBeforeClose?.();
    setPanelMaximized(registration, false);
    registration.panel.hidden = true;
    if (registration.backdrop) registration.backdrop.hidden = true;
    setTriggerState(registration, false);
    if (active[registration.side]?.id === registration.id) {
      active[registration.side] = undefined;
      setBodyPanelState(registration.side, undefined);
    }
    registration.onClose?.();
    if (focusTrigger) focusElement(resolveElement(registration.focusOnClose) || registration.trigger);
  }

  function activePanelIds() {
    return ([active.left, active.right].filter(Boolean) as RegisteredPanel[]).map((registration) => registration.id);
  }

  function replacePanelHistoryState() {
    history.replaceState({ ...historyState(), [panelHistoryStateKey]: activePanelIds() }, "");
  }

  function closeRegistrationFromUi(registration: RegisteredPanel, focusTrigger = true) {
    closeRegistration(registration, focusTrigger);
    replacePanelHistoryState();
  }

  function closeOppositeIfNeeded(side: AppPanelSide) {
    if (multiSideMode.matches) return;
    const other = active[oppositeSide(side)];
    if (other) closeRegistration(other, false);
  }

  function openRegistration(registration: RegisteredPanel) {
    const sameSide = active[registration.side];
    if (sameSide && sameSide.id !== registration.id) closeRegistration(sameSide, false);
    closeOppositeIfNeeded(registration.side);
    if (!registration.panel.hidden) return;

    blurActiveEditableOnMobile();
    registration.onBeforeOpen?.();
    active[registration.side] = registration;
    lastOpenedSide = registration.side;
    registration.panel.hidden = false;
    if (registration.backdrop) registration.backdrop.hidden = false;
    setBodyPanelState(registration.side, registration);
    setTriggerState(registration, true);
    registration.onOpen?.();
    focusElement(resolveElement(registration.focusOnOpen));
  }

  function openRegistrationFromUi(registration: RegisteredPanel) {
    if (!registration.panel.hidden) return;
    replacePanelHistoryState();
    openRegistration(registration);
    history.pushState({ ...historyState(), [panelHistoryStateKey]: activePanelIds() }, "");
  }

  function enforceLayoutMode() {
    if (multiSideMode.matches || !(active.left && active.right)) return;
    const sideToClose: AppPanelSide = lastOpenedSide === "left" ? "right" : "left";
    const registration = active[sideToClose];
    if (registration) closeRegistration(registration, false);
  }

  function updateActiveWidths() {
    if (active.left) setBodyPanelState("left", active.left);
    if (active.right) setBodyPanelState("right", active.right);
  }

  function clampWidth(registration: RegisteredPanel, desired: number) {
    const other = active[oppositeSide(registration.side)];
    const otherWidth = other && !other.maximized ? other.panel.getBoundingClientRect().width : 0;
    const maxAvailable = Math.max(defaultMinWidth, window.innerWidth - otherWidth - minChatWidth);
    const min = registration.minWidth ?? defaultMinWidth;
    const max = Math.min(registration.maxWidth ?? defaultMaxWidth, maxAvailable);
    return Math.min(Math.max(desired, min), Math.max(min, max));
  }

  function shouldMaximizeFromDrag(registration: RegisteredPanel, desired: number, clientX: number) {
    if (registration.side === "right" && clientX <= dragEdgeThreshold) return true;
    if (registration.side === "left" && clientX >= window.innerWidth - dragEdgeThreshold) return true;
    return desired >= window.innerWidth * maximizeDragThreshold;
  }

  function shouldCloseFromDrag(registration: RegisteredPanel, desired: number, clientX: number) {
    if (registration.side === "right" && clientX >= window.innerWidth - dragEdgeThreshold) return true;
    if (registration.side === "left" && clientX <= dragEdgeThreshold) return true;
    return desired <= window.innerWidth * closeDragThreshold;
  }

  function previewDragWidth(desired: number) {
    return Math.min(Math.max(desired, 0), window.innerWidth);
  }

  function beginResize(registration: RegisteredPanel, event: PointerEvent): ResizeHandleDrag | undefined {
    if (!paneMode.matches || registration.panel.hidden) return undefined;
    const startX = event.clientX;
    const startWidth = registration.panel.getBoundingClientRect().width;
    let lastDesired = startWidth;
    let lastClientX = startX;
    document.body.classList.add("appPanelResizing");

    return {
      move(moveEvent) {
        const delta = moveEvent.clientX - startX;
        const desired = registration.side === "left" ? startWidth + delta : startWidth - delta;
        lastDesired = desired;
        lastClientX = moveEvent.clientX;
        const willClose = shouldCloseFromDrag(registration, desired, moveEvent.clientX);
        const willMaximize = shouldMaximizeFromDrag(registration, desired, moveEvent.clientX);
        setPanelMaximized(registration, false);
        registration.currentWidth = `${Math.round(previewDragWidth(desired))}px`;
        registration.panel.classList.toggle("appSidePanel--closePreview", willClose);
        registration.panel.classList.toggle("appSidePanel--maximizePreview", willMaximize);
        setBodyPanelState(registration.side, registration);
        // Say what releasing here will do: the preview is not clamped, and close wins over maximize.
        if (willClose) return "Close";
        if (willMaximize) return "Maximize";
        return `${Math.round(clampWidth(registration, desired))}px`;
      },
      end() {
        registration.panel.classList.remove("appSidePanel--closePreview", "appSidePanel--maximizePreview");
        document.body.classList.remove("appPanelResizing");

        if (shouldCloseFromDrag(registration, lastDesired, lastClientX)) {
          closeRegistrationFromUi(registration);
          return;
        }

        if (shouldMaximizeFromDrag(registration, lastDesired, lastClientX)) {
          setPanelMaximized(registration, true);
          return;
        }

        setPanelMaximized(registration, false);
        commitWidth(registration, lastDesired);
      },
    };
  }

  function commitWidth(registration: RegisteredPanel, desired: number) {
    const nextWidth = `${Math.round(clampWidth(registration, desired))}px`;
    registration.currentWidth = nextWidth;
    storeWidth(registration.id, nextWidth);
    setBodyPanelState(registration.side, registration);
  }

  /** Arrow keys on the focused handle move the edge the way the arrow points. */
  function nudgeWidth(registration: RegisteredPanel, direction: -1 | 1, large: boolean) {
    if (!paneMode.matches || registration.panel.hidden) return;
    const step = (large ? keyboardResizeLargeStep : keyboardResizeStep) * direction;
    const width = registration.panel.getBoundingClientRect().width;
    setPanelMaximized(registration, false);
    commitWidth(registration, registration.side === "left" ? width + step : width - step);
  }

  function register(registration: AppPanelRegistration): AppPanelHandle {
    const side = registration.side || "right";
    const registered: RegisteredPanel = {
      ...registration,
      side,
      activeClass: registration.activeClass || "active",
      currentWidth: readStoredWidth(registration.id),
    };
    registrations.set(registered.id, registered);

    registered.panel.classList.add("appSidePanel", `appSidePanel--${side}`);
    // Keep the old class name as an alias for callers/styles that still refer to right panels.
    if (side === "right") registered.panel.classList.add("appRightPanel");
    registered.backdrop?.classList.add("appPanelBackdrop");
    registered.backdrop?.classList.add("appRightPanelBackdrop");
    registered.trigger?.setAttribute("aria-expanded", String(!registered.panel.hidden));
    if (registered.panel.id) registered.trigger?.setAttribute("aria-controls", registered.panel.id);
    resizeHandleFor(side);

    const handle: AppPanelHandle = {
      id: registered.id,
      side,
      open: () => openRegistrationFromUi(registered),
      close: (focusTrigger = true) => closeRegistrationFromUi(registered, focusTrigger),
      toggle: () => {
        if (registered.panel.hidden) openRegistrationFromUi(registered);
        else closeRegistrationFromUi(registered);
      },
      setOpen: (open) => open ? openRegistrationFromUi(registered) : closeRegistrationFromUi(registered),
      isOpen: () => !registered.panel.hidden,
    };

    registered.trigger?.addEventListener("click", handle.toggle);
    registered.closeButton?.addEventListener("click", () => handle.close());
    registered.backdrop?.addEventListener("click", () => handle.close());

    return handle;
  }

  window.addEventListener("keydown", (event) => {
    const activePanel = (lastOpenedSide ? active[lastOpenedSide] : undefined) || active.right || active.left;
    if (event.key !== "Escape" || !activePanel || event.defaultPrevented) return;
    // A dialog opened over the panel owns its Escape; never close the pane below it.
    if (document.querySelector('dialog[open], [aria-modal="true"]:not([hidden])')) return;
    if (activePanel.onEscape?.()) {
      event.preventDefault();
      return;
    }
    if (activePanel.closeOnEscape === false || activePanel.canCloseOnEscape?.() === false) return;
    event.preventDefault();
    closeRegistrationFromUi(activePanel);
  });

  window.addEventListener("popstate", (event) => {
    const state = event.state && typeof event.state === "object" ? event.state as PanelHistoryState : {};
    const panelsToKeep = new Set(Array.isArray(state[panelHistoryStateKey]) ? state[panelHistoryStateKey] : []);
    for (const side of ["left", "right"] as const) {
      const registration = active[side];
      // History navigation returns focus to the panel trigger just like an explicit close.
      if (registration && !panelsToKeep.has(registration.id)) closeRegistration(registration);
    }
    for (const id of panelsToKeep) {
      const registration = registrations.get(id);
      if (registration?.panel.hidden) openRegistration(registration);
    }
  });

  paneMode.addEventListener("change", updateActiveWidths);
  multiSideMode.addEventListener("change", () => {
    enforceLayoutMode();
    updateActiveWidths();
  });
  window.addEventListener("resize", updateActiveWidths);

  return {
    register,
    closeActive: () => {
      const activePanel = (lastOpenedSide ? active[lastOpenedSide] : undefined) || active.right || active.left;
      if (activePanel) closeRegistrationFromUi(activePanel);
    },
    open: (id) => {
      const registration = registrations.get(id);
      if (registration) openRegistrationFromUi(registration);
    },
    activeId: (side) => side ? active[side]?.id : active.right?.id || active.left?.id,
    isOpen: (id) => registrations.get(id)?.panel.hidden === false,
  };
}

export const createRightPanelManager = createAppPanelManager;
