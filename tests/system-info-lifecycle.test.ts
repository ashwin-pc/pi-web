import { describe, expect, it } from "vitest";
import { createSystemInfoLifecycle, createSystemInfoResponseOwner, type IsCurrent } from "../src/systemInfo/lifecycle.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const tick = () => Promise.resolve();
function harness() {
  let metadata = "";
  const requests: Array<{ key: string; current: IsCurrent; gate: ReturnType<typeof deferred> }> = [];
  const rendered: string[] = [];
  const lifecycle = createSystemInfoLifecycle(async current => {
    const key = metadata;
    const gate = deferred();
    requests.push({ key, current, gate });
    await gate.promise;
    if (current()) rendered.push(key);
  });
  const update = (key: string) => { metadata = key; return lifecycle.update(key); };
  return { lifecycle, update, requests, rendered };
}

describe("System Info activation ownership", () => {
  it("mount/closed metadata never starts work; opening loads latest key", async () => {
    const h = harness();
    h.update("old"); h.update("latest");
    await tick();
    expect(h.requests).toHaveLength(0);
    const open = h.lifecycle.setActive(true);
    await tick();
    expect(h.requests[0]!.key).toBe("latest");
    h.requests[0]!.gate.resolve(); await open;
    expect(h.rendered).toEqual(["latest"]);
  });
  it("dedupes pending notifications, not completed close/reopen loads", async () => {
    const h = harness();
    const first = h.lifecycle.setActive(true);
    expect(h.lifecycle.setActive(true)).toBe(first);
    await tick(); h.requests[0]!.gate.resolve(); await first;
    expect(h.lifecycle.setActive(true)).toBeUndefined();
    h.lifecycle.setActive(false);
    const second = h.lifecycle.setActive(true);
    expect(second).not.toBe(first);
    await tick(); h.requests[1]!.gate.resolve(); await second;
    expect(h.requests).toHaveLength(2);
  });
  it("closed-after-use session/metadata changes stay idle until reopen", async () => {
    const h = harness(); h.update("one/tools");
    const first = h.lifecycle.setActive(true);
    await tick(); h.requests[0]!.gate.resolve(); await first;
    h.lifecycle.setActive(false); h.update("two/old"); h.update("two/latest");
    await tick(); expect(h.requests).toHaveLength(1);
    const next = h.lifecycle.setActive(true);
    await tick(); h.requests[1]!.gate.resolve(); await next;
    expect(h.rendered).toEqual(["one/tools", "two/latest"]);
  });
  it.each(["session", "contributions"])("active %s replacement revokes old snapshot", async key => {
    const h = harness(); const first = h.lifecycle.setActive(true);
    await tick(); const next = h.update(key);
    await tick(); h.requests[1]!.gate.resolve(); await next;
    h.requests[0]!.gate.resolve(); await first;
    expect(h.rendered).toEqual([key]);
  });
  it("late active metadata after completion loads once without another open", async () => {
    const h = harness(); const first = h.lifecycle.setActive(true);
    await tick(); h.requests[0]!.gate.resolve(); await first;
    const latest = h.update("late tools"); await tick();
    expect(h.lifecycle.setActive(true)).toBe(latest);
    h.requests[1]!.gate.resolve(); await latest;
    expect(h.rendered).toEqual(["", "late tools"]);
  });
  it("equivalent keys are no-ops during and after loading", async () => {
    const h = harness(); h.update("one"); const first = h.lifecycle.setActive(true);
    expect(h.update("one")).toBe(first);
    await tick(); h.requests[0]!.gate.resolve(); await first;
    expect(h.update("one")).toBeUndefined(); expect(h.requests).toHaveLength(1);
  });
  it("close invalidates queued work before dispatch", async () => {
    const h = harness(); const first = h.lifecycle.setActive(true);
    h.lifecycle.setActive(false); await first;
    expect(h.requests).toHaveLength(0);
  });
  it("close invalidates an already-dispatched snapshot", async () => {
    const h = harness(); const first = h.lifecycle.setActive(true);
    await tick(); h.lifecycle.setActive(false);
    h.requests[0]!.gate.resolve(); await first; expect(h.rendered).toEqual([]);
  });
  it("close prevents later sequential section dispatches", async () => {
    const gate = deferred(); const sections: string[] = [];
    const life = createSystemInfoLifecycle(async current => {
      for (const section of ["first", "later"]) {
        if (!current()) return;
        sections.push(section); await gate.promise;
      }
    });
    const first = life.setActive(true); await tick(); life.setActive(false);
    gate.resolve(); await first; expect(sections).toEqual(["first"]);
  });
  it("explicit refresh replaces pending work", async () => {
    const h = harness(); const first = h.lifecycle.setActive(true); await tick();
    const next = h.lifecycle.refresh(); await tick();
    h.requests[0]!.gate.resolve(); await first;
    expect(h.lifecycle.setActive(true)).toBe(next);
    h.requests[1]!.gate.resolve(); await next; expect(h.rendered).toHaveLength(1);
  });
  it("explicit inactive refresh does not activate later metadata loading", async () => {
    const h = harness(); const first = h.lifecycle.refresh(); await tick();
    h.requests[0]!.gate.resolve(); await first;
    h.update("closed change"); await tick(); expect(h.requests).toHaveLength(1);
  });
  it("failure clears pending without background retry; reopen retries", async () => {
    let calls = 0;
    const life = createSystemInfoLifecycle(async () => { calls++; return false; });
    const first = life.setActive(true); expect(life.setActive(true)).toBe(first);
    await first; expect(calls).toBe(1); expect(life.setActive(true)).toBeUndefined();
    life.setActive(false); await life.setActive(true); expect(calls).toBe(2);
  });
  it("obsolete rejection cannot clear newer pending ownership", async () => {
    const oldGate = deferred(); const newGate = deferred(); let calls = 0;
    const life = createSystemInfoLifecycle(async () => {
      if (++calls === 1) { await oldGate.promise; throw new Error("old"); }
      await newGate.promise;
    });
    const old = life.setActive(true)!; const rejected = expect(old).rejects.toThrow("old");
    await tick(); const next = life.refresh(); await tick();
    oldGate.resolve(); await rejected;
    expect(life.setActive(true)).toBe(next);
    newGate.resolve(); await next;
  });
});

describe("System Info section response ownership", () => {
  it("every Run/Fail dispatch has independent latest-response authority", () => {
    let current = true; const begin = createSystemInfoResponseOwner(() => current);
    const run = begin(); const fail = begin();
    expect(run()).toBe(false); expect(fail()).toBe(true);
    current = false; expect(fail()).toBe(false);
  });
  it("sections are independent", () => {
    const a = createSystemInfoResponseOwner(() => true); const b = createSystemInfoResponseOwner(() => true);
    const first = a(); const other = b(); a();
    expect(first()).toBe(false); expect(other()).toBe(true);
  });
});
