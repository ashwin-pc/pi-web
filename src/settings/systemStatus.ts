import type { ApiClient } from "../app/api.js";
import type { ConnectedClient } from "../../server/connectedClients.js";
import { deviceCountLabel, deviceListModel, type DeviceSignIn } from "./deviceList.js";
import type { SettingsSearchResult } from "./settingsSearch.js";
import { createRestartSettings } from "./restartSettings.js";
import { extensionInventoryRows, type ExtensionInventoryStatus } from "./extensionInventory.js";
import { appTop } from "../app/elements.js";

export type ExtensionLoadStatus = ExtensionInventoryStatus & {
  state: "loading" | "ready" | "degraded";
  attempt: number;
  durationMs?: number;
  extensionCount: number;
  errors: Array<{ path: string; error: string }>;
  runtimeErrors?: Array<{ path: string; event: string; error: string; timestamp: string }>;
  message: string;
};



export type StatusItem = "connection" | "server" | "extensions" | "devices" | "diagnostics";

/** Legacy System pages and current item ids share a single destination map. */
export function systemStatusDestination(page?: string): StatusItem | undefined {
  const destinations: Record<string, StatusItem> = {
    overview: "server",
    server: "server",
    "extension-health": "extensions",
    diagnostics: "diagnostics",
    connection: "connection",
    extensions: "extensions",
    devices: "devices",
  };
  return page && Object.hasOwn(destinations, page) ? destinations[page] : undefined;
}

export function shouldDismissStatusDrag(distance: number, cancelled: boolean) {
  return !cancelled && distance >= 80;
}

const items: Array<{ id: StatusItem; label: string; keywords: string }> = [
  { id: "connection", label: "Connection", keywords: "connected disconnected reconnect websocket" },
  { id: "server", label: "Server version and runtime", keywords: "restart server supervisor pi-web pi node host information" },
  { id: "extensions", label: "Extension health and reload", keywords: "extensions plugins errors retry recovery reload extensions" },
  { id: "devices", label: "Connected devices", keywords: "connected devices browsers sessions security" },
  { id: "diagnostics", label: "Debug report", keywords: "diagnostics debug report troubleshooting" },
];

export function createSystemStatus(options: {
  trigger: HTMLButtonElement;
  preferences: HTMLElement;
  api: ApiClient;
  onOpen: () => void;
  onServerVisibility: (active: boolean) => void;
  openPreferences: (pageId?: string) => void;
}) {
  const { trigger, api } = options;
  // Native dialogs are the app's existing modal primitive. The browser owns
  // focus containment, nested confirmation dialogs, Escape, and background inertness.
  const card = document.querySelector<HTMLDialogElement>("#systemStatusCard")!;
  const header = card.querySelector<HTMLElement>(".systemStatusHeader")!;
  const heading = card.querySelector<HTMLElement>("h2")!;
  const sections = new Map(items.map(item => [item.id, card.querySelector<HTMLDetailsElement>(`[data-status-item="${item.id}"]`)!]));
  const extensionStatusBadge = card.querySelector<HTMLElement>("#extensionStatusBadge")!;
  const extensionStatusMessage = card.querySelector<HTMLElement>("#extensionStatusMessage")!;
  const extensionReloadButton = card.querySelector<HTMLButtonElement>("#extensionReloadButton")!;
  const extensionStatusDetails = card.querySelector<HTMLElement>("#extensionStatusDetails")!;
  let extensionHealth: "loading" | "ready" | "degraded" = "loading";
  let disconnected = false;
  let serverVersion = "";
  let restartSettings: ReturnType<typeof createRestartSettings> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let generation = 0;
  let previousFocus: HTMLElement | undefined;
  let drag: { pointerId: number; x: number; y: number; distance: number; dragging: boolean } | undefined;
  let navigation = 0;

  function setValue(item: StatusItem, value: string) {
    card.querySelector<HTMLElement>(`[data-status-value="${item}"]`)!.textContent = value;
  }

  function updateSummary() {
    const status = disconnected ? "disconnected" : extensionHealth === "degraded" ? "extension-issue" : extensionHealth === "ready" ? "connected" : "checking";
    const label = status === "disconnected" ? "Disconnected" : status === "extension-issue" ? "Extension issue" : status === "connected" ? "Connected" : "Checking extensions";
    const accessibleName = `System: ${label}`;
    trigger.dataset.status = status;
    trigger.setAttribute("aria-label", accessibleName);
    trigger.title = accessibleName;
    const text = trigger.querySelector<HTMLElement>(".systemStatusText");
    if (text) text.textContent = serverVersion && status === "connected" ? `v${serverVersion}` : label;
    card.querySelector("#systemStatusSummary")!.textContent = label;
  }

  function setConnection(value: boolean, text?: string) {
    disconnected = value;
    setValue("connection", disconnected ? "Disconnected" : "Connected");
    card.querySelector("#systemStatusConnection")!.textContent = disconnected
      ? text || "Disconnected. Waiting to reconnect."
      : "Connected to the pi-web server. Session updates are live.";
    updateSummary();
  }

  function setSettingsLinks(entries: Array<{ id: string; title: string; loaded: boolean }>, onSelect: (id: string) => void) {
    const list = card.querySelector("#systemStatusExtensionLinks")!;
    list.replaceChildren(...entries.sort((a, b) => a.title.localeCompare(b.title)).map(entry => {
      const item = document.createElement("li");
      const link = document.createElement("button");
      link.type = "button";
      link.textContent = `${entry.title}${entry.loaded ? "" : " · Not loaded"} › Settings`;
      link.addEventListener("click", () => {
        close(false);
        onSelect(entry.id);
      });
      item.append(link);
      return item;
    }));
  }

  function renderExtensions(status: ExtensionLoadStatus) {
    extensionHealth = status.state;
    updateSummary();
    document.dispatchEvent(new CustomEvent("pi-web-extension-health", { detail: { state: status.state } }));
    const badge = extensionStatusBadge;
    badge.className = `extensionStatusBadge ${status.state}`;
    badge.textContent = status.state === "ready" ? "Ready" : status.state === "degraded" ? "Degraded" : "Loading…";
    extensionStatusMessage.textContent = status.message;
    extensionReloadButton.setAttribute("aria-disabled", String(status.state === "loading"));
    extensionReloadButton.setAttribute("aria-busy", String(status.state === "loading"));
    extensionStatusDetails.replaceChildren();

    const facts = document.createElement("div");
    const duration = typeof status.durationMs === "number" ? ` · ${status.durationMs}ms` : "";
    facts.textContent = `${status.extensionCount} loaded · attempt ${status.attempt}${duration}`;
    extensionStatusDetails.append(facts);
    for (const error of status.errors) {
      const row = document.createElement("div");
      row.className = "extensionStatusError";
      row.textContent = `${error.path}: ${error.error}`;
      extensionStatusDetails.append(row);
    }
    for (const error of status.runtimeErrors || []) {
      const row = document.createElement("div");
      row.className = "extensionStatusError";
      const time = Number.isNaN(Date.parse(error.timestamp)) ? error.timestamp : new Date(error.timestamp).toLocaleString();
      row.textContent = `${error.path} · ${error.event} · ${time}: ${error.error}`;
      extensionStatusDetails.append(row);
    }
    extensionStatusDetails.hidden = status.state === "ready" && status.errors.length === 0 && !status.runtimeErrors?.length;
    const inventory = card.querySelector("#systemStatusExtensionInventory")!;
    const rows = extensionInventoryRows(status);
    inventory.replaceChildren(...rows.map(extension => {
      const row = document.createElement("li");
      row.title = extension.path;
      row.textContent = `${extension.name} · ${extension.state}`;
      return row;
    }));
    const inventoryHint = card.querySelector<HTMLElement>("#systemStatusExtensionInventoryHint")!;
    inventoryHint.hidden = status.loadedExtensions !== undefined && rows.length > 0;
    inventoryHint.textContent = status.loadedExtensions === undefined ? "Loaded extension inventory unavailable from this server." : "No extensions loaded.";
    setValue("extensions", `${status.extensionCount} loaded · ${status.state === "ready" ? "Ready" : status.state === "degraded" ? "Degraded" : "Loading"}`);
  }

  function renderExtensionsUnsupported() {
    renderExtensions({ state: "ready", attempt: 0, extensionCount: 0, errors: [], loadedExtensions: [], message: "This agent does not support extensions." });
    extensionStatusBadge.textContent = "Not supported";
    extensionReloadButton.setAttribute("aria-disabled", "true");
    setValue("extensions", "Not supported by this agent");
  }

  function renderExtensionsError(error: unknown) {
    extensionHealth = "degraded";
    updateSummary();
    document.dispatchEvent(new CustomEvent("pi-web-extension-health", { detail: { state: "degraded" } }));
    extensionStatusBadge.className = "extensionStatusBadge degraded";
    extensionStatusBadge.textContent = "Unavailable";
    extensionStatusMessage.textContent = error instanceof Error ? error.message : String(error);
    extensionStatusDetails.hidden = true;
    extensionReloadButton.setAttribute("aria-disabled", "false");
    extensionReloadButton.setAttribute("aria-busy", "false");
    card.querySelector("#systemStatusExtensionInventory")!.replaceChildren();
    const hint = card.querySelector<HTMLElement>("#systemStatusExtensionInventoryHint")!;
    hint.hidden = false;
    hint.textContent = "Loaded extension inventory unavailable.";
    setValue("extensions", "Status unavailable");
  }

  function position() {
    if (!card.open) return;
    if (window.matchMedia("(max-width: 640px)").matches) {
      card.style.maxHeight = "";
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - card.offsetWidth - 8);
    const bottom = rect.width ? Math.max(8, window.innerHeight - rect.top + 8) : 56;
    card.style.left = `${left}px`;
    card.style.bottom = `${bottom}px`;
    card.style.maxHeight = `${Math.max(100, window.innerHeight - appTop() - bottom - 8)}px`;
  }

  function notifyServerVisibility() {
    options.onServerVisibility(card.open && sections.get("server")!.open);
  }
  sections.get("server")!.addEventListener("toggle", notifyServerVisibility);

  function stopDevicePolling() {
    // Collapsing Devices invalidates a poll in flight. When no poll was running, the only
    // request that can be in flight is the one made on open, which must still fill the line.
    if (!timer) return;
    generation++;
    clearInterval(timer);
    timer = undefined;
  }

  function updateDevicePolling() {
    if (!card.open || !sections.get("devices")!.open) {
      stopDevicePolling();
      return;
    }
    if (!timer) {
      timer = setInterval(() => {
        if (document.visibilityState === "visible") void refreshDevices();
      }, 12_000);
    }
  }
  sections.get("devices")!.addEventListener("toggle", updateDevicePolling);

  async function refreshDevices() {
    const owner = ++generation;
    const read = async <T,>(path: string) => {
      const response = await fetch(path, { headers: api.headers(), credentials: "same-origin" });
      if (!response.ok) throw new Error(`Devices unavailable (${response.status})`);
      return response.json() as Promise<T>;
    };
    const [security, connections] = await Promise.allSettled([
      read<{ sessions: DeviceSignIn[] }>("/api/auth/security"),
      read<{ clients: ConnectedClient[] }>("/api/connected-clients"),
    ]);
    if (!card.open || generation !== owner) return;
    const list = card.querySelector<HTMLElement>("#systemStatusDevices")!;
    if (security.status === "rejected") {
      setValue("devices", "Unavailable");
      list.textContent = security.reason instanceof Error ? security.reason.message : "Devices unavailable";
      return;
    }
    const model = deviceListModel(security.value.sessions || [], connections.status === "fulfilled" ? connections.value.clients : undefined);
    setValue("devices", deviceCountLabel(model));
    list.replaceChildren(...model.rows.map(row => {
      const item = document.createElement("li");
      item.textContent = `${row.name}${row.current ? " (this device)" : ""} · ${row.connected ? "Connected" : model.known ? "Not connected" : "Connection unknown"}${row.session ? ` · ${row.session.title}` : ""}`;
      return item;
    }));
    if (!model.rows.length) list.textContent = model.known ? "No connected devices" : "Connected devices unavailable";
  }

  function close(restoreFocus = true) {
    if (!card.open) return;
    stopDevicePolling();
    generation++;
    card.close();
    if (restoreFocus) {
      const preferencesHeading = options.preferences.querySelector<HTMLElement>(window.matchMedia("(max-width: 640px)").matches ? "#settingsMobileTitle" : ".settingsDesktopTitle");
      const fallback = !options.preferences.hidden ? preferencesHeading : trigger;
      const target = previousFocus?.isConnected && previousFocus !== document.body ? previousFocus : fallback;
      target?.focus({ preventScroll: true });
    }
  }
  function open(item?: StatusItem, opener?: HTMLElement) {
    const destination = ++navigation;
    if (item) {
      for (const [id, section] of sections) section.open = id === item;
    }
    if (!card.open) {
      previousFocus = opener || (document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
      card.showModal();
      trigger.setAttribute("aria-expanded", "true");
      trigger.classList.add("active");
      options.onOpen();
      void refreshDevices();
    }
    if (sections.get("devices")!.open) updateDevicePolling();
    position();
    notifyServerVisibility();
    if (item) {
      const summary = sections.get(item)!.querySelector("summary")!;
      summary.focus({ preventScroll: true });
      requestAnimationFrame(() => {
        if (!card.open || destination !== navigation) return;
        const body = card.querySelector<HTMLElement>(".systemStatusBody")!;
        body.scrollTop += summary.getBoundingClientRect().top - body.getBoundingClientRect().top;
      });
    } else heading.focus({ preventScroll: true });
  }
  card.addEventListener("close", () => {
    // The close event is queued. If the card was reopened before it ran, the card's state
    // already belongs to the new opening and must not be reset.
    if (card.open) return;
    stopDevicePolling();
    // Nothing started while the card was open may update it after it closes.
    generation++;
    card.style.transform = "";
    card.classList.remove("systemStatusDragging");
    drag = undefined;
    trigger.setAttribute("aria-expanded", "false");
    trigger.classList.remove("active");
    notifyServerVisibility();
  });
  card.addEventListener("cancel", event => {
    event.preventDefault();
    close();
  });
  card.addEventListener("keydown", event => {
    if (event.key === "Escape") event.stopPropagation();
  });
  card.addEventListener("click", event => {
    if (event.target !== card) return;
    const rect = card.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
  });
  card.querySelector("#systemStatusClose")!.addEventListener("click", () => close());
  for (const [selector, page] of [["[data-preferences]", undefined], ["[data-security]", "access"]] as const) {
    card.querySelector(selector)!.addEventListener("click", () => {
      close(false);
      options.openPreferences(page);
    });
  }
  header.addEventListener("pointerdown", event => {
    if (drag || event.pointerType === "mouse" || !event.isPrimary || event.clientX < 28 || event.clientX > window.innerWidth - 28 || (event.target as Element).closest("button")) return;
    drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, distance: 0, dragging: false };
  });
  header.addEventListener("pointermove", event => {
    if (drag?.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.dragging && (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) || dy < -12)) {
      drag = undefined;
      return;
    }
    if (!drag.dragging && dy > 14 && dy > Math.abs(dx) * 1.5) {
      drag.dragging = true;
      header.setPointerCapture(event.pointerId);
      card.classList.add("systemStatusDragging");
    }
    if (!drag.dragging) return;
    drag.distance = Math.max(0, dy);
    card.style.transform = `translateY(${drag.distance}px)`;
    event.preventDefault();
  });
  function finishDrag(event: PointerEvent, cancelled = false) {
    if (drag?.pointerId !== event.pointerId) return;
    const dismiss = drag.dragging && shouldDismissStatusDrag(drag.distance, cancelled);
    drag = undefined;
    card.classList.remove("systemStatusDragging");
    card.style.transform = "";
    if (header.hasPointerCapture(event.pointerId)) header.releasePointerCapture(event.pointerId);
    if (dismiss) close();
  }
  header.addEventListener("pointerup", event => finishDrag(event));
  header.addEventListener("pointercancel", event => finishDrag(event, true));
  header.addEventListener("lostpointercapture", event => finishDrag(event, true));
  document.addEventListener("pi-web-open-settings", event => {
    const detail = (event as CustomEvent<{ scope?: "preferences" | "system"; page?: string; pageId?: string }>).detail;
    const page = detail?.page || detail?.pageId;
    if (page === "access" || page === "security") {
      options.openPreferences("access");
    } else if (detail?.scope === "system") {
      open(systemStatusDestination(page));
    } else {
      options.openPreferences(page);
    }
  });
  document.addEventListener("pi-web-system-info", event => {
    serverVersion = (event as CustomEvent<{ version: string }>).detail.version;
    setValue("server", `v${serverVersion}`);
    updateSummary();
  });
  window.addEventListener("resize", position);
  return {
    open,
    close,
    renderExtensions,
    renderExtensionsUnsupported,
    renderExtensionsError,
    setConnection,
    setSettingsLinks,
    initRestart: (setStatus: (message: string, error?: boolean) => void) => {
      restartSettings = createRestartSettings({ container: card.querySelector<HTMLElement>("#systemStatusRestart")!, api, setStatus });
    },
    refreshRestartCapability: () => restartSettings?.refreshCapability(),
    searchResults: (): SettingsSearchResult[] => items.map(item => ({
      kind: "status", id: `status:${item.id}`, label: item.label,
      location: "System status", keywords: item.keywords,
      activate: () => open(item.id, options.preferences.querySelector<HTMLElement>("#settingsSearchInput") || undefined),
    })),
  };
}
