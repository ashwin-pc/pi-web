import { extname } from "node:path";

/**
 * Headers for files that are sent as they are. Pages and SVGs can hold scripts. Opened in
 * a tab, those would run with pi-web's origin and the user's session, and could run shell
 * commands. A sandbox without "allow-same-origin" gives the file no origin at all.
 */
type Headers = Record<string, string>;
const nosniff = { "x-content-type-options": "nosniff" };

/** The browser's own PDF viewer does not start inside a sandbox, and a PDF runs no page script. */
function sandbox(path: string, allow: string): Headers {
  return extname(path).toLowerCase() === ".pdf" ? {} : { "content-security-policy": `sandbox${allow && ` ${allow}`}` };
}

/** A file from anywhere on the machine. Another site must not be able to embed it. */
export function rawFileHeaders(path: string): Headers {
  return { ...nosniff, "cross-origin-resource-policy": "same-origin", ...sandbox(path, "allow-scripts") };
}

/** A picture needs no scripts, also when it is an SVG. */
export function imageHeaders(path: string): Headers {
  return { ...nosniff, "cross-origin-resource-policy": "same-origin", ...sandbox(path, "") };
}

/**
 * An artifact. Its scripts run as they do in a preview, and its links can open a new tab.
 * There is no resource policy: a page without an origin is another site to the browser,
 * and an artifact page may show pictures that are artifacts too.
 */
export function artifactHeaders(path: string): Headers {
  return { ...nosniff, ...sandbox(path, "allow-scripts allow-popups allow-popups-to-escape-sandbox") };
}
