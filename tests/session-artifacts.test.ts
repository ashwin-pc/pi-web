import { appendFile, mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ArtifactIndex, ArtifactMentions, filePaths, folderArtifacts, sessionArtifacts } from "../server/session/sessionArtifacts.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

let nextId = 0;
const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const user = (text: string) => line({ type: "message", id: `u${++nextId}`, timestamp: `2026-01-01T00:00:${String(nextId).padStart(2, "0")}Z`, message: { role: "user", content: [{ type: "text", text }] } });
const reply = (id: string, text: string) => line({ type: "message", id, timestamp: `2026-01-01T00:01:${String(++nextId).padStart(2, "0")}Z`, message: { role: "assistant", content: [{ type: "text", text }] } });
const call = (id: string, args: object) => line({ type: "message", id, timestamp: "2026-01-01T00:02:00Z", message: { role: "assistant", content: [{ type: "toolCall", id: "c", name: "write", arguments: args }] } });

async function folder(files: string[]) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-artifacts-"));
  roots.push(cwd);
  nextId = 0;
  for (const file of files) {
    const path = join(cwd, ".pi/web/artifacts", file);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, file);
  }
  return cwd;
}
const noOtherSession = async () => { throw new Error("not found"); };
async function read(index: ArtifactIndex, file: string, cwd: string) {
  const { turns } = await sessionArtifacts(await index.read(file, cwd), "s1", cwd, noOtherSession);
  return turns.map((turn) => ({ ask: turn.ask, linked: turn.linked.map((item) => [item.name, item.entryId]), working: turn.working.map((item) => item.name) }));
}

describe("artifacts of a session", () => {
  it("groups files under the request that led to them, newest first, and separates linked from working files", async () => {
    const cwd = await folder(["a/before.png", "a/raw.json", "after one.png", "report.md"].map((name) => name.replace(" ", "-")));
    const file = join(cwd, "s1.jsonl");
    await writeFile(file, line({ type: "session", id: "s1", cwd })
      + user("Show me today's drawer")
      + call("c1", { path: `${cwd}/.pi/web/artifacts/a/raw.json` })
      + reply("r1", "Here: ![before](/api/artifacts/a/before.png).")
      + user("Fix it\n\n~~~json pi-web-attachments-v2\n{\"version\":2}\n~~~")
      + reply("r2", "Done: [report](/api/session-artifacts/s1/report.md), and ![](/api/artifacts/after-one.png)\n[gone](/api/artifacts/deleted.png)"));
    expect(await read(new ArtifactIndex(), file, cwd)).toEqual([
      { ask: "Fix it", linked: [["report.md", "r2"], ["after-one.png", "r2"]], working: [] },
      { ask: "Show me today's drawer", linked: [["before.png", "r1"]], working: ["raw.json"] },
    ]);
  });

  it("moves a file to the newest reply that links it, but not to a later tool call", async () => {
    const cwd = await folder(["page.html"]);
    const file = join(cwd, "s1.jsonl");
    await writeFile(file, user("Make a page") + reply("r1", "[page](/api/artifacts/page.html)") + user("Again") + reply("r2", "[page](/api/artifacts/page.html)") + user("Check it") + call("c1", { path: ".pi/web/artifacts/page.html" }));
    expect(await read(new ArtifactIndex(), file, cwd)).toEqual([{ ask: "Again", linked: [["page.html", "r2"]], working: [] }]);
  });

  it("ignores the artifacts folder of another project", async () => {
    const cwd = await folder(["same.png"]);
    const file = join(cwd, "s1.jsonl");
    await writeFile(file, user("Compare") + call("c1", { path: "/somewhere/else/.pi/web/artifacts/same.png" }));
    expect(await read(new ArtifactIndex(), file, cwd)).toEqual([]);
  });

  it("finds paths in any text, in time that grows with its length and not faster", () => {
    expect([...filePaths('cp x "/a/b/.pi/web/artifacts/c.png" (.pi/web/artifacts/d/e.md), ls .pi/web/artifacts/')]).toEqual([
      { folder: "/a/b/", path: "c.png" }, { folder: "", path: "d/e.md" },
    ]);
    // Long texts without spaces: base64, a repeated path, a repeated link. The first took minutes at this size.
    const started = performance.now();
    for (const text of ["a".repeat(1_000_000), ".pi/web/artifacts/".repeat(20_000), "/api/artifacts/".repeat(60_000), ".".repeat(1_000_000)]) {
      new ArtifactMentions("/a").add({ type: "message", id: "r", message: { role: "assistant", content: [{ type: "text", text: `${text} artifacts/` }, { type: "toolCall", arguments: { text } }] } });
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("continues a growing file, waits for an unfinished line, and starts over when the file was rewritten", async () => {
    const cwd = await folder(["one.png", "two.png"]);
    const file = join(cwd, "s1.jsonl");
    const index = new ArtifactIndex();
    await writeFile(file, user("One") + reply("r1", "![](/api/artifacts/one.png)"));
    expect(await read(index, file, cwd)).toHaveLength(1);
    const second = user("Two") + reply("r2", "![](/api/artifacts/two.png)");
    await appendFile(file, second.slice(0, -20));
    expect((await read(index, file, cwd)).map((turn) => turn.ask)).toEqual(["One"]);
    await appendFile(file, second.slice(-20));
    expect((await read(index, file, cwd)).map((turn) => turn.ask)).toEqual(["Two", "One"]);
    await writeFile(file, user("Only two, in a file that is longer than before it was rewritten, so that its size alone does not show the change") + reply("r9", "![](/api/artifacts/two.png)") + " ".repeat(400));
    expect((await read(index, file, cwd)).map((turn) => turn.linked)).toEqual([[["two.png", "r9"]]]);

    // Written again with the same length and the same end.
    const rewrite = (ask: string) => line({ type: "message", id: "u", timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: ask } }) + line({ type: "message", id: "r", timestamp: "2026-01-01T00:00:00Z", message: { role: "assistant", content: `![](/api/artifacts/two.png)${" ".repeat(600)}` } });
    await writeFile(file, rewrite("Old request"));
    expect((await read(index, file, cwd))[0]!.ask).toBe("Old request");
    const { mtime: mtimeOfOld } = await stat(file);
    await writeFile(file, rewrite("New request"));
    await utimes(file, mtimeOfOld, mtimeOfOld); // In the same step of the clock.
    expect((await read(index, file, cwd))[0]!.ask).toBe("New request");
    // And written again with more behind it.
    await writeFile(file, rewrite("Any request") + user("Later") + reply("r10", "![](/api/artifacts/one.png)"));
    expect((await read(index, file, cwd)).map((turn) => turn.ask)).toEqual(["Later", "Any request"]);
  });

  it("reads past the output of a tool, however long, and keeps long messages", async () => {
    const cwd = await folder(["one.png", "two.png"]);
    const file = join(cwd, "s1.jsonl");
    const output = line({ type: "message", id: "t", message: { role: "toolResult", content: [{ type: "text", text: "x".repeat(40_000_000) }] } });
    await writeFile(file, user("One") + output + reply("r1", `${"long ".repeat(500_000)}![](/api/artifacts/one.png)`) + output + user("Two") + reply("r2", "![](/api/artifacts/two.png)"));
    const before = process.memoryUsage.rss();
    expect((await read(new ArtifactIndex(), file, cwd)).map((turn) => [turn.ask, turn.linked.length])).toEqual([["Two", 1], ["One", 1]]);
    expect(process.memoryUsage.rss() - before).toBeLessThan(60_000_000);
  });

  it("keeps the place of a request that is too long to keep", async () => {
    const cwd = await folder(["one.png"]);
    const file = join(cwd, "s1.jsonl");
    const long = (id: string, text: string, size = 34_000_000) => line({ type: "message", id, timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: [...(text ? [{ type: "text", text }] : []), { type: "image", data: "x".repeat(size) }] } });
    await writeFile(file, user("Old request") + long("u-long", 'Match this "photo" \u00e9') + reply("r1", "![](/api/artifacts/one.png)"));
    const { turns } = await sessionArtifacts(await new ArtifactIndex().read(file, cwd), "s1", cwd, noOtherSession);
    expect(turns).toMatchObject([{ askEntryId: "u-long", ask: 'Match this "photo" é', linked: [{ name: "one.png" }] }]);
    await writeFile(file, user("Old request") + long("u-long", "") + reply("r1", "![](/api/artifacts/one.png)"));
    expect((await read(new ArtifactIndex(), file, cwd)).map((turn) => turn.ask)).toEqual(["A request with attachments"]);
    await writeFile(file, user("Old request") + long("u-short", "", 10) + reply("r1", "![](/api/artifacts/one.png)"));
    expect((await read(new ArtifactIndex(), file, cwd)).map((turn) => turn.ask)).toEqual(["A request with attachments"]);
    // The same text, longer than what is read of it.
    await writeFile(file, long("u-long", 'a "b" '.repeat(5_000)) + reply("r1", "![](/api/artifacts/one.png)"));
    expect((await read(new ArtifactIndex(), file, cwd))[0]!.ask).toMatch(/^a "b" a "b".*…$/);
  });

  it("lists a folder by session, and the files that no session links", async () => {
    const cwd = await folder(["one.png", "two.png", "loose.txt"]);
    for (const name of ["one", "two"]) await writeFile(join(cwd, `${name}.jsonl`), user(name) + reply(`r-${name}`, `![](/api/artifacts/${name}.png)`));
    const sessions = ["one", "two"].map((id) => ({ id, path: join(cwd, `${id}.jsonl`), title: `Session ${id}`, modified: "2026-01-01T00:00:00Z" }));
    const options = { index: new ArtifactIndex(), sessionId: "one", cwd, sessions: [...sessions, { id: "gone", path: join(cwd, "gone.jsonl"), title: "Gone", modified: "" }], cwdFor: noOtherSession };
    const all = await folderArtifacts(options);
    expect(all.sessions.map((session) => [session.title, session.linked.map((item) => item.url)])).toEqual([
      ["Session two", ["/api/session-artifacts/two/two.png"]],
      ["Session one", ["/api/session-artifacts/one/one.png"]],
    ]);
    expect(all.unlinked.map((item) => item.name)).toEqual(["loose.txt"]);
    const filtered = await folderArtifacts({ ...options, query: "TWO" });
    expect(filtered.sessions.map((session) => session.sessionId)).toEqual(["two"]);
    expect(filtered.unlinkedTotal).toBe(0);
  });
});
