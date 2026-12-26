import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createShallowLister, type ShallowListMetrics } from "../server/session/shallowList.js";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))));

describe("shallow session listing", () => {
  it("projects bounded metadata without depending on transcript body size", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "pi-web-shallow-"));
    roots.push(cwd);
    const directory = join(cwd, "sessions");
    await mkdir(directory);
    const id = "019f328a-bc2c-772b-a095-81b1ad27d054";
    const path = join(directory, `2026-07-05T13-49-40-780Z_${id}.jsonl`);
    const lines = [
      { type: "session", id, timestamp: "2026-07-05T13:49:40.780Z", cwd },
      { type: "message", message: { role: "user", content: [{ type: "text", text: " First   prompt " }] } },
      { type: "session_info", name: "Initial" },
    ].map(JSON.stringify);
    const inflatedBody = `${JSON.stringify({ type: "message", message: { role: "assistant", content: "x".repeat(1024) } })}\n`.repeat(100);
    await writeFile(path, `${lines.join("\n")}\n${inflatedBody}${JSON.stringify({ type: "session_info", name: "Late rename" })}\n`);

    const baseline: ShallowListMetrics = { files: 0, bytesRead: 0 };
    const [info] = await createShallowLister().list(cwd, directory, baseline);
    expect(info).toMatchObject({ id, cwd, name: "Late rename", firstMessage: "First prompt", created: "2026-07-05T13:49:40.780Z" });
    expect(info.messageCount).toBeUndefined();

    await writeFile(path, `${lines.join("\n")}\n${inflatedBody.repeat(10)}${JSON.stringify({ type: "session_info", name: "Late rename" })}\n`);
    const inflated: ShallowListMetrics = { files: 0, bytesRead: 0 };
    await createShallowLister().list(cwd, directory, inflated);
    expect(inflated).toEqual(baseline);
    expect(inflated.bytesRead).toBeLessThanOrEqual(40 * 1024);
  });

  it("keeps bounded per-session work as visited cwd and corpus size grow", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-web-soak-"));
    roots.push(root);
    const metrics: ShallowListMetrics = { files: 0, bytesRead: 0 };
    let listed = 0;
    for (let cwdIndex = 0; cwdIndex < 20; cwdIndex += 1) {
      const cwd = join(root, `cwd-${cwdIndex}`);
      const directory = join(cwd, "sessions");
      await mkdir(directory, { recursive: true });
      for (let sessionIndex = 0; sessionIndex < 10; sessionIndex += 1) {
        const id = `${cwdIndex}-${sessionIndex}`;
        const path = join(directory, `2026-07-05T13-49-40-780Z_${id}.jsonl`);
        const header = JSON.stringify({ type: "session", id, timestamp: "2026-07-05T13:49:40.780Z", cwd });
        const prompt = JSON.stringify({ type: "message", message: { role: "user", content: "Prompt" } });
        await writeFile(path, `${header}\n${prompt}\n${"x".repeat(96 * 1024)}\n`);
      }
      listed += (await createShallowLister().list(cwd, directory, metrics)).length;
    }
    expect(listed).toBe(200);
    expect(metrics.files).toBe(200);
    expect(metrics.bytesRead).toBeLessThanOrEqual(metrics.files * 40 * 1024);
  });

  it("reads on past a system prompt larger than the head until the first user message", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "pi-web-system-prompt-"));
    roots.push(cwd);
    const directory = join(cwd, "sessions");
    await mkdir(directory);
    const id = "01a2aa46-8ee1-7379-a2f4-f8f1a97d636f";
    const path = join(directory, `2026-12-24T22-58-00-545Z_${id}.jsonl`);
    // Two-byte characters, so that a read boundary falls inside a character.
    const systemPrompt = { type: "message", message: { role: "system", content: "é".repeat(45 * 1024) } };
    const lines = [
      { type: "session", id, timestamp: "2026-12-24T22:58:00.545Z", cwd },
      systemPrompt,
      { type: "message", message: { role: "user", content: [{ type: "image", data: "aGVsbG8=" }] } },
      { type: "message", message: { role: "user", content: [{ type: "text", text: "Is that an  open issue?" }] } },
      { type: "message", message: { role: "user", content: "A later prompt" } },
    ].map((line) => JSON.stringify(line));
    const transcript = `${JSON.stringify({ type: "message", message: { role: "assistant", content: "x".repeat(1024) } })}\n`.repeat(300);
    await writeFile(path, `${lines.join("\n")}\n${transcript}${JSON.stringify({ type: "session_info", name: "Late rename" })}\n`);
    expect(Buffer.byteLength(JSON.stringify(systemPrompt))).toBeGreaterThan(32 * 1024);

    const metrics: ShallowListMetrics = { files: 0, bytesRead: 0 };
    const [info] = await createShallowLister().list(cwd, directory, metrics);
    expect(info).toMatchObject({ id, name: "Late rename", firstMessage: "Is that an open issue?" });
    // The 32 KiB head, one 64 KiB step to pass the system prompt, and the 8 KiB tail.
    expect(metrics.bytesRead).toBe((32 + 64 + 8) * 1024);
  });

  it("stops looking for a user message at one mebibyte", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "pi-web-no-prompt-"));
    roots.push(cwd);
    const directory = join(cwd, "sessions");
    await mkdir(directory);
    const id = "no-user-message";
    const header = JSON.stringify({ type: "session", id, timestamp: "2026-07-05T13:49:40.780Z", cwd });
    const assistant = `${JSON.stringify({ type: "message", message: { role: "assistant", content: "x".repeat(1024) } })}\n`;
    const late = JSON.stringify({ type: "message", message: { role: "user", content: "Too far in" } });
    await writeFile(join(directory, `2026-07-05T13-49-40-780Z_${id}.jsonl`), `${header}\n${assistant.repeat(2048)}${late}\n`);

    const metrics: ShallowListMetrics = { files: 0, bytesRead: 0 };
    const [info] = await createShallowLister().list(cwd, directory, metrics);
    expect(info.id).toBe(id);
    // The tail is still read for a rename, but a user message found there is a later one, not the first.
    expect(info.firstMessage).toBeUndefined();
    expect(metrics.bytesRead).toBe((1024 + 8) * 1024);
  });

  it("stat-gated cache makes a repeated scan read zero bytes", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "pi-web-cache-"));
    roots.push(cwd);
    const directory = join(cwd, "sessions");
    await mkdir(directory);
    const lister = createShallowLister();
    const mkSession = async (name: string, id: string) => {
      const path = join(directory, `2026-07-05T13-49-40-780Z_${id}.jsonl`);
      await writeFile(path, `${JSON.stringify({ type: "session", id, timestamp: "2026-07-05T13:49:40.780Z", cwd })}\n${JSON.stringify({ type: "session_info", name })}\n`);
      return path;
    };
    await mkSession("Alpha", "a");
    await mkSession("Beta", "b");

    const first: ShallowListMetrics = { files: 0, bytesRead: 0 };
    const firstList = await lister.list(cwd, directory, first);
    expect(first.files).toBe(2);
    expect(first.bytesRead).toBeGreaterThan(0);

    // The same directory, unchanged, must be served entirely from the stat-gated
    // cache: stat the 2 files, read 0 bytes (#112 regression guard).
    const second: ShallowListMetrics = { files: 0, bytesRead: 0 };
    const secondList = await lister.list(cwd, directory, second);
    expect(second.files).toBe(2);
    expect(second.bytesRead).toBe(0);
    expect(secondList).toEqual(firstList);

    // Appending to one file invalidates only that entry (size changed); the other
    // stays cached. The rebuilt DTO must reflect the new tail bytes.
    const betaPath = join(directory, `2026-07-05T13-49-40-780Z_b.jsonl`);
    await writeFile(betaPath, `${JSON.stringify({ type: "session_info", name: "Beta renamed" })}\n`, { flag: "a" });
    const third: ShallowListMetrics = { files: 0, bytesRead: 0 };
    const thirdList = await lister.list(cwd, directory, third);
    expect(third.files).toBe(2);
    expect(third.bytesRead).toBeGreaterThan(0);
    expect(third.bytesRead).toBeLessThan(second.bytesRead + 40 * 1024);
    expect(thirdList.find((s) => s.id === "b")?.name).toBe("Beta renamed");
    expect(thirdList.find((s) => s.id === "a")?.name).toBe("Alpha");
  });

  it("keeps the cache warm across directories (multi-cwd list)", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-web-multicwd-"));
    roots.push(root);
    const mkSession = async (directory: string, name: string, id: string) => {
      await writeFile(join(directory, `2026-07-05T13-49-40-780Z_${id}.jsonl`),
        `${JSON.stringify({ type: "session", id, timestamp: "2026-07-05T13:49:40.780Z", cwd: directory })}\n${JSON.stringify({ type: "session_info", name })}\n`);
    };
    const dirA = join(root, "a", "sessions");
    const dirB = join(root, "b", "sessions");
    await mkdir(dirA, { recursive: true });
    await mkdir(dirB, { recursive: true });
    await mkSession(dirA, "Alpha", "a");
    await mkSession(dirB, "Beta", "b");

    // Model the multi-cwd pathology (service.list() scans one directory per known
    // cwd via Promise.all): a second directory's scan must NOT evict the first's
    // entries. Each dir owns its own inner map. Concurrent like production; we
    // assert BOTH stay warm — on a flattened single shared map only one survives
    // a concurrent pair, so at least one of these re-reads (deterministic FAIL).
    const lister = createShallowLister();
    await Promise.all([lister.list(dirA, dirA), lister.list(dirB, dirB)]);
    const againA: ShallowListMetrics = { files: 0, bytesRead: 0 };
    const againB: ShallowListMetrics = { files: 0, bytesRead: 0 };
    const [listA, listB] = await Promise.all([
      lister.list(dirA, dirA, againA),
      lister.list(dirB, dirB, againB),
    ]);
    expect(againA.bytesRead).toBe(0); // FAILS with a single shared map
    expect(againB.bytesRead).toBe(0); // FAILS with a single shared map
    expect(listA[0]?.name).toBe("Alpha");
    expect(listB[0]?.name).toBe("Beta");
  });
});
