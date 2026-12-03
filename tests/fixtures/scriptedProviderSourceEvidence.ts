import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { constants, lstatSync, openSync, closeSync, fstatSync, readSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Cooperative source hygiene, NOT an OS sandbox or a runtime feature receipt. */
export const scriptedProjectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const MAX_FILES = 2048;
const MAX_FILE = 32 * 1024 * 1024;
const MAX_TOTAL = 128 * 1024 * 1024;
const MAX_INVENTORY = 1024 * 1024;
// These maintained bindings must be included even while newly authored/untracked.
// The complete Git inventory below remains authoritative; this is a fail-closed
// inclusion requirement, never a replacement allowlist or payload exclusion.
const REQUIRED_BINDINGS = [
  "tests/scripted-provider-wait-completion.test.ts",
  "tests/scripted-provider-resource-policy.test.ts",
  "tests/scripted-provider-quote-protocol.test.ts",
  "tests/scripted-provider-markdown-protocol.test.ts",
  "tests/scripted-provider-tree-protocol.test.ts",
  "tests/scripted-provider-reveal-protocol.test.ts",
  "tests/scripted-provider-attachment-protocol.test.ts",
  "tests/scripted-provider-next-four-protocol.test.ts",
  "tests/fixtures/scriptedProviderNextFour.ts",
  "tests/e2e/sdk-next-four-bindings.spec.ts",
  "tests/fixtures/scriptedProviderAttachments.ts",
  "tests/session-sdk-attachment-bindings.test.ts",
  "tests/fixtures/scriptedProviderReveal.ts",
  "tests/fixtures/scriptedProviderMarkdown.ts",
  "tests/session-scripted-provider-bindings.test.ts",
  "tests/e2e/sdk-provider-bindings.spec.ts",
  "tests/e2e/helpers/scriptedProviderPage.ts",
  "tests/e2e/helpers/scriptedProviderTest.ts",
  "tests/e2e/sdk-html-preview-bindings.spec.ts",
  "tests/e2e/sdk-mermaid-copy-bindings.spec.ts",
  "tests/e2e/sdk-composer-runtime-bindings.spec.ts",
  "tests/e2e/sdk-session-runtime-bindings.spec.ts",
  "tests/e2e/sdk-pending-input-bindings.spec.ts",
  "tests/e2e/sdk-stream-follow-bindings.spec.ts",
  "tests/e2e/sdk-quote-bindings.spec.ts",
  "tests/e2e/sdk-adjacent-content-bindings.spec.ts",
  "tests/e2e/sdk-streaming-markdown-core-bindings.spec.ts",
  "tests/e2e/sdk-provider-error-tree-bindings.spec.ts",
  "tests/e2e/sdk-tree-message-actions-bindings.spec.ts",
  "tests/e2e/sdk-streaming-reveal-bindings.spec.ts",
  "tests/e2e/sdk-attachment-bindings.spec.ts",
] as const;
export interface SourceEntry { readonly path: string; readonly mode: string; readonly bytes: number; readonly sha256: string }
export interface SourceSnapshot { readonly root: string; readonly head: string; readonly digest: string; readonly entries: readonly SourceEntry[] }

export function validateSourceInventory(names: readonly string[]): string[] {
  if (names.length > MAX_FILES) throw new Error("Source inventory count exceeds bound");
  let bytes = 0;
  const seen = new Set<string>();
  for (const name of names) {
    bytes += Buffer.byteLength(name, "utf8");
    if (bytes > MAX_INVENTORY || name.length > 1024 || !name || /[\p{Cc}]/u.test(name)
      || name.includes("\\") || name.startsWith("/") || name.split("/").some(part => !part || part === "." || part === "..")) {
      throw new Error("Invalid source inventory path");
    }
    if (seen.has(name)) throw new Error("Duplicate source inventory path");
    seen.add(name);
  }
  return [...names].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

function privatePath(name: string): boolean {
  // Exact private/generated roles, not a substring exclusion of legitimate auth source/tests.
  const parts = name.split("/");
  return parts.some(part => ["node_modules", ".git", ".ssh", ".aws", ".config", ".cache", ".agents", ".codex"].includes(part)
    || part === ".env" || part.startsWith(".env.") || /^(credentials|cookies|storageState)\.json$/i.test(part))
    || /(^|\/)\.pi\/(agent|web)(\/|$)/.test(name)
    || /(^|\/)(auth|trust|settings|models)\.json$/.test(name)
    || /^(dist|test-results|playwright-report|coverage)\//.test(name);
}

function checkpoint(deadline?: number): void { if (deadline !== undefined && Date.now() >= deadline) throw new Error("Source fence deadline exceeded; no certificate"); }
function git(root: string, args: string[], deadline?: number): Buffer {
  checkpoint(deadline);
  const result = execFileSync("/usr/bin/git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.untrackedCache=false", "-C", root, ...args], {
    env: { PATH: "/usr/bin:/bin", HOME: "/dev/null", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
    maxBuffer: MAX_INVENTORY, timeout: deadline === undefined ? 10_000 : Math.max(1, Math.min(10_000, deadline - Date.now())), stdio: ["ignore", "pipe", "pipe"],
  });
  checkpoint(deadline); return result;
}

function physicalFile(root: string, name: string): string {
  const path = join(root, name);
  if (relative(root, path).startsWith(`..${sep}`) || realpathSync(root) !== root) throw new Error("Source containment failed");
  let current = root;
  for (const part of name.split("/")) {
    current = join(current, part);
    if (lstatSync(current).isSymbolicLink()) throw new Error("Source symlink refused");
  }
  return path;
}

/** Whole filename inventory precedes helper source-payload hashing; Git reads its own control/ignore metadata. */
export function captureScriptedSource(expectedDigest?: string, deadline?: number): SourceSnapshot {
  checkpoint(deadline);
  if (expectedDigest !== undefined && !/^[a-f0-9]{64}$/.test(expectedDigest)) throw new Error("Invalid expected source digest");
  const root = scriptedProjectRoot;
  if (realpathSync(root) !== root || !lstatSync(root).isDirectory()) throw new Error("Nonphysical project root");
  const inventory = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], deadline);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(inventory);
  if (!text.endsWith("\0")) throw new Error("Incomplete source inventory");
  const names = validateSourceInventory(text.slice(0, -1).split("\0"));
  if (REQUIRED_BINDINGS.some(path => !names.includes(path))) throw new Error("Maintained SDK binding source missing from complete inventory");
  // Fail closed rather than quietly omit a private file newly exposed by ignore policy.
  if (names.some(privatePath)) throw new Error("Private/generated path exposed in source inventory");
  const entries: SourceEntry[] = [];
  let total = 0;
  for (const name of names) {
    checkpoint(deadline);
    const path = physicalFile(root, name);
    const before = lstatSync(path);
    if (!before.isFile() || before.size > MAX_FILE || (total += before.size) > MAX_TOTAL) throw new Error("Source file bounds/type refused");
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) throw new Error("Source identity changed");
      const digest = createHash("sha256");
      const chunk = Buffer.alloc(64 * 1024);
      let offset = 0;
      while (offset < opened.size) {
        checkpoint(deadline);
        const count = readSync(fd, chunk, 0, Math.min(chunk.length, opened.size - offset), offset);
        if (!count) throw new Error("Source truncated");
        digest.update(chunk.subarray(0, count)); offset += count;
      }
      const after = fstatSync(fd); const named = lstatSync(path);
      if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs
        || named.dev !== opened.dev || named.ino !== opened.ino || named.mode !== opened.mode) throw new Error("Source changed during capture");
      entries.push(Object.freeze({ path: name, mode: (opened.mode & 0o7777).toString(8).padStart(4, "0"), bytes: offset, sha256: digest.digest("hex") }));
    } finally { closeSync(fd); }
  }
  const head = git(root, ["rev-parse", "HEAD"], deadline).toString("utf8").trim();
  if (!/^[a-f0-9]{40}$/.test(head)) throw new Error("Invalid source HEAD");
  const aggregate = createHash("sha256");
  for (const entry of entries) aggregate.update(`${entry.path}\0${entry.mode}\0${entry.bytes}\0${entry.sha256}\n`);
  const digest = aggregate.digest("hex");
  if (expectedDigest !== undefined && expectedDigest !== digest) throw new Error("Actual source differs from expected digest");
  checkpoint(deadline); // Cooperative only: synchronous filesystem/Git work is not preemptible.
  return Object.freeze({ root, head, digest, entries: Object.freeze(entries) });
}

export function assertScriptedSourceUnchanged(before: SourceSnapshot, deadline?: number): SourceSnapshot {
  const after = captureScriptedSource(undefined, deadline);
  if (before.root !== after.root || before.head !== after.head || before.digest !== after.digest) throw new Error("Source changed during fixture lifecycle");
  return after;
}
