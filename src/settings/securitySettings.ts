import type { ApiClient } from "../app/api.js";
import type { ConnectedClient } from "../../server/connectedClients.js";
import { setIcon } from "../app/icons.js";
import { createDeviceList, deviceCountLabel, deviceListModel, type DeviceSignIn } from "./deviceList.js";
import { createQrSvg } from "../token/qr.js";
import { confirmSecurityAction } from "./securityDialog.js";
import type { SettingsSearchResult } from "./settingsSearch.js";

export type AuthMode = "none" | "passkey" | "external";
type Identity = { id: string; displayName?: string };
type SecurityState = {
  mode: AuthMode;
  policy?: "open" | "authenticated";
  methods?: Array<"passkey" | "password" | "external">;
  passwordConfigured?: boolean;
  verifiedMethods?: string[];
  externalAvailable?: boolean;
  identity: Identity;
  passkeys: Array<{ id: string; name: string; createdAt: number }>;
  sessions: Array<{
    id: string;
    identity: Identity;
    method?: string;
    device?: string;
    ip?: string;
    createdAt: number;
    lastSeenAt: number;
    expiresAt: number;
    current: boolean;
  }>;
  apiTokens: Array<{
    id: string;
    name: string;
    createdAt: number;
    expiresAt: number;
  }>;
  deviceGrants: Array<{
    id: string;
    createdAt: number;
    expiresAt: number;
    createdBy: Identity;
  }>;
};

type Options = {
  container: HTMLElement;
  api: ApiClient;
  setStatus: (message: string, error?: boolean) => void;
  onSearchChange?: () => void;
  /** Opens a session in this window, for a session another device has on screen. */
  openSession?: (sessionId: string) => void;
};
const decode = (value: string) =>
  Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
    c.charCodeAt(0),
  );
type RegistrationOptions = Omit<
  PublicKeyCredentialCreationOptions,
  "challenge" | "user" | "excludeCredentials"
> & {
  challenge: string;
  user: Omit<PublicKeyCredentialUserEntity, "id"> & { id: string };
  excludeCredentials?: Array<
    Omit<PublicKeyCredentialDescriptor, "id"> & { id: string }
  >;
};
const encode = (value: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(value)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** How often the open Security page asks who is connected. */
const CONNECTED_REFRESH_MS = 12_000;

export function createSecuritySettings({ container, api, setStatus, openSession, onSearchChange }: Options) {
  let current: SecurityState | undefined;
  // Who is connected right now. Undefined until the server has answered, or when it could not.
  let clients: ConnectedClient[] | undefined;
  let applyConnected: (() => void) | undefined;
  let active = false;
  let connectedTimer: ReturnType<typeof setInterval> | undefined;
  let activeView = "overview";
  const panels = new Map<string, HTMLElement>();
  let overviewSearchRoots: HTMLElement[] = [];
  let selectView: (view: string) => void = () => {};
  const feedback = document.createElement("p");
  feedback.className = "securityFeedback";
  feedback.setAttribute("role", "status");
  feedback.setAttribute("aria-live", "polite");
  function report(message: string, error = false) {
    feedback.textContent = message;
    feedback.classList.toggle("error", error);
    setStatus(message, error);
  }
  function signedOut() {
    location.assign("/api/auth/login");
  }
  const confirmAction = (title: string, detail: string, confirmLabel: string, tokens = false) =>
    confirmSecurityAction({ container, title, detail, confirmLabel, tokens });
  async function request<T>(path: string, init: RequestInit = {}) {
    const response = await fetch(path, {
      ...init,
      credentials: "same-origin",
      headers: { ...api.headers(), ...(init.headers || {}) },
    });
    const value = await response.json().catch(() => ({}));
    if (!response.ok)
      throw new Error(value.error || `Request failed (${response.status})`);
    return value as T;
  }
  function button(label: string, action: () => Promise<void>, danger = false) {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    if (danger) element.className = "danger";
    element.addEventListener("click", () => {
      const hadFocus = document.activeElement === element;
      element.disabled = true;
      element.setAttribute("aria-busy", "true");
      report("");
      action()
        .catch((e) =>
          report(e instanceof Error ? e.message : String(e), true),
        )
        .finally(() => {
          element.disabled = false;
          element.removeAttribute("aria-busy");
          if (hadFocus && element.isConnected && document.activeElement === document.body) element.focus();
        });
    });
    return element;
  }
  function section(title: string, hint?: string) {
    const el = document.createElement("section");
    el.className = "securitySection";
    panels.set(title, el);
    const h = document.createElement("h4");
    h.textContent = title;
    h.tabIndex = -1;
    el.append(h);
    if (hint) {
      const p = document.createElement("p");
      p.className = "settingsHint";
      p.textContent = hint;
      el.append(p);
    }
    return el;
  }
  function row(title: string, detail: string, action?: HTMLElement) {
    const el = document.createElement("div");
    el.className = "securityRow";
    const copy = document.createElement("div"),
      strong = document.createElement("strong"),
      small = document.createElement("small");
    strong.textContent = title;
    small.textContent = detail;
    copy.append(strong, small);
    el.append(copy);
    if (action) el.append(action);
    return el;
  }
  function tokenRevocationOption() {
    const label = document.createElement("label");
    const input = document.createElement("input");
    label.className = "securityCheckbox";
    input.type = "checkbox"; input.checked = true;
    label.append(input, " Also revoke API tokens (recommended; stops automation). Uncheck only to preserve trusted automation.");
    return { label, input };
  }
  async function changeMethod(method: string, enabled: Set<string>) {
    const checked = enabled.has(method);
    if (checked && !await confirmAction(`Disable ${method} sign-in?`, "A remaining enabled method must have a verified login. Existing browser sessions remain until revoked.", "Disable sign-in")) return;
    const next = new Set(enabled);
    if (checked) next.delete(method);
    else next.add(method);
    await request("/api/auth/methods", { method: "PUT", body: JSON.stringify({ methods: [...next] }) });
    await refresh();
    report(`${method} sign-in ${checked ? "disabled" : "enabled"}. Existing sessions remain until revoked.`);
  }
  function date(value: number) {
    return new Date(value).toLocaleString();
  }
  function render(state: SecurityState) {
    current = state;
    container.replaceChildren();
    panels.clear();
    container.classList.add("securitySettings");
    const modeHints: Record<AuthMode, string> = {
      passkey: "Keep a backup credential and terminal recovery access.",
      external:
        "Only trust a proxy that strips caller-supplied identity headers. Direct access to the backend must be blocked.",
      none: "Warning: this instance has no authentication.",
    };
    const mode = section(
      "Authentication policy",
      state.policy === "open"
        ? modeHints.none
        : "Authenticated access. Keep a backup credential and terminal recovery access.",
    );
    mode.dataset.mode = state.mode;
    mode.append(
      row(state.mode, state.identity.displayName || state.identity.id),
    );
    if (state.policy) mode.append(row("Access policy", state.policy));
    if (state.policy === "authenticated") {
      const reauth = document.createElement("a");
      reauth.href = "/api/auth/login";
      reauth.textContent =
        "Sign in again for security changes (valid five minutes)";
      mode.append(reauth);
    }
    container.append(mode);

    const enabled = new Set(
      state.methods || (state.mode === "none" ? [] : [state.mode]),
    );
    if (state.policy === "authenticated") {
      const methods = section(
        "Sign-in methods",
        "Keep at least one verified sign-in method enabled. Existing sessions remain valid until revoked.",
      );
      for (const method of [
        "passkey",
        "password",
        "external",
      ] as const) {
        const checked = enabled.has(method);
        methods.append(
          row(
            method,
            `${checked ? "Enabled" : "Disabled"}${state.verifiedMethods?.includes(method) ? " · Verified login" : " · Not yet verified"}`,
            button(checked ? "Disable" : "Enable", () => changeMethod(method, enabled)),
          ),
        );
      }
      container.append(methods);
    }
    if (state.policy === "authenticated") {
      const keys = section(
        "Passkeys",
        "Adding a passkey requires a sign-in within five minutes. Revoking any passkey signs out all devices.",
      );
      for (const key of state.passkeys)
        keys.append(
          row(
            key.name,
            `Added ${date(key.createdAt)}`,
            button(
              "Revoke",
              async () => {
                if (!await confirmAction(`Revoke ${key.name}?`, "Revoking any passkey signs out all devices, including this browser. You will need another credential to sign in again. API tokens are not revoked by this action.", "Revoke and sign out")) return;
                await request(
                  `/api/auth/passkeys/${encodeURIComponent(key.id)}`,
                  { method: "DELETE" },
                );
                signedOut();
              },
              true,
            ),
          ),
        );
      const name = document.createElement("input");
      name.placeholder = "Passkey name";
      name.setAttribute("aria-label", "Passkey name");
      name.maxLength = 80;
      name.value = "Passkey";
      keys.append(
        name,
        button("Add passkey", async () => {
          const json = await request<RegistrationOptions>(
            "/api/auth/passkeys/options",
            { method: "POST", body: JSON.stringify({ name: name.value }) },
          );
          const options: PublicKeyCredentialCreationOptions = {
            ...json,
            challenge: decode(json.challenge),
            user: { ...json.user, id: decode(json.user.id) },
            excludeCredentials: json.excludeCredentials?.map((item) => ({
              ...item,
              id: decode(item.id),
            })),
          };
          const credential = (await navigator.credentials.create({
            publicKey: options,
          })) as PublicKeyCredential | null;
          if (!credential) throw new Error("Passkey creation cancelled");
          const response =
            credential.response as AuthenticatorAttestationResponse;
          await request("/api/auth/passkeys/verify", {
            method: "POST",
            body: JSON.stringify({
              response: {
                id: credential.id,
                rawId: encode(credential.rawId),
                type: credential.type,
                response: {
                  clientDataJSON: encode(response.clientDataJSON),
                  attestationObject: encode(response.attestationObject),
                },
                clientExtensionResults: credential.getClientExtensionResults(),
              },
            }),
          });
          await refresh();
          report("Passkey added");
        }),
      );
      container.append(keys);
    }

    if (state.policy === "authenticated") {
      const password = section(
        "Password",
        state.passwordConfigured
          ? "Changing it revokes every other session and pending device link. API tokens are revoked by default; retaining them preserves their access."
          : "Set a password for an additional sign-in option.",
      );
      const value = document.createElement("input");
      value.type = "password";
      value.minLength = 12;
      value.autocomplete = "new-password";
      value.placeholder = "New password (12+ characters)";
      value.setAttribute("aria-label", "New password (12+ characters)");
      value.maxLength = 1024;
      const revokeTokens = tokenRevocationOption();
      password.append(
        value, revokeTokens.label,
        button(
          state.passwordConfigured ? "Change password" : "Set password",
          async () => {
            if (!value.reportValidity() || value.value.length < 12) throw new Error("Password must be 12–1024 characters");
            await request("/api/auth/password", {
              method: "PUT",
              body: JSON.stringify({ password: value.value, revokeApiTokens: revokeTokens.input.checked }),
            });
            value.value = "";
            await refresh();
            report(`Password updated; other sessions and pending links revoked; API tokens ${revokeTokens.input.checked ? "revoked" : "retained"}`);
          },
        ),
      );
      container.append(password);
    }

    const tokens = section(
      "API tokens",
      "Tokens are for automation. The secret is displayed once and cannot be recovered.",
    );
    for (const token of state.apiTokens)
      tokens.append(
        row(
          token.name,
          `Expires ${date(token.expiresAt)}`,
          button(
            "Revoke",
            async () => {
              await request(`/api/auth/tokens/${token.id}`, {
                method: "DELETE",
              });
              await refresh();
            },
            true,
          ),
        ),
      );
    const tokenName = document.createElement("input");
    tokenName.placeholder = "Token name";
    tokenName.setAttribute("aria-label", "Token name");
    tokenName.maxLength = 80;
    const days = document.createElement("input");
    days.type = "number";
    days.min = "1";
    days.max = "365";
    days.value = "30";
    days.setAttribute("aria-label", "Token lifetime in days");
    const secret = document.createElement("div");
    secret.className = "securitySecret";
    secret.hidden = true;
    tokens.append(
      tokenName,
      days,
      button(
        "Create API token",
        async () => {
          const value = await request<{ secret: string }>("/api/auth/tokens", {
            method: "POST",
            body: JSON.stringify({
              name: tokenName.value,
              days: Number(days.value),
            }),
          });
          secret.replaceChildren();
          const warning = document.createElement("strong");
          warning.textContent = "Copy this secret now — it is shown once:";
          const code = document.createElement("code");
          code.textContent = value.secret;
          secret.append(
            warning,
            code,
            button("Copy secret", async () => {
              await navigator.clipboard.writeText(value.secret);
              report("API token copied");
            }),
          );
          secret.hidden = false;
          await refresh(false);
        },
        false,
      ),
      secret,
    );
    container.append(tokens);

    if (state.policy === "authenticated") {
      const grants = section(
        "Add device",
        "Create a cancellable, single-use link valid for two minutes. It never shares your sign-in credentials.",
      );
      const output = document.createElement("div");
      output.className = "deviceGrantOutput";
      grants.append(
        button("Create add-device link", async () => {
          const grant = await request<{
            id: string;
            url: string;
            expiresAt: number;
          }>("/api/auth/device-grants", { method: "POST", body: "{}" });
          output.replaceChildren();
          const status = document.createElement("p");
          status.textContent = `Pending until ${date(grant.expiresAt)}`;
          const link = document.createElement("input");
          link.readOnly = true;
          link.value = grant.url;
          link.setAttribute("aria-label", "Add-device link");
          const qr = document.createElement("div");
          qr.className = "deviceGrantQr";
          qr.append(createQrSvg(grant.url, "Add device QR code"));
          output.append(
            status,
            qr,
            link,
            button("Copy link", async () =>
              navigator.clipboard.writeText(grant.url),
            ),
            button(
              "Cancel grant",
              async () => {
                await request(`/api/auth/device-grants/${grant.id}`, {
                  method: "DELETE",
                });
                await refresh();
                report("Add-device grant cancelled");
              },
              true,
            ),
          );
          await refresh(false);
        }),
        output,
      );
      for (const grant of state.deviceGrants)
        grants.append(
          row(
            "Pending grant",
            `Created by ${grant.createdBy.displayName || grant.createdBy.id} · expires ${date(grant.expiresAt)}`,
            button(
              "Cancel",
              async () => {
                await request(`/api/auth/device-grants/${grant.id}`, {
                  method: "DELETE",
                });
                await refresh();
              },
              true,
            ),
          ),
        );
      container.append(grants);
    }
    assembleOverview(state, enabled);
  }

  function focusOverview() {
    // The settings shell owns the responsive page title (mobile toolbar or page header).
    const titles = container.closest(".settingsPanel")?.querySelectorAll<HTMLElement>(".settingsMobileTitle, .settingsPageTitle");
    Array.from(titles ?? []).find(title => title.getClientRects().length > 0)?.focus();
  }

  function assembleOverview(state: SecurityState, enabled: Set<string>) {
    const overview = document.createElement("div");
    overview.className = "securityOverview";
    const detail = document.createElement("div");
    detail.className = "securityDetail";
    const back = button("‹ Security", async () => {
      // Mutations that reveal a one-time secret refresh inventory without
      // rerendering its view. Rebuild from that inventory when leaving it.
      activeView = "overview";
      if (current) render(current);
      focusOverview();
      container.closest(".settingsContent")?.scrollTo(0, 0);
    });
    back.className = "securityBack";
    const detailContent = document.createElement("div");
    detail.append(back, detailContent);
    // Methods are alternatives, not a claim of exclusive or enforced protection.
    if ((state.policy ?? (state.mode === "none" ? "open" : "authenticated")) === "open") {
      const banner = row("Authentication is off", "This instance allows unauthenticated access.");
      banner.classList.add("securityBanner", "securityCard");
      overview.append(banner);
    }
    const group = (title: string, count?: number) => {
      const wrapper = document.createElement("section");
      wrapper.className = "securityGroup";
      const h = document.createElement("h4");
      h.textContent = title;
      if (count !== undefined) {
        const badge = document.createElement("span");
        badge.textContent = String(count);
        h.append(badge);
      }
      wrapper.append(h);
      overview.append(wrapper);
      return wrapper;
    };
    const openButton = (label: string, view: string) => {
      const trigger = button(label, async () => showView(view, true));
      // The panel heading already supplies this navigation destination.
      trigger.dataset.securityView = view;
      return trigger;
    };
    if (state.policy === "authenticated") {
      const methods = group("Sign-in methods");
      const card = document.createElement("div");
      card.className = "securityCard";
      card.append(
        row("Passkeys", `${state.passkeys.length} ${state.passkeys.length === 1 ? "key" : "keys"} · ${enabled.has("passkey") ? "Enabled" : "Disabled"}`, openButton("Manage", "Passkeys")),
        row("Password", state.passwordConfigured ? `${enabled.has("password") ? "Enabled" : "Disabled"} · ${state.verifiedMethods?.includes("password") ? "Verified login" : "Not yet verified"}` : "Not configured", openButton(state.passwordConfigured ? "Change" : "Set up", "Password")),
      );
      if (enabled.has("external")) card.append(row("Trusted proxy", "External sign-in enabled", openButton("Manage", "Sign-in methods")));
      methods.append(card);
    }
    // One line per signed-in browser: which device, what it has on screen (or when it was last here), and Sign out.
    const deviceGroup = group("Devices", 0);
    const deviceCount = deviceGroup.querySelector<HTMLElement>("h4 > span")!;
    const deviceHeading = deviceGroup.querySelector("h4")!.firstChild!;
    const signOutButton = (signIn: DeviceSignIn, name: string) => {
      const control = button("", async () => {
        if (!await confirmAction(`Sign out ${name}?`, "This ends its session. It must sign in again to reconnect.", "Sign out")) return;
        await request(`/api/auth/sessions/${signIn.id}`, { method: "DELETE" });
        if (signIn.current) signedOut();
        else await refresh();
      }, true);
      control.classList.add("deviceSignOut");
      control.title = "Sign out";
      control.setAttribute("aria-label", `Sign out ${name}`);
      setIcon(control, "log-out");
      return control;
    };
    const deviceList = createDeviceList({ signOutButton, openSession });
    const noDevices = row("No active devices", "Sign in from a browser to create a session.");
    noDevices.classList.add("securityCard");
    deviceGroup.append(deviceList.element, noDevices);
    if (panels.has("Add device")) {
      const connect = openButton("＋ Connect a device", "Add device");
      connect.className = "securityWide";
      deviceGroup.append(connect);
    }
    const automation = group("Automation");
    const tokenLink = openButton("Manage", "API tokens");
    const activeTokens = state.apiTokens.filter(token => token.expiresAt > Date.now()).length;
    const tokenRow = row("API tokens", `${activeTokens} active`, tokenLink);
    tokenRow.classList.add("securityCard");
    const tokenSummary = tokenRow.querySelector("small")!;
    automation.append(tokenRow);
    applyConnected = () => {
      const model = deviceListModel(state.sessions, clients);
      deviceList.update(model);
      deviceHeading.textContent = model.unit === "devices" || !model.rows.length ? "Devices" : "Connected now";
      deviceCount.textContent = model.rows.length ? deviceCountLabel(model) : "";
      deviceList.element.hidden = !model.rows.length;
      noDevices.hidden = model.rows.length > 0 || state.policy !== "authenticated";
      // With sign-in off and nobody known to be connected there is nothing to list.
      deviceGroup.hidden = !model.rows.length && state.policy !== "authenticated";
      tokenSummary.textContent = `${activeTokens} active${model.connectedTokens ? ` · ${model.connectedTokens} connected` : ""}`;
    };
    applyConnected();
    const safety = group("Account safety");
    if (state.sessions.length) {
      const revoke = button("Sign out all devices", async () => {
        const result = await confirmAction("Sign out everywhere?", "This includes this browser and cancels pending device links. You’ll need to sign in again. No automatic sign-in will follow.", "Confirm and sign out", true);
        if (!result) return;
        await request("/api/auth/sessions", { method: "DELETE", body: JSON.stringify(result) });
        signedOut();
      }, true);
      revoke.classList.add("securityWide");
      const hint = document.createElement("p");
      hint.className = "settingsHint";
      hint.textContent = "Includes this browser. You’ll need to sign in again.";
      safety.append(revoke, hint);
    }
    if (panels.has("Sign-in methods")) safety.append(openButton("Sign-in options", "Sign-in methods"));
    safety.append(openButton("Authentication policy & reauthentication", "Authentication policy"));
    const reauth = document.createElement("a");
    reauth.href = "/api/auth/login";
    reauth.className = "securityReauth";
    reauth.textContent = "Sign in again for security changes";
    const reauthHint = document.createElement("p");
    reauthHint.className = "settingsHint";
    reauthHint.textContent = "Security changes require a credential sign-in within five minutes.";
    const showView = (view: string, focus = false) => {
      activeView = panels.has(view) ? view : "overview";
      const isOverview = activeView === "overview";
      overview.hidden = !isOverview;
      detail.hidden = isOverview;
      detailContent.replaceChildren();
      if (!isOverview) detailContent.append(panels.get(activeView)!);
      if (focus) {
        if (isOverview) focusOverview();
        else detailContent.querySelector<HTMLElement>("h4")?.focus();
        container.closest(".settingsContent")?.scrollTo(0, 0);
      }
    };
    container.replaceChildren(feedback, overview, detail, reauth, reauthHint);
    overviewSearchRoots = [overview, reauth];
    selectView = showView;
    showView(activeView);
    onSearchChange?.();
  }
  // Who is connected is extra information: the page must still work when it cannot be read.
  async function readConnected() {
    try {
      const data = await request<{ clients?: ConnectedClient[] }>("/api/connected-clients");
      return Array.isArray(data.clients) ? data.clients : undefined;
    } catch {
      return undefined;
    }
  }
  let connectedGeneration = 0;
  async function refreshConnected() {
    if (!active || !current || document.visibilityState === "hidden") return;
    const generation = ++connectedGeneration;
    const next = await readConnected();
    // A full refresh or a newer poll that started meanwhile owns the list.
    if (generation !== connectedGeneration) return;
    clients = next;
    applyConnected?.();
  }
  function setActive(value: boolean) {
    if (active === value) return;
    active = value;
    connectedGeneration++;
    if (connectedTimer) clearInterval(connectedTimer);
    connectedTimer = active ? setInterval(() => void refreshConnected(), CONNECTED_REFRESH_MS) : undefined;
    // The page may have been loaded a while before it came on screen.
    if (active) void refreshConnected();
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void refreshConnected(); });
  async function refresh(renderResult = true) {
    container.setAttribute("aria-busy", "true");
    if (!current) { feedback.textContent = "Loading security…"; container.replaceChildren(feedback); }
    try {
      const generation = ++connectedGeneration;
      const [state, connected] = await Promise.all([request<SecurityState>("/api/auth/security"), readConnected()]);
      if (generation === connectedGeneration) clients = connected;
      if (!current) feedback.textContent = "";
      if (renderResult) {
        const restoreFocus = container.contains(document.activeElement);
        render(state);
        if (restoreFocus) {
          if (activeView === "overview") focusOverview();
          else container.querySelector<HTMLElement>(".securityDetail h4")?.focus();
        }
      }
      else current = state;
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), true);
      throw error;
    } finally {
      container.removeAttribute("aria-busy");
    }
  }
  /** Index the rendered controls, including panels detached from the current view. */
  function searchResults(reveal: (page: string, target: HTMLElement) => void): SettingsSearchResult[] {
    if (!current) return [];
    const results: SettingsSearchResult[] = [];
    const navigation = overviewSearchRoots.flatMap(root => Array.from(root.querySelectorAll<HTMLElement>("[data-security-view]")));
    const destination = (id: string, label: string, location: string, view: string, target: HTMLElement, keywords?: string) => {
      results.push({
        id: `security:${id}`, kind: "setting", label, location: `Security › ${location}`, keywords,
        activate: () => {
          selectView(view);
          reveal("access", target);
        },
      });
    };
    const sources = [
      ...[...panels].map(([view, root]) => ({ view, root })),
      ...overviewSearchRoots.map(root => ({ view: "overview", root })),
    ];
    sources.forEach(({ view, root }, sourceIndex) => {
      if (view !== "overview") {
        const heading = root.querySelector<HTMLElement>("h4")!;
        // A panel match must not silently choose its first (possibly destructive) action.
        const aliases = navigation.filter(control => control.dataset.securityView === view).map(control => control.textContent).join(" ");
        destination(`${view}:heading`, heading.textContent!, view, view, heading, aliases);
      }
      const controls = root.matches("a") ? [root] : Array.from(root.querySelectorAll<HTMLElement>("input, select, textarea, button, a"));
      controls.forEach((control, index) => {
        if (control.dataset.securityView) return;
        // A device's session link is live status, not a setting: connected-list refreshes change its
        // text, visibility and target in place without rebuilding these results.
        if (control.classList.contains("deviceOpen")) return;
        // Ignore hidden outputs, but not the inactive overview or detached panels.
        for (let node: HTMLElement | null = control; node && node !== root; node = node.parentElement) {
          if (node.hidden) return;
        }
        const explicitLabel = control.getAttribute("aria-label");
        const label = explicitLabel || (control instanceof HTMLInputElement ? Array.from(control.labels ?? []).map(label => label.textContent?.trim()).join(" ") || control.placeholder : control.textContent?.trim());
        if (!label) return;
        const rowTitle = control.closest(".securityRow")?.querySelector("strong")?.textContent?.trim();
        const name = !explicitLabel && rowTitle ? `${label}: ${rowTitle}` : label;
        const location = view === "overview" ? control.closest(".securityGroup")?.querySelector("h4")?.textContent || "Security" : view;
        destination(`${sourceIndex}:${index}`, name, location, view, control);
      });
    });
    return results;
  }
  return {
    refresh,
    searchResults,
    /** Keeps the connected state fresh while the Security page is on screen. */
    setActive,
    reset: () => {
      activeView = "overview";
      current = undefined;
      clients = undefined;
      applyConnected = undefined;
      panels.clear();
      overviewSearchRoots = [];
      feedback.textContent = "";
      container.replaceChildren(feedback);
      onSearchChange?.();
    },
    render: () => current && render(current),
  };
}
