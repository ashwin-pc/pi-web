import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gitAnnotations, parseStatus } from "../server/shared/gitAnnotations.js";
import { gitCwdForReading } from "../server/shared/git.js";
import { findFiles, listWorkspaceDirectory, readablePath, readWorkspaceFile, writeWorkspaceFile } from "../server/shared/workspaceFiles.js";

const roots: string[] = [];
async function folder() { const root = await realpath(await mkdtemp(join(tmpdir(), "pi-web-machine-"))); roots.push(root); return root; }
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd });

describe("files anywhere on the machine", () => {
  it("lists and reads an absolute path outside the workspace, but does not write there", async () => {
    const [workspace, outside] = [await folder(), await folder()];
    await writeFile(join(outside, "notes.md"), "# Notes\n");
    const listing = await listWorkspaceDirectory(workspace, outside, true);
    expect(listing.entries).toMatchObject([{ name: "notes.md", path: join(outside, "notes.md"), kind: "file", size: 8 }]);
    const file = await readWorkspaceFile(workspace, join(outside, "notes.md"));
    expect(file).toMatchObject({ content: "# Notes\n", readOnly: true });
    await expect(writeWorkspaceFile(workspace, join(outside, "notes.md"), "changed", file.revision)).rejects.toMatchObject({ status: 403 });
    expect(await readFile(join(outside, "notes.md"), "utf8")).toBe("# Notes\n");
  });

  it("edits an absolute path inside the workspace, and refuses one that leaves it through a link", async () => {
    const [workspace, outside] = [await folder(), await folder()];
    await writeFile(join(workspace, "in.txt"), "one");
    await writeFile(join(outside, "out.txt"), "secret");
    await symlink(join(outside, "out.txt"), join(workspace, "link.txt"));
    const inside = await readWorkspaceFile(workspace, join(workspace, "in.txt"));
    expect(inside.readOnly).toBe(false);
    await writeWorkspaceFile(workspace, join(workspace, "in.txt"), "two", inside.revision);
    expect(await readFile(join(workspace, "in.txt"), "utf8")).toBe("two");
    const linked = await readWorkspaceFile(workspace, join(workspace, "link.txt"));
    expect(linked.readOnly).toBe(true);
    await expect(writeWorkspaceFile(workspace, join(workspace, "link.txt"), "x", linked.revision)).rejects.toMatchObject({ status: 403 });
    // Relative paths keep their old, stricter rule.
    await expect(readWorkspaceFile(workspace, "link.txt")).rejects.toMatchObject({ status: 403 });
    await expect(readablePath(workspace, "../x")).rejects.toMatchObject({ status: 400 });
  });

  it("shows the beginning of a folder that is too long to list", async () => {
    const root = await folder();
    for (const name of ["c.txt", "a.txt", "b.txt"]) await writeFile(join(root, name), "");
    await mkdir(join(root, "z"));
    const listing = await listWorkspaceDirectory(root, root, true, 2);
    expect(listing.entries.map((entry) => entry.name)).toEqual(["z", "a.txt"]);
    expect(listing.omitted).toBe(2);
  });

  it("explains a missing file and accepts the home folder", async () => {
    const workspace = await folder();
    await expect(readablePath(workspace, "/no/such/file")).rejects.toMatchObject({ status: 404 });
    expect((await readablePath(workspace, "~")).path).toMatch(/^\//);
  });

  it("finds files by name below a folder, nearest first, and says when it stopped early", async () => {
    const workspace = await folder();
    for (const path of ["a/b/drawer.ts", "node_modules/drawer.js", "z/Drawer.css"]) {
      await mkdir(join(workspace, path, ".."), { recursive: true });
      await writeFile(join(workspace, path), "");
    }
    const found = await findFiles(workspace, workspace, "drawer");
    expect(found.entries.map((entry) => entry.path)).toEqual([join(workspace, "z/Drawer.css"), join(workspace, "a/b/drawer.ts")]);
    expect(found.complete).toBe(true);
    expect((await findFiles(workspace, workspace, "drawer", { matches: 1, directories: 99, milliseconds: 5_000 }))).toMatchObject({ complete: false, entries: [{ name: "Drawer.css" }] });
    expect((await findFiles(workspace, workspace, " ")).entries).toEqual([]);
  });
});

describe("git marks for a folder", () => {
  it("reports changes, ignored names, the branch, and nested repositories", async () => {
    const root = await folder();
    git(root, "init", "-b", "main");
    await writeFile(join(root, ".gitignore"), "out/\n");
    await writeFile(join(root, "a b.txt"), "one\n");
    git(root, "add", "."); git(root, "commit", "-m", "first");
    await writeFile(join(root, "a b.txt"), "two\n");
    for (const name of ["out", "new", "nested"]) await mkdir(join(root, name));
    await writeFile(join(root, "new", "x.txt"), "x");
    git(join(root, "nested"), "init", "-b", "feature/x");
    const marks = await gitAnnotations(root, await listWorkspaceDirectory(root, root, true));
    expect(marks.repo).toEqual({ root, branch: "main", ahead: 0, behind: 0 });
    expect(marks.files.map((file) => [file.path, file.label])).toEqual(expect.arrayContaining([["a b.txt", "modified"], ["new/", "untracked"]]));
    expect(marks.ignored).toEqual(["out"]);
    expect(marks.repositories).toEqual({ nested: "feature/x" });
  });

  it("has nothing to say outside a repository", async () => {
    const root = await folder();
    expect(await gitAnnotations(root, await listWorkspaceDirectory(root, root, true))).toMatchObject({ files: [], ignored: [], repositories: {} });
  });

  it("does not wait for a pipe that stands where a file should be", async () => {
    const root = await folder();
    await mkdir(join(root, "odd", ".git"), { recursive: true });
    execFileSync("mkfifo", [join(root, "odd", ".git", "HEAD"), join(root, "pipe.txt")]);
    expect((await gitAnnotations(root, await listWorkspaceDirectory(root, root, true))).repositories).toEqual({ odd: "" });
    await expect(readWorkspaceFile(root, join(root, "pipe.txt"))).rejects.toMatchObject({ status: 400 });
  });

  it("shares one status between everyone who asks while git runs, and limits how many run", async () => {
    const root = await folder();
    git(root, "init", "-b", "main");
    // A git that takes long, and counts how often it is started.
    const bin = await folder();
    const log = join(bin, "log");
    await writeFile(log, "");
    await writeFile(join(bin, "git"), `#!/bin/sh\ncase "$*" in *" status "*) echo status >> "${log}"; sleep 0.4;; *check-ignore*) echo start >> "${log}"; sleep 0.1; echo end >> "${log}";; esac\n`, { mode: 0o755 });
    const path = process.env.PATH;
    const now = vi.spyOn(Date, "now");
    try {
      process.env.PATH = `${bin}:${path}`;
      const listing = { path: root, entries: [{ name: "a", kind: "file" }] };
      const first = gitAnnotations(root, listing);
      await vi.waitFor(async () => expect(await readFile(log, "utf8")).toContain("status"));
      now.mockReturnValue(Date.now() + 60_000); // Longer than a finished status is reused.
      await Promise.all([first, ...Array.from({ length: 11 }, () => gitAnnotations(root, listing))]);
      const lines = (await readFile(log, "utf8")).trim().split("\n");
      expect(lines.filter((line) => line === "status")).toHaveLength(1);
      let running = 0;
      expect(Math.max(...lines.map((line) => running += line === "start" ? 1 : line === "end" ? -1 : 0))).toBeLessThanOrEqual(4);
    } finally { process.env.PATH = path; now.mockRestore(); }
  });

  it("parses renames, detached heads and counts", () => {
    expect(parseStatus("## main...origin/main [ahead 2, behind 1]\0R  new.txt\0old.txt\0 M x\0")).toMatchObject({
      branch: "main", ahead: 2, behind: 1, files: [{ path: "new.txt", oldPath: "old.txt", label: "renamed" }, { path: "x", label: "modified" }],
    });
    expect(parseStatus("## HEAD (no branch)\0").branch).toBe("");
    expect(parseStatus("## No commits yet on trunk\0").branch).toBe("trunk");
  });

  it("reads a repository by absolute root, and keeps the workspace rule for a relative one", async () => {
    const [workspace, other] = [await folder(), await folder()];
    expect(await gitCwdForReading(new URLSearchParams({ root: other }), workspace)).toBe(other);
    await expect(gitCwdForReading(new URLSearchParams({ root: "../x" }), workspace)).rejects.toThrow("Invalid repository path");
    await expect(gitCwdForReading(new URLSearchParams({ repo: "../x" }), workspace)).rejects.toThrow("outside the workspace");
  });
});
