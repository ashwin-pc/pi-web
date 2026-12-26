import type { ApiClient } from "../app/api.js";
import type { ConnectedClient } from "../../server/connectedClients.js";
import { deviceCountLabel, deviceListModel, type DeviceSignIn } from "./deviceList.js";
import type { SettingsSearchResult } from "./settingsSearch.js";

export type StatusItem = "connection" | "server" | "extensions" | "devices" | "diagnostics";

/** Legacy System pages and current item ids share a single destination map. */
export function systemStatusDestination(page?: string): StatusItem | undefined {
  const destinations: Record<string, StatusItem> = { overview: "server", server: "server", "extension-health": "extensions", diagnostics: "diagnostics", connection: "connection", extensions: "extensions", devices: "devices" };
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
  let timer: ReturnType<typeof setInterval> | undefined;
  let generation = 0;
  let previousFocus: HTMLElement | undefined;
  let drag: { pointerId: number; x: number; y: number; distance: number; dragging: boolean } | undefined;
  let navigation = 0;

  function setValue(item: StatusItem, value: string) {
    card.querySelector<HTMLElement>(`[data-status-value="${item}"]`)!.textContent = value;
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
    card.style.maxHeight = `${Math.max(100, window.innerHeight - bottom - 8)}px`;
  }

  function notifyServerVisibility() {
    options.onServerVisibility(card.open && sections.get("server")!.open);
  }
  sections.get("server")!.addEventListener("toggle", notifyServerVisibility);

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
    if (item) for (const [id, section] of sections) section.open = id === item;
    if (!card.open) {
      previousFocus = opener || (document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
      card.showModal();
      trigger.setAttribute("aria-expanded", "true");
      trigger.classList.add("active");
      options.onOpen();
      void refreshDevices();
      timer = setInterval(() => { if (document.visibilityState === "visible") void refreshDevices(); }, 12_000);
    }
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
    generation++;
    if (timer) clearInterval(timer);
    timer = undefined;
    card.style.transform = "";
    card.classList.remove("systemStatusDragging");
    drag = undefined;
    trigger.setAttribute("aria-expanded", "false");
    trigger.classList.remove("active");
    notifyServerVisibility();
  });
  card.addEventListener("cancel", event => { event.preventDefault(); close(); });
  card.addEventListener("keydown", event => { if (event.key === "Escape") event.stopPropagation(); });
  card.addEventListener("click", event => {
    if (event.target !== card) return;
    const rect = card.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
  });
  card.querySelector("#systemStatusClose")!.addEventListener("click", () => close());
  for (const [selector, page] of [["[data-preferences]", undefined], ["[data-security]", "access"]] as const) {
    card.querySelector(selector)!.addEventListener("click", () => { close(false); options.openPreferences(page); });
  }
  header.addEventListener("pointerdown", event => {
    if (drag || event.pointerType === "mouse" || !event.isPrimary || event.clientX < 28 || event.clientX > window.innerWidth - 28 || (event.target as Element).closest("button")) return;
    drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, distance: 0, dragging: false };
  });
  header.addEventListener("pointermove", event => {
    if (drag?.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.dragging && (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) || dy < -12)) { drag = undefined; return; }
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
  window.addEventListener("resize", position);
  return {
    open, close, setValue,
    setSummary: (value: string) => { card.querySelector("#systemStatusSummary")!.textContent = value; },
    searchResults: (): SettingsSearchResult[] => items.map(item => ({
      kind: "status", id: `status:${item.id}`, label: item.label,
      location: "System status", keywords: item.keywords,
      activate: () => open(item.id, options.preferences.querySelector<HTMLElement>("#settingsSearchInput") || undefined),
    })),
  };
}
