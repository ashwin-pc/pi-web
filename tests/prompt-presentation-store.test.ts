import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { createPromptPresentationStore, MAX_PROMPT_PRESENTATIONS_PER_SESSION } from "../server/session/promptPresentationStore.js";
import { createSessionUiStateStore } from "../server/sessionUiState.js";
import { preparePromptPresentation } from "../server/session/promptPresentation.js";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-presentation-store-")); dirs.push(dir);
  const uiFile = join(dir, "ui-state.json");
  return { dir, uiFile, store: createPromptPresentationStore(`${uiFile}.prompt-presentations`) };
}
function record(index: number, sessionId = "session") {
  return { ...preparePromptPresentation("Literal task", { label: "Task", body: "Literal task", sourceSessionId: "sender" })!.descriptor, sessionId, entryId: `entry-${index}` };
}

describe("bounded server-only prompt presentation files", () => {
  it("serializes concurrent appends and retains exactly the newest 256 records per session", async () => {
    const { store } = await fixture();
    expect(MAX_PROMPT_PRESENTATIONS_PER_SESSION).toBe(256);
    await Promise.all(Array.from({ length: 280 }, (_, index) => store.save(record(index))));
    await store.save(record(0, "other"));
    const records = await store.read("session");
    expect(records.map(item => item.entryId)).toEqual(Array.from({ length: 256 }, (_, index) => `entry-${index + 24}`));
    expect(await store.read("other")).toEqual([record(0, "other")]);
    expect(await createPromptPresentationStore(store.directory).read("session")).toEqual(records);
  });

  it("replacement moves an actual entry to newest without duplicate records", async () => {
    const { store } = await fixture();
    await Promise.all(Array.from({ length: 256 }, (_, index) => store.save(record(index))));
    await store.save({ ...record(0), label: "Updated label" });
    await store.save(record(256));
    const records = await store.read("session");
    expect(records).toHaveLength(256);
    expect(records.some(item => item.entryId === "entry-1")).toBe(false);
    expect(records.at(-2)).toMatchObject({ entryId: "entry-0", label: "Updated label" });
    expect(records.at(-1)?.entryId).toBe("entry-256");
    expect(records.filter(item => item.entryId === "entry-0")).toHaveLength(1);
  });

  it("does not initialize or mutate shared UI state, its revisions, history or backup files", async () => {
    const { dir, uiFile, store } = await fixture();
    const ui = createSessionUiStateStore(uiFile);
    expect((await ui.read()).initialized).toBe(false);
    await store.save(record(0));
    expect((await ui.read()).initialized).toBe(false);
    await expect(readFile(uiFile)).rejects.toMatchObject({ code: "ENOENT" });
    await ui.patch({ expectedRevision: 0, initialize: true, pinnedFolders: ["/fixture"] });
    const snapshot = async () => {
      const names = (await readdir(dir)).filter(name => name === "ui-state.json" || name.startsWith("ui-state.json.bak-") || name === "ui-state.json.history.json").sort();
      return Promise.all(names.map(async name => [name, await readFile(join(dir, name), "utf8")]));
    };
    const before = await snapshot();
    await Promise.all(Array.from({ length: 8 }, (_, index) => store.save(record(index))));
    expect(await snapshot()).toEqual(before);
    expect(await ui.read()).not.toHaveProperty("promptPresentations");
    expect((await ui.read()).revision).toBe(1);
  });

  it("uses safe hashed filenames and deletes only the specified session's independent file", async () => {
    const { dir, store } = await fixture();
    await store.save(record(0)); await store.save(record(1, "other"));
    const files = await readdir(store.directory);
    expect(files).toHaveLength(2);
    for (const file of files) expect(file).toMatch(/^[a-f0-9]{64}\.json$/);
    const outside = join(dir, "do-not-delete.json"); await writeFile(outside, "owned fixture");
    await store.remove("../../do-not-delete.json");
    expect(await readFile(outside, "utf8")).toBe("owned fixture");
    await store.remove("session");
    expect(await store.read("session")).toEqual([]);
    expect(await store.read("other")).toEqual([record(1, "other")]);
    expect(await readdir(store.directory)).toHaveLength(1);
  });

  it("missing, corrupt and cross-session files fail closed and a later valid save repairs cosmetic state", async () => {
    const { store } = await fixture();
    expect(await store.read("session")).toEqual([]);
    await store.save(record(0));
    const file = join(store.directory, (await readdir(store.directory))[0]);
    for (const data of ["not JSON", JSON.stringify({ version: 1, sessionId: "other", records: [record(0)] }), JSON.stringify({ version: 1, sessionId: "session", records: [{ ...record(0), promptHash: "bad" }] })]) {
      await writeFile(file, data);
      expect(await store.read("session")).toEqual([]);
    }
    await store.save(record(1));
    expect(await store.read("session")).toEqual([record(1)]);
    expect(await readdir(store.directory)).toEqual([file.split(/[\\/]/).at(-1)]);
  });

  it("filesystem rejection leaves the queue recoverable with no leaked temporary files", async () => {
    const { store } = await fixture();
    await writeFile(store.directory, "blocked directory");
    await expect(store.save(record(0))).rejects.toBeDefined();
    expect(await store.read("session")).toEqual([]);
    await rm(store.directory);
    await store.save(record(1));
    expect(await store.read("session")).toEqual([record(1)]);
    expect((await readdir(store.directory)).every(name => name.endsWith(".json"))).toBe(true);
  });
});
