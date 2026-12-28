import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { gitLabel, type GitFileStatus } from "./git.js";
import { loadGitExecution } from "./gitExecution.js";
import { readAtMost } from "./workspaceFiles.js";
import { createLimiter, mapConcurrent } from "./concurrency.js";

/**
 * What git knows about the files in one folder, for the marks in the file browser.
 *
 * The browser asks for every folder it opens, so the work per folder is bounded:
 * the repository root is found without starting git, one `git status` per
 * repository is shared by all folders for a few seconds, and only the check for
 * ignored names runs per folder. At most a few of these run at once, however many
 * folders and tabs ask. Issue #110 describes the hang that a process
 * per file or per poll causes.
 */
export type GitAnnotations = {
  ok: true;
  path: string;
  repo?: { root: string; branch: string; ahead: number; behind: number };
  /** Changed files of the whole repository, with paths from its root. An untracked folder is one entry that ends in "/". */
  files: GitFileStatus[];
  /** Names in this folder that git ignores. */
  ignored: string[];
  /** Folders in this folder that are repositories themselves, with their branch. */
  repositories: Record<string, string>;
};

type RepositoryStatus = { branch: string; ahead: number; behind: number; files: GitFileStatus[] };

const STATUS_TTL_MS = 2_000;
const limited = createLimiter(4);
/** `at` is when the status was known. It stays undefined while git runs, and everyone who asks then shares that run. */
const statuses = new Map<string, { at?: number; result: Promise<RepositoryStatus> }>();

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv, input?: string) {
  return new Promise<string>((resolvePromise, reject) => {
    const child = execFile("git", args, { cwd, env, timeout: 15_000, maxBuffer: 20 * 1024 * 1024 }, (error, stdout) => {
      // check-ignore reports "nothing is ignored" with exit code 1.
      if (error && !(input !== undefined && error.code === 1)) reject(error);
      else resolvePromise(stdout);
    });
    if (input !== undefined) { child.stdin?.on("error", () => undefined); child.stdin?.end(input); }
  });
}

/** Parses `git status --porcelain=v1 -z -b`: unlike the line format, it never quotes a path. */
export function parseStatus(output: string): RepositoryStatus {
  const fields = output.split("\0");
  const header = fields[0]?.startsWith("## ") ? fields.shift()!.slice(3) : "";
  const files: GitFileStatus[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]!;
    if (field.length < 4) continue;
    const [indexStatus, worktreeStatus] = [field[0]!, field[1]!];
    const renamed = "RC".includes(indexStatus) || "RC".includes(worktreeStatus);
    const oldPath = renamed ? fields[++index] : undefined;
    files.push({
      path: field.slice(3), ...(oldPath ? { oldPath } : {}), indexStatus, worktreeStatus,
      label: gitLabel(indexStatus, worktreeStatus), staged: indexStatus !== " " && indexStatus !== "?",
    });
  }
  return {
    branch: header.replace(/^No commits yet on /, "").split("...")[0]!.replace(/ \[.*$/, "").replace(/^HEAD \(no branch\)$/, ""),
    ahead: Number(header.match(/ahead (\d+)/)?.[1] || 0),
    behind: Number(header.match(/behind (\d+)/)?.[1] || 0),
    files,
  };
}

function repositoryStatus(root: string) {
  const known = statuses.get(root);
  if (known && (known.at === undefined || Date.now() - known.at < STATUS_TTL_MS)) return known.result;
  const result = limited(async () => {
    const execution = await loadGitExecution(root);
    return parseStatus(await run(root, execution.args(["status", "--porcelain=v1", "-z", "-b"]), execution.env));
  });
  const entry: { at?: number; result: Promise<RepositoryStatus> } = { result };
  statuses.set(root, entry);
  void result.then(() => { entry.at = Date.now(); }, () => { if (statuses.get(root) === entry) statuses.delete(root); });
  // Only finished ones make room: a run that is still going must stay shared.
  if (statuses.size > 50) for (const [key, { at }] of statuses) if (at !== undefined) { statuses.delete(key); break; }
  return result;
}

const exists = (path: string) => stat(path).then(() => true, () => false);

export async function repositoryRoot(directory: string): Promise<string | undefined> {
  for (let current = resolve(directory); ; current = dirname(current)) {
    if (await exists(join(current, ".git"))) return current;
    if (dirname(current) === current) return undefined;
  }
}

/** The branch, or the start of the commit. Both files are one short line in any real repository. */
async function branchOf(root: string) {
  const readLine = async (file: string) => (await readAtMost(file, 4_096)).toString("utf8").trim();
  try {
    let gitDirectory = join(root, ".git");
    if ((await stat(gitDirectory)).isFile()) {
      const target = (await readLine(gitDirectory)).match(/^gitdir:\s*(.+)$/m)?.[1]?.trim();
      if (!target) return "";
      gitDirectory = isAbsolute(target) ? target : join(root, target);
    }
    const head = await readLine(join(gitDirectory, "HEAD"));
    return head.startsWith("ref: refs/heads/") ? head.slice("ref: refs/heads/".length) : head.slice(0, 8);
  } catch { return ""; }
}

export async function gitAnnotations(directory: string, listing: { path: string; entries: Array<{ name: string; kind: string }> }): Promise<GitAnnotations> {
  const names = listing.entries.map((entry) => entry.name).filter((name) => name !== ".git");
  const repositories: Record<string, string> = {};
  const folders = listing.entries.filter((entry) => entry.kind === "directory" && entry.name !== ".git");
  await mapConcurrent(folders, 32, async ({ name }) => {
    if (await exists(join(directory, name, ".git"))) repositories[name] = await branchOf(join(directory, name));
  });
  const base = { ok: true as const, path: listing.path, files: [], ignored: [], repositories };
  const root = await repositoryRoot(directory);
  if (!root) return base;
  try {
    const [status, ignored] = await Promise.all([
      repositoryStatus(root),
      names.length ? limited(async () => run(directory, ["--no-optional-locks", "check-ignore", "-z", "--stdin"], (await loadGitExecution(root)).env, `${names.join("\0")}\0`)) : "",
    ]);
    return { ...base, repo: { root, branch: status.branch, ahead: status.ahead, behind: status.behind }, files: status.files, ignored: ignored.split("\0").filter(Boolean) };
  } catch {
    // A repository that git refuses to read (another owner, damaged) is still a folder that can be browsed.
    return base;
  }
}
