import { describe, expect, it } from "vitest";
import { createSystemInfoLifecycle, createSystemInfoResponseOwner, type IsCurrent } from "../src/systemInfo/lifecycle.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

// No DOM, network, timer, process, or native tool. Gates model independently
// ordered snapshot/metadata completions at the controller's ownership boundary.
function harness() {
  let metadata = { session: "", entries: [] as string[] };
  const requests: Array<{ session: string; entries: string[]; gate: ReturnType<typeof deferred>; current: IsCurrent }> = [];
  const renders: string[] = [];
  const invokes: Array<{ session: string; key: string }> = [];
  const lifecycle = createSystemInfoLifecycle(async current => {
    const captured = metadata;
    const gate = deferred();
    requests.push({ ...captured, gate, current });
    await gate.promise;
    if (!current()) return;
    renders.push(captured.session);
    for (const key of captured.entries) {
      if (!current()) return;
      invokes.push({ session: captured.session, key });
    }
  });
  function update(session: string, entries: string[]) {
    metadata = { session, entries };
    return lifecycle.update(JSON.stringify([session, entries]));
  }
  return { lifecycle, update, requests, renders, invokes };
}

const start = () => Promise.resolve();

describe("system-info automatic generation ownership", () => {
  it("before/after: late-metadata init/open schedule yields legacy three versus owned two invocations after Run", async () => {
    // Frozen BEFORE source schedule: each automatic refresh reread the mutable
    // contribution list only AFTER its independent system-info fetch finished.
    const gates = [deferred(), deferred()];
    let entries: string[] = [];
    const before: string[] = [];
    const legacyRefresh = async (index: number) => {
      await gates[index]!.promise;
      for (const key of entries) before.push(key);
    };
    const init = legacyRefresh(0);
    entries = ["tools"];
    const open = legacyRefresh(1);
    gates[0]!.resolve();
    gates[1]!.resolve();
    await Promise.all([init, open]);
    before.push("run");
    expect(before).toEqual(["tools", "tools", "run"]);

    const h = harness();
    const initial = h.lifecycle.ensure();
    await start();
    const populated = h.update("one", ["tools"])!;
    expect(h.lifecycle.ensure()).toBe(populated); // System open.
    await start();
    h.requests[0]!.gate.resolve();
    h.requests[1]!.gate.resolve();
    await Promise.all([initial, populated]);
    const after = [...h.invokes.map(row => row.key), "run"];
    expect(after).toEqual(["tools", "run"]);
  });
  it("coalesces init/open overlap and reuses sequential completed opens", async () => {
    const h = harness();
    h.update("one", ["tools"]);
    const initial = h.lifecycle.ensure();
    expect(h.lifecycle.ensure()).toBe(initial);
    await start();
    expect(h.requests).toHaveLength(1);
    h.requests[0]!.gate.resolve();
    await initial;
    expect(h.lifecycle.ensure()).toBe(initial);
    expect(h.invokes).toEqual([{ session: "one", key: "tools" }]);
  });

  it("does not load merely because metadata arrives before activation", () => {
    const h = harness();
    expect(h.update("one", ["tools"])).toBeUndefined();
    expect(h.requests).toEqual([]);
  });

  it("metadata before the initial fetch completes invalidates its empty snapshot", async () => {
    const h = harness();
    const initial = h.lifecycle.ensure();
    await start();
    const populated = h.update("one", ["tools"])!;
    await start();
    h.requests[0]!.gate.resolve();
    await initial;
    expect(h.renders).toEqual([]);
    h.requests[1]!.gate.resolve();
    await populated;
    expect(h.invokes).toEqual([{ session: "one", key: "tools" }]);
    expect(h.lifecycle.ensure()).toBe(populated);
  });

  it("metadata after initial completion loads the new contribution once without another open", async () => {
    const h = harness();
    const initial = h.lifecycle.ensure();
    await start();
    h.requests[0]!.gate.resolve();
    await initial;
    const populated = h.update("one", ["tools"])!;
    await start();
    h.requests[1]!.gate.resolve();
    await populated;
    expect(h.invokes).toEqual([{ session: "one", key: "tools" }]);
    expect(h.lifecycle.ensure()).toBe(populated);
  });

  it("repeated equivalent metadata does not invalidate an in-flight or completed load", async () => {
    const h = harness();
    h.update("one", ["tools"]);
    const load = h.lifecycle.ensure();
    await start();
    expect(h.update("one", ["tools"])).toBe(load);
    h.requests[0]!.gate.resolve();
    await load;
    expect(h.update("one", ["tools"])).toBe(load);
    expect(h.requests).toHaveLength(1);
  });

  it.each(["session", "contributions"] as const)("invalidates stale %s responses before render or invoke", async change => {
    const h = harness();
    h.update("one", ["old"]);
    const old = h.lifecycle.ensure();
    await start();
    const session = change === "session" ? "two" : "one";
    const current = h.update(session, ["new"])!;
    await start();
    h.requests[1]!.gate.resolve();
    await current;
    h.requests[0]!.gate.resolve();
    await old;
    expect(h.renders).toEqual([session]);
    expect(h.invokes).toEqual([{ session, key: "new" }]);
  });

  it("returning to a prior session is a fresh generation, not a cross-session cache", async () => {
    const h = harness();
    h.update("one", ["tools"]);
    const first = h.lifecycle.ensure();
    await start();
    h.requests[0]!.gate.resolve();
    await first;
    const second = h.update("two", ["tools"])!;
    await start();
    h.requests[1]!.gate.resolve();
    await second;
    const third = h.update("one", ["tools"])!;
    await start();
    expect(third).not.toBe(first);
    h.requests[2]!.gate.resolve();
    await third;
    expect(h.invokes.map(row => row.session)).toEqual(["one", "two", "one"]);
  });

  it("manual refresh replaces even an in-flight automatic generation", async () => {
    const h = harness();
    h.update("one", ["tools"]);
    const automatic = h.lifecycle.ensure();
    await start();
    const explicit = h.lifecycle.ensure(true);
    await start();
    expect(explicit).not.toBe(automatic);
    h.requests[1]!.gate.resolve();
    await explicit;
    h.requests[0]!.gate.resolve();
    await automatic;
    expect(h.invokes).toHaveLength(1);
    expect(h.lifecycle.ensure()).toBe(explicit);
    const another = h.lifecycle.ensure(true);
    await start();
    h.requests[2]!.gate.resolve();
    await another;
    expect(h.invokes).toHaveLength(2);
  });

  it("invalidates work queued before its callback even starts", async () => {
    const h = harness();
    h.update("old", ["old"]);
    const old = h.lifecycle.ensure();
    const current = h.update("new", ["new"])!;
    await start();
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]!.session).toBe("new");
    h.requests[0]!.gate.resolve();
    await Promise.all([old, current]);
    expect(h.invokes).toEqual([{ session: "new", key: "new" }]);
  });
});

describe("system-info failed snapshot ownership", () => {
  it("coalesces a failing attempt, then retries only on the next ensure", async () => {
    const gate = deferred();
    let calls = 0;
    const lifecycle = createSystemInfoLifecycle(async () => {
      calls++;
      await gate.promise;
      return calls === 1 ? false : undefined;
    });
    const failed = lifecycle.ensure();
    expect(lifecycle.ensure()).toBe(failed);
    await start();
    gate.resolve();
    await expect(failed).resolves.toBeUndefined();
    expect(calls).toBe(1); // No automatic/background retry.
    const retry = lifecycle.ensure();
    expect(retry).not.toBe(failed);
    expect(lifecycle.ensure()).toBe(retry);
    await retry;
    expect(calls).toBe(2);
    expect(lifecycle.ensure()).toBe(retry); // Success stays memoized.
  });

  it("an obsolete handled failure cannot evict a newer in-flight or successful load", async () => {
    const gates = [deferred(), deferred()];
    let calls = 0;
    const lifecycle = createSystemInfoLifecycle(async () => {
      const index = calls++;
      await gates[index]!.promise;
      return index === 0 ? false : undefined;
    });
    const old = lifecycle.ensure();
    await start();
    const current = lifecycle.ensure(true);
    await start();
    gates[0]!.resolve();
    await expect(old).resolves.toBeUndefined();
    expect(lifecycle.ensure()).toBe(current);
    gates[1]!.resolve();
    await current;
    expect(lifecycle.ensure()).toBe(current);
    expect(calls).toBe(2);
  });
});

describe("system-info section response ownership", () => {
  it("does not coalesce explicit Run/Fail dispatches; latest response alone owns render/busy state", () => {
    let generationCurrent = true;
    const begin = createSystemInfoResponseOwner(() => generationCurrent);
    const initial = begin();
    const sent: string[] = [];
    function dispatch(action: string) {
      sent.push(action);
      return begin();
    }
    const run = dispatch("run");
    const fail = dispatch("explode");
    expect(sent).toEqual(["run", "explode"]);
    expect(initial()).toBe(false);
    expect(run()).toBe(false);
    expect(fail()).toBe(true);
    generationCurrent = false;
    expect(fail()).toBe(false);
  });

  it("independent sections do not invalidate each other's actions", () => {
    const a = createSystemInfoResponseOwner(() => true);
    const b = createSystemInfoResponseOwner(() => true);
    const first = a();
    const other = b();
    expect(first()).toBe(true);
    expect(other()).toBe(true);
    a();
    expect(first()).toBe(false);
    expect(other()).toBe(true);
  });

  it("generation replacement makes all old section responses stale", async () => {
    const h = harness();
    h.update("one", ["tools"]);
    const load = h.lifecycle.ensure();
    await start();
    const begin = createSystemInfoResponseOwner(h.requests[0]!.current);
    const run = begin();
    const replacement = h.update("two", ["tools"])!;
    expect(run()).toBe(false);
    await start();
    h.requests[0]!.gate.resolve();
    h.requests[1]!.gate.resolve();
    await Promise.all([load, replacement]);
    expect(h.invokes).toEqual([{ session: "two", key: "tools" }]);
  });
});
