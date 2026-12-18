import { hostname as systemHostname } from "node:os";
import { isIP } from "node:net";

/**
 * Which `Host` header names may reach pi-web surfaces whose authorization does
 * not travel with the browser's own origin.
 *
 * Browser cookies are bound to the hostname the page was loaded from, so a DNS
 * rebinding page (attacker.example resolving to 127.0.0.1) never carries the
 * pi-web session cookie. Two authorization classes do not have that property:
 * the open policy (no credential at all) and external trusted-header identity
 * (a same-origin rebinding page can set any request header). Vite's development
 * middleware is also guarded, as Vite recommends, because it serves source and
 * evaluates module graphs.
 *
 * IP literals, `localhost` and `*.localhost` are always allowed: an attacker
 * cannot rebind them. Everything else must be named by the configured public
 * origin, this machine's own hostname, or `PI_WEB_ALLOWED_HOSTS`.
 */
export type HostPolicy = {
  /** `PI_WEB_ALLOWED_HOSTS=*`: deliberately disable hostname checks. */
  readonly allowAll: boolean;
  /** Normalized names. A leading dot allows the domain and every subdomain. */
  readonly hosts: readonly string[];
  allows(hostHeader: string | string[] | undefined): boolean;
};

export const hostNotAllowedMessage =
  "Blocked request: this hostname is not allowed. Set PI_WEB_AUTH_ORIGIN to the exact public origin, or add the hostname to PI_WEB_ALLOWED_HOSTS (comma-separated; a leading dot allows subdomains).";

function normalizeName(value: string): string | undefined {
  const trimmed = value.trim().toLowerCase().replace(/\.$/, "");
  if (!trimmed || /[\s,/@?#\\:%*]/.test(trimmed.replace(/^\./, ""))) return undefined;
  const wildcard = trimmed.startsWith(".");
  const bare = wildcard ? trimmed.slice(1) : trimmed;
  if (!bare || bare.startsWith(".")) return undefined;
  try {
    const parsed = new URL(`http://${bare}/`);
    if (parsed.hostname !== bare) return undefined;
  } catch {
    return undefined;
  }
  return wildcard ? `.${bare}` : bare;
}

/** Extract the canonical hostname from one strict Host header value. */
export function hostHeaderName(value: string | string[] | undefined): string | undefined {
  if (typeof value !== "string" || !value || /[\s,/@?#\\]/.test(value)) return undefined;
  try {
    const parsed = new URL(`http://${value}/`);
    if (parsed.pathname !== "/" || parsed.username || parsed.password || !parsed.hostname || value.endsWith(":")) return undefined;
    return parsed.hostname.replace(/\.$/, "");
  } catch {
    return undefined;
  }
}

function unrebindable(name: string): boolean {
  const bare = name.replace(/^\[|\]$/g, "");
  return isIP(bare) !== 0 || name === "localhost" || name.endsWith(".localhost");
}

export function createHostPolicy(
  env: NodeJS.ProcessEnv,
  machineHostname: string = systemHostname(),
  warn: (message: string) => void = console.warn,
): HostPolicy {
  const configured = (env.PI_WEB_ALLOWED_HOSTS || "").split(",").map((value) => value.trim()).filter(Boolean);
  const allowAll = configured.includes("*");
  const names = new Set<string>();
  for (const origin of [env.PI_WEB_AUTH_ORIGIN, env.PI_WEB_AUTH_INTERNAL_ORIGIN]) {
    if (!origin) continue;
    try {
      const name = normalizeName(new URL(origin).hostname.replace(/^\[|\]$/g, ""));
      if (name) names.add(name);
    } catch { /* resolveAuthConfig and the server report malformed origins. */ }
  }
  // Tailscale MagicDNS and LAN DNS commonly publish the machine name. A remote
  // attacker cannot make the victim's resolver answer for it.
  const machine = normalizeName(machineHostname);
  if (machine) {
    names.add(machine);
    const short = machine.split(".")[0];
    if (short && short !== machine) names.add(short);
  }
  for (const entry of configured) {
    if (entry === "*") continue;
    const name = normalizeName(entry);
    if (name) names.add(name);
    else warn(`Ignoring invalid PI_WEB_ALLOWED_HOSTS entry. Use hostnames only, without scheme, port or path.`);
  }
  if (allowAll) warn("PI_WEB_ALLOWED_HOSTS=* disables hostname checks. DNS rebinding pages can then reach open-policy, trusted-header and Vite development requests.");
  const hosts = Object.freeze([...names]);
  return {
    allowAll,
    hosts,
    allows(hostHeader) {
      if (allowAll) return true;
      const name = hostHeaderName(hostHeader);
      if (!name) return false;
      if (unrebindable(name)) return true;
      return hosts.some((allowed) => allowed === name || (allowed.startsWith(".") && (name === allowed.slice(1) || name.endsWith(allowed))));
    },
  };
}

/** Vite's own allowedHosts option uses the same names and dot-prefix rules. */
export function viteAllowedHosts(policy: HostPolicy): true | string[] {
  return policy.allowAll ? true : [...policy.hosts];
}
