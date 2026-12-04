import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CODES = /\b(?:EADDRINUSE|EADDRNOTAVAIL|ECONNREFUSED|ECONNRESET|ENOENT|EACCES|EPERM|ETIMEDOUT|ERR_MODULE_NOT_FOUND|ERR_INVALID_ARG_TYPE)\b/g;
/** Keep ordinary error causes, but omit structured/private payload lines. Stack
 * locations are projected separately; raw windows remain private mode0600. */
function publicErrorMessage(message: string): string {
  const structured = message.search(/[\[{]/);
  const prose = structured < 0 ? message : message.slice(0, structured);
  const sanitized = prose
    .replace(/\b[A-Za-z0-9_+/=-]{64,}\b/g, "[opaque value redacted]")
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/\b(?:authorization|proxy-authorization|cookie|set-cookie|headers?|env(?:ironment)?|prompt|context|messages|body|blob|payload)\b[\s\S]*/i, "[private payload omitted: headers, env, prompt or context]")
    .replace(/\b(?:Bearer\s+\S+|piw_[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]+)\b/gi, "[credential redacted]")
    .replace(/\b(?:[A-Z][A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD)|TOKEN|KEY|SECRET|PASSWORD)\s*[=:]\s*\S+/g, "[credential assignment redacted]")
    .replace(/\b(?:token|api[_-]?key|secret|password)\s*[=:]\s*\S+/gi, "[credential redacted]")
    .replace(/https?:\/\/[^\s)]+/gi, "<url>")
    .replace(/(?:file:\/\/)?\/[^\s,;)]+/g, "<path>")
    .replace(/(["'`])[^\r\n]*?\1/g, "[quoted value redacted]")
    .replace(/[\x00-\x1f\x7f]/g, " ");
  return (sanitized + (structured < 0 ? "" : "[structured payload omitted]")).slice(0, 512);
}
export function sanitizedFixtureStack(raw: string): string {
  const lines: string[] = [];
  for (const line of raw.slice(-16_384).split(/\r?\n/)) {
    const error = /\b(Error|TypeError|ReferenceError|SyntaxError|RangeError|AggregateError|AssertionError)(?:\s*\[[A-Z_]+\])?:\s*(.*)$/.exec(line);
    const codes = [...new Set(line.match(CODES) ?? [])];
    if (error && !/^\s*(?:at |[\[{])/.test(line)) lines.push(`${error[1]}${codes.length ? ` [${codes.join(", ")}]` : ""}: ${publicErrorMessage(error[2] ?? "")}`);
    else if (codes.length) lines.push(`${codes.join(" ")} [unstructured log payload omitted]`);
    // Keep only the location, never arbitrary function names or source excerpts.
    const frame = /^\s+at (?:[^()\r\n]* \()?((?:file:\/\/)?\/[^\s)]+|node:[^\s)]+):(\d{1,7}):(\d{1,7})\)?$/.exec(line);
    if (frame) {
      const path = frame[1]!.replace(/^file:\/\//, "");
      const local = path.startsWith(`${project}/`) ? path.slice(project.length + 1) : undefined;
      // Only ordinary repository code paths, never fixture data or dependencies.
      const safe = local && /^(?:src\/|server\/|tests\/|server\.ts$|supervisor\.ts$)/.test(local)
        && /^[a-zA-Z0-9_./-]+\.[cm]?[jt]sx?$/.test(local) && !local.split("/").includes("..") ? `<project>/${local}`
        : /^node:[a-zA-Z0-9_/-]+$/.test(path) ? path : "<external>";
      lines.push(`    at ${safe}:${frame[2]}:${frame[3]}`);
    }
    if (lines.length >= 48) break;
  }
  return lines.join("\n").slice(0, 8192) || "[no error cause/stack/code in retained output; unstructured prose redacted]";
}
export function fixtureChannels(stdout: string, stderr: string): string {
  return `stdout (sanitized):\n${sanitizedFixtureStack(stdout)}\nstderr (sanitized):\n${sanitizedFixtureStack(stderr)}`;
}
/** Only callers' bounded scalar classifications, never arbitrary DTO values. */
export function fixtureMismatch(label: string, expected: number | boolean, actual: number | boolean): string {
  return `${label}; expected=${expected}, actual=${actual}`;
}
