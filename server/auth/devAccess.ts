import { createReadStream, realpathSync, statSync } from "node:fs";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import type { ViteDevServer } from "vite";
import type { HostPolicy } from "./hostPolicy.js";
import { hostNotAllowedMessage } from "./hostPolicy.js";
import type { AuthKernel } from "./kernel.js";
import { originFailureHint, trustedOrigin } from "./origin.js";

export type DevAccessOptions = {
  /** Files below this directory are public in production, so the login page may use them. */
  publicDir: string;
  hostPolicy: Pick<HostPolicy, "allows">;
  contentType: (extension: string) => string | undefined;
};

/**
 * Resolve a request to a regular file inside `publicDir`, or undefined.
 *
 * Only one spelling of each file is accepted: the raw request path must already
 * be canonical (no dot segments, backslashes, encoded separators, repeated
 * slashes, NUL or dotfiles), and the real path, after symlinks, must stay inside
 * the real public directory. The query string is ignored because the file is
 * served by pi-web itself, never interpreted by Vite.
 */
export function resolveDevPublicAsset(publicDir: string, rawUrl: string | undefined): string | undefined {
  if (!rawUrl || !rawUrl.startsWith("/")) return undefined; // absolute-form and "*" targets
  const rawPath = rawUrl.split(/[?#]/, 1)[0];
  if (/%(?:2f|5c|00)/i.test(rawPath) || rawPath.includes("\\")) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return undefined;
  }
  if (decoded.includes("\0") || decoded.includes("\\") || decoded.startsWith("/@")) return undefined;
  const segments = decoded.slice(1).split("/");
  if (!segments.length || segments.some((segment) => !segment || segment.startsWith("."))) return undefined;
  let root: string;
  let file: string;
  try {
    root = realpathSync(publicDir);
    file = realpathSync(resolve(root, ...segments));
  } catch {
    return undefined;
  }
  const fromRoot = relative(root, file);
  if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) return undefined;
  try {
    return statSync(file).isFile() ? file : undefined;
  } catch {
    return undefined;
  }
}

function sendPublicAsset(req: IncomingMessage, res: ServerResponse, file: string, contentType: DevAccessOptions["contentType"]): void {
  const size = statSync(file).size;
  res.writeHead(200, {
    "content-type": contentType(extname(file).toLowerCase()) || "application/octet-stream",
    "content-length": size,
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = createReadStream(file);
  stream.on("error", (error) => res.destroy(error));
  res.once("close", () => stream.destroy());
  stream.pipe(res);
}

function sendHostRejection(res: ServerResponse): void {
  res.writeHead(403, { "content-type": "text/plain; charset=utf-8", "content-length": Buffer.byteLength(hostNotAllowedMessage) });
  res.end(hostNotAllowedMessage);
}

/**
 * Every development request that is not a pi-web route ends here.
 *
 * Vite's dev middleware (module transforms, `/@id/`, `/@fs/`, the optimizer,
 * open-in-editor and HTML transforms) only ever sees authenticated requests on
 * an allowed hostname. Unauthenticated callers can read regular files from
 * `public/`, which the production build serves without authentication too, and
 * those bytes come straight from disk.
 */
export async function serveAuthenticatedViteRequest(
  vite: ViteDevServer,
  authKernel: AuthKernel,
  options: DevAccessOptions,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!options.hostPolicy.allows(req.headers.host)) return sendHostRejection(res);
  await authKernel.refreshConfig();
  const auth = await authKernel.gate(req);
  if (!auth.ok) {
    if (auth.hostRejected) return sendHostRejection(res);
    if (req.method === "GET" || req.method === "HEAD") {
      const file = resolveDevPublicAsset(options.publicDir, req.url);
      if (file) return sendPublicAsset(req, res, file, options.contentType);
    }
    if (req.method === "GET" && (req.headers.accept || "").includes("text/html")) {
      res.writeHead(302, { location: "/api/auth/login" });
      res.end();
    } else {
      res.writeHead(401, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
    }
    return;
  }
  if (
    req.method === "GET" &&
    (req.headers.accept || "").includes("text/html") &&
    auth.via === "external"
  ) {
    await authKernel.establishSession(res, auth.identity, auth.via, req);
  }
  vite.middlewares(req, res, () => {
    if (!res.writableEnded) {
      res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "Not found" }));
    }
  });
}

export class AuthenticatedViteUpgrades {
  constructor(
    private readonly authKernel: AuthKernel,
    private readonly configuredOrigin: string,
    private readonly viteHmrServer: Server,
    private readonly hostPolicy: Pick<HostPolicy, "allows">,
  ) {}

  handle(req: IncomingMessage, socket: Socket, head: Buffer): void {
    if (!this.viteHmrServer.listenerCount("upgrade")) {
      socket.destroy();
      return;
    }
    if (!this.hostPolicy.allows(req.headers.host)) {
      socket.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(hostNotAllowedMessage)}\r\n\r\n${hostNotAllowedMessage}`);
      return;
    }
    if (!trustedOrigin(req, this.configuredOrigin)) {
      socket.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(originFailureHint)}\r\n\r\n${originFailureHint}`);
      return;
    }
    socket.pause();
    void this.authKernel.gate(req).then((auth) => {
      if (!auth.ok) {
        socket.end(`HTTP/1.1 ${auth.hostRejected ? "403 Forbidden" : "401 Unauthorized"}\r\nConnection: close\r\n\r\n`);
        return;
      }
      socket.resume();
      if (!this.viteHmrServer.emit("upgrade", req, socket, head)) socket.destroy();
    }).catch(() => socket.destroy());
  }
}
