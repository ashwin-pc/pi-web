import type { ConnectedClient } from "../../server/connectedClients.js";
import { deviceKind, deviceName, type DeviceKind } from "../app/deviceName.js";
import { iconElement } from "../app/icons.js";

/** A browser sign-in, as `/api/auth/security` lists it. */
export type DeviceSignIn = { id: string; device?: string; lastSeenAt: number; current: boolean };

export type DeviceRow = {
  key: string;
  name: string;
  kind: DeviceKind;
  /** The browser showing this list. */
  current: boolean;
  connected: boolean;
  /** The session on the device's screen: the window that opened a session most recently. */
  session?: { id: string; title: string; here: boolean };
  lastSeenAt?: number;
  /** Present for sign-ins, which can be signed out. Plain connections cannot. */
  signIn?: DeviceSignIn;
};

export type DeviceListModel = {
  rows: DeviceRow[];
  /** "devices" when the rows are sign-ins; "connections" when sign-in is off and there is nothing else to list. */
  unit: "devices" | "connections";
  connected: number;
  /** False until the server has said who is connected, so the list never claims that nobody is. */
  known: boolean;
  connectedTokens: number;
};

/**
 * One row per signed-in browser. A browser with several windows shows the window
 * that opened a session most recently; pinned sessions are shared by every device
 * and are not repeated here. Connections that belong to no sign-in (sign-in turned
 * off, or a trusted proxy) are listed one by one, because nothing else groups them.
 */
export function deviceListModel(signIns: readonly DeviceSignIn[], clients: readonly ConnectedClient[] | undefined): DeviceListModel {
  const live = clients ?? [];
  const pick = (connections: readonly ConnectedClient[]) =>
    connections.find(client => client.thisTab && client.session)
    ?? [...connections].filter(client => client.session).sort((a, b) => b.activeAt - a.activeAt)[0];
  const rows: DeviceRow[] = signIns.map(signIn => {
    const connections = live.filter(client => client.loginId === signIn.id);
    const shown = pick(connections);
    return {
      key: `sign-in:${signIn.id}`,
      name: deviceName(signIn.device),
      kind: deviceKind(signIn.device),
      current: signIn.current,
      connected: connections.length > 0,
      ...(shown?.session ? { session: { ...shown.session, here: shown.thisTab } } : {}),
      lastSeenAt: signIn.lastSeenAt,
      signIn,
    };
  });
  for (const client of live) {
    if (client.loginId || client.tokenId) continue;
    rows.push({
      key: `connection:${client.clientId}`,
      name: deviceName(client.userAgent),
      kind: deviceKind(client.userAgent),
      current: client.thisTab,
      connected: true,
      ...(client.session ? { session: { ...client.session, here: client.thisTab } } : {}),
    });
  }
  return {
    rows,
    unit: signIns.length ? "devices" : "connections",
    connected: rows.filter(row => row.connected).length,
    known: clients !== undefined,
    connectedTokens: new Set(live.map(client => client.tokenId).filter(Boolean)).size,
  };
}

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

/** Recent visits read best as "2h ago"; older ones as a date. */
export function lastSeenLabel(at: number, now = Date.now()) {
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h ago`;
  const date = new Date(at);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });
}

export function deviceCountLabel(model: DeviceListModel) {
  if (model.unit === "connections") return `${model.rows.length} ${model.rows.length === 1 ? "connection" : "connections"}`;
  if (!model.known) return String(model.rows.length);
  return model.rows.length > 1 ? `${model.connected} of ${model.rows.length} connected` : `${model.connected} connected`;
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/**
 * The device table. Rows are updated in place, so a refresh never takes focus
 * or a half-finished click away from the row under the pointer.
 */
export function createDeviceList(options: {
  /** Builds the row's sign-out control; the caller owns confirmation and the request. */
  signOutButton: (signIn: DeviceSignIn, name: string) => HTMLButtonElement;
  openSession?: (sessionId: string) => void;
}) {
  const list = node("ul", "securityCard deviceTable");
  const rows = new Map<string, { element: HTMLLIElement; update: (row: DeviceRow, unit: DeviceListModel["unit"], known: boolean) => void }>();

  function createRow(first: DeviceRow) {
    const element = node("li", "deviceItem");
    const icon = node("span", "deviceIcon");
    icon.append(iconElement(first.kind));
    const who = node("span", "deviceWho");
    const name = node("span", "deviceName");
    const tag = node("span", "securityPill");
    const tagWide = node("span", "deviceWide");
    tag.append("this", tagWide);
    // Connected is shown by colour and by what the second column holds; say it in words as well.
    const state = node("span", "deviceSpoken");
    who.append(name, tag, state);
    const status = node("span", "deviceStatus");
    const link = node("button", "deviceStatus deviceOpen");
    link.type = "button";
    let sessionId = "";
    link.addEventListener("click", () => { if (sessionId) options.openSession?.(sessionId); });
    element.append(icon, who, status, link);
    const signOut = first.signIn ? options.signOutButton(first.signIn, first.signIn.current ? "this device" : first.name) : undefined;
    if (signOut) element.append(signOut);
    return {
      element,
      update(row: DeviceRow, unit: DeviceListModel["unit"], known: boolean) {
        element.classList.toggle("connected", row.connected);
        name.textContent = row.name;
        tag.hidden = !row.current;
        tagWide.textContent = unit === "devices" ? " device" : " one";
        // Another device's session is a link that opens it here; everything else is plain text.
        const linked = Boolean(row.session && !row.session.here && options.openSession);
        state.textContent = row.connected ? ", connected" : known ? ", not connected" : "";
        // A link that turns into plain text must not take the keyboard focus away with it.
        if (!linked && document.activeElement === link) {
          if (signOut) signOut.focus();
          else { status.tabIndex = -1; status.hidden = false; status.focus(); }
        }
        link.hidden = !linked;
        status.hidden = linked;
        sessionId = row.session?.id ?? "";
        status.removeAttribute("title");
        if (linked) {
          link.textContent = row.session!.title;
          // The row may cut a long title short; the tooltip carries all of it.
          link.title = `${row.session!.title} · open here`;
        } else if (row.session) {
          status.textContent = row.session.title;
          status.title = row.session.title;
        } else if (row.connected) {
          status.textContent = "Connected";
        } else if (row.lastSeenAt !== undefined && (known || !row.current)) {
          status.replaceChildren(node("span", "deviceWide", "Last seen "), lastSeenLabel(row.lastSeenAt));
          status.title = `Last seen ${new Date(row.lastSeenAt).toLocaleString()}`;
        } else {
          status.textContent = "";
        }
      },
    };
  }

  return {
    element: list,
    update(model: DeviceListModel) {
      list.classList.toggle("noActions", !model.rows.some(row => row.signIn));
      const keys = new Set(model.rows.map(row => row.key));
      for (const [key, item] of rows) {
        if (keys.has(key)) continue;
        item.element.remove();
        rows.delete(key);
      }
      model.rows.forEach((row, index) => {
        let item = rows.get(row.key);
        if (!item) {
          item = createRow(row);
          rows.set(row.key, item);
        }
        // Moving a row that is already in place would drop its focus.
        if (list.children[index] !== item.element) list.insertBefore(item.element, list.children[index] ?? null);
        item.update(row, model.unit, model.known);
      });
    },
  };
}
