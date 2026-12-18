# Development server security

pi-web embeds Vite's development server when `PI_WEB_DEV=1` (`npm run dev`). A development server compiles source files on request, reads files from disk, and keeps a WebSocket open for hot module replacement (HMR). Anyone who can send it requests can read source code. With a bug like CVE-2026-140097, they can also run code inside the pi-web process. This page explains how pi-web contains that, which hostnames it accepts, and what a compromised process could reach.

## CVE-2026-140097 (GHSA-p4f5-76q4-ffq7)

| | |
|---|---|
| What | Vite built two virtual modules, `__vite-browser-external:<id>` and `__vite-optional-peer-dep:<id>`, by pasting the requested id into JavaScript without escaping it. A request to `/@id/__vite-browser-external:<code>` injected that code into a module Vite trusts. |
| Effect | The injected `import` adds any file to the module graph, so it can be read despite `server.fs.allow`. Vite also evaluates some module code with `eval` (for `new Worker` and `import.meta.glob`), so the injection can run code on the server. |
| Precondition | An unauthenticated HTTP request must reach Vite's development middleware. The advisory names a network-exposed dev server (`--host` or `server.host`). DNS rebinding can also deliver requests to a loopback server when it accepts any `Host` header. |
| Affected | `vite` 4.0.0 to 6.4.5, 7.0.0 to 7.3.7, 8.0.0 to 8.1.6, 8.2.0 to 8.2.4, 8.3.0 to 8.3.6; `vite-plus` up to 1.5.0. |
| Patched | `vite` 6.4.6, 7.3.8, 8.1.7, 8.2.5, 8.3.7; `vite-plus` 1.5.1. |
| Status | CVSS 4.0 score 9.1. CISA added it to the Known Exploited Vulnerabilities catalog on 2026-12-11. In-the-wild payloads steal AI coding-tool logins, cloud credentials and SSH keys, and escalate to root through the Docker socket. |

pi-web now locks `vite` 7.3.8 and Astro's nested `vite` 8.2.6 (website tooling only). `tests/dependency-advisories.test.ts` fails if a lockfile contains an affected version. `tests/vite-dev-security.test.ts` runs the advisory's file-read proof of concept against a synthetic canary file, through an authenticated request. It fails on Vite 7.3.2 and passes on 7.3.8.

Patching Vite closes this bug. The rest of this page is about the next one.

## How requests reach Vite

```mermaid
flowchart LR
  B[Browser or client] --> S[supervisor.ts<br/>public port, loopback]
  S --> C[server.ts child<br/>PORT+1, loopback]
  C -->|/api/*, /ws| API[pi-web routes]
  C -->|everything else| H{Host allowed?}
  H -->|no| R403[403]
  H -->|yes| G{Authenticated?}
  G -->|yes| V[Vite middleware]
  G -->|no, public/ file| P[File served by pi-web<br/>from disk]
  G -->|no, anything else| R401[401 or login redirect]
```

- **Production never loads Vite.** `server.ts` imports Vite dynamically, and only when `PI_WEB_DEV=1` (or `NODE_ENV=development` with `PI_WEB_DEV` unset). `pi-web` (the npm binary) forces `PI_WEB_DEV=0`. `npm start` and `npm run start:supervised` are production unless you set `PI_WEB_DEV=1`.
- **Vite has no listener of its own.** It runs in middleware mode, and HMR is attached to a server object that never listens. The only sockets are the supervisor's public port and the child port, both on loopback by default.
- **Every Vite request is authenticated.** Module transforms, `/@id/`, `/@fs/`, the dependency optimizer, the open-in-editor endpoint, HTML transforms and the development service worker all require a session cookie, API token, or trusted-header identity.
- **The login page's assets never touch Vite.** Unauthenticated `GET` or `HEAD` requests can read regular files below `public/`, which the production build serves publicly anyway. pi-web reads those bytes from disk itself and ignores the query string, so `?import`, `?raw` or `?worker` cannot ask Vite to interpret them. The raw path must be canonical. Dot segments, encoded `/` or `\`, repeated slashes, NUL bytes, dotfiles and absolute-form request targets are refused. The resolved real path must stay inside the real `public/` directory, so a symlink cannot escape it.
- **HMR upgrades are checked before Vite sees them.** Host, then Origin, then authentication. This covers both `vite-hmr` and `vite-ping`, on the public port and on the child port.
- **Direct child access is not a bypass.** The child applies the same checks. Supervisor provenance headers (`x-pi-web-peer`, `x-pi-web-tunnel`, `x-pi-web-supervisor-secret`) are only honoured with the per-launch secret over loopback.

## Hostnames

DNS rebinding lets a web page on `attacker.example` resolve its own name to `127.0.0.1` and then talk to a local server as same-origin. The browser sends `Host: attacker.example`, so it carries no pi-web cookie. Two kinds of authorization do not depend on cookies, though:

- the open policy (`PI_WEB_AUTH_MODE=none` or `PI_WEB_AUTH_POLICY=open`) needs no credential at all;
- trusted-header identity (`PI_WEB_AUTH_TRUSTED_HEADER`) is just a header, and a same-origin page can set any header.

pi-web therefore accepts these two kinds, and any request to Vite, only for allowed hostnames. Session cookies and Bearer API tokens work on any hostname, as before, because a rebinding page has neither.

| Allowed without configuration | Why |
|---|---|
| IP addresses, including LAN and Tailscale `100.x` addresses | An attacker cannot rebind an IP literal. |
| `localhost` and `*.localhost` | Browsers resolve these to loopback themselves. |
| The hostname of `PI_WEB_AUTH_ORIGIN` | You declared it as the public origin. |
| This machine's hostname and its first label (for example `studio` and `studio.home.arpa`) | These are what MagicDNS and LAN DNS usually publish. An attacker cannot control the victim's resolver for them. |

Add other names with `PI_WEB_ALLOWED_HOSTS`, a comma-separated list of hostnames without scheme or port. A leading dot allows a domain and all its subdomains:

```bash
# A MagicDNS name that differs from the machine name, plus a whole tailnet.
PI_WEB_ALLOWED_HOSTS=devbox,.tail1234.ts.net npm run dev
```

A rejected request gets `403` with a message naming both settings. `PI_WEB_ALLOWED_HOSTS=*` turns hostname checks off. pi-web prints a warning when it is set; do not use it on a machine that browses the web.

Vite's own `server.allowedHosts` receives the same list, so its built-in check agrees with pi-web. `vite.config.ts` no longer sets `allowedHosts: true`, so running the `vite` CLI directly falls back to Vite's default of `localhost` and IP addresses.

## Home-lab threat model

Assume other devices on the network may be hostile: a compromised camera, NAS, Home Assistant instance, or another node on your tailnet. None of these, nor a connection that arrives over loopback from a local proxy, is treated as authenticated.

- **Keep `HOST=127.0.0.1`** (the default) and reach pi-web through an HTTPS proxy such as Tailscale Serve, with `PI_WEB_AUTH_ORIGIN` set. A non-loopback development bind prints a warning. Every request is still authenticated, but any device that can reach the port can attempt logins and exercise pi-web's request parsing.
- **Do not use the open policy on any machine that other devices can reach,** directly or through a proxy. Open policy means anyone who reaches pi-web can run the agent's tools.
- **Treat Tailscale membership as reachability, not identity.** Use passkeys or passwords. If you use `PI_WEB_AUTH_TRUSTED_HEADER`, configure `PI_WEB_TUNNEL_SOCKET` so only the tunnel process can supply the header. Without it, any local process and any caller that can reach the port directly can forge the header.
- **Do not set `PI_WEB_AUTH_PROXY_PEERS`** unless the proxy overwrites `X-Forwarded-For` and `X-Forwarded-Host` and nothing else can reach the backend.
- **Tailscale Funnel publishes the port to the internet.** Do not enable it for pi-web unless you accept internet-wide login attempts.

## Blast radius of a compromised pi-web process

pi-web is an agent host. By design, an authenticated user can already make it run shell commands as you. Code running inside the process, from a Vite bug or any other cause, gets the same reach without logging in:

| Asset | Reachable? |
|---|---|
| Your home directory: `~/.ssh`, `~/.aws`, `~/.kube`, `~/.docker/config.json`, `~/.claude*`, `~/.codex`, Gemini and other agent logins, `.env` files in every project | Yes, as your user. |
| Pi provider credentials (`~/.pi/agent/auth.json`) and pi-web's auth store (session hashes, passkeys, API token hashes) | Yes. Hashes are not directly reusable, but the process can mint new sessions. |
| Environment variables of the pi-web process, including provider API keys | Yes. The supervisor secret is removed from the child environment at startup. |
| Other users' files and root | Only through `sudo` without a password, or the Docker socket: membership in the `docker` group is equivalent to root. |
| Other machines | Anything your SSH keys, cloud credentials or tailnet membership can reach. |

Practical ways to shrink this, from cheapest to strongest:

1. **Run development servers only when you are developing,** on loopback, and stop them afterwards. The production `pi-web` command never loads Vite.
2. **Use a separate agent home for development instances:** `PI_WEB_HOME`, `PI_CODING_AGENT_DIR` and `PI_WEB_AUTH_STORE` pointing at a scratch directory, as `npm run instance` does. This keeps the development server away from your real Pi login and pi-web sessions.
3. **Do not export long-lived cloud keys into the shell that starts pi-web.** Prefer short-lived credentials from a credential process.
4. **Remove yourself from the `docker` group** on a machine that runs agents, or use rootless Docker. Avoid passwordless `sudo`.
5. **Run pi-web as a separate operating-system user, or in a container or VM,** with only the project directories and credentials it needs. This is the only option that keeps a compromised process away from your own home directory. It is also the most work, because the agent then needs its own credentials.

## If you ran an affected development server

Check for the indicators published by Lupovis and VulnCheck:

- requests to `/@id/__vite-browser-external:` or `/@id/__vite-optional-peer-dep:` followed by `` ` `` or `%60`;
- `POST` requests to a path ending in `/_sw_rpc`, or responses starting with `RCE_B64:`;
- `/@fs/` requests for `/proc/self/environ` or credential files;
- new entries in `~/.ssh/authorized_keys` or `/root/.ssh/authorized_keys`, new files in `/etc/sudoers.d`, and `docker run --privileged -v /etc:...` in shell or Docker logs;
- a `node` process with no terminal that outlives its parent shell.

pi-web's access log records the path without the query string, so payloads carried in the query are not visible there. Through pi-web, an affected development server was only reachable by authenticated callers, or by anyone on hostnames that reach the open policy. If you find indicators, stop the server, remove unknown SSH keys, then rotate every credential the process could read: AI tool logins, cloud keys, SSH keys, API tokens and `.env` secrets.
