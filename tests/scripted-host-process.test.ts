import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stopScriptedChild } from "./fixtures/scriptedHostShutdown.js";

async function start(script: string) {
  const child = spawn(process.execPath, ["-e", script], {
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const lines = createInterface({ input: child.stdout! });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const [line] = await Promise.race([
      once(lines, "line"),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Child readiness deadline exceeded")), 2000);
      }),
      once(child, "error").then(([error]) => {
        throw error;
      }),
      closed.then(() => {
        throw new Error("Child exited before readiness");
      }),
    ]);
    return { child, closed, line: String(line) };
  } catch (error) {
    await stopScriptedChild(child, closed, 50);
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    lines.close();
  }
}

describe.skipIf(process.platform === "win32")("owned process-group cleanup", () => {
  it("waits for closure and is safe to repeat", async () => {
    const owned = await start('setInterval(() => {}, 1000); console.log("ready");');
    try {
      await stopScriptedChild(owned.child, owned.closed, 100);
      await stopScriptedChild(owned.child, owned.closed, 100);
      expect(owned.child.signalCode).toBe("SIGTERM");
    } finally {
      await stopScriptedChild(owned.child, owned.closed, 50);
    }
  });
  it("escalates when the owned child ignores TERM", async () => {
    const owned = await start(
      'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); console.log("ready");',
    );
    try {
      await stopScriptedChild(owned.child, owned.closed, 50);
      expect(owned.child.signalCode).toBe("SIGKILL");
    } finally {
      await stopScriptedChild(owned.child, owned.closed, 50);
    }
  });
  it("kills a descendant without inherited pipes after its parent closes", async () => {
    const descendant =
      'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); process.send("ready");';
    const owned = await start(
      `const child = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(descendant)}], {stdio: ["ignore", "ignore", "ignore", "ipc"]}); child.once("message", () => console.log("ready:" + child.pid)); setInterval(() => {}, 1000);`,
    );
    const pid = Number(owned.line.split(":")[1]);
    try {
      expect(pid).toBeGreaterThan(0);
      await stopScriptedChild(owned.child, owned.closed, 50);
      await expect
        .poll(
          () => {
            try {
              process.kill(pid, 0);
              return false;
            } catch (error) {
              return (error as NodeJS.ErrnoException).code === "ESRCH";
            }
          },
          { timeout: 2000 },
        )
        .toBe(true);
    } finally {
      await stopScriptedChild(owned.child, owned.closed, 50);
    }
  });
  it("kills a descendant holding the pipes after its parent exits", async () => {
    const descendant =
      'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); console.log("ready:" + process.pid);';
    const owned = await start(
      `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(descendant)}], {stdio: ["ignore", "inherit", "inherit"]}); setInterval(() => {}, 1000);`,
    );
    const pid = Number(owned.line.split(":")[1]);
    try {
      expect(pid).toBeGreaterThan(0);
      await stopScriptedChild(owned.child, owned.closed, 50);
      await expect
        .poll(
          () => {
            try {
              process.kill(pid, 0);
              return false;
            } catch (error) {
              return (error as NodeJS.ErrnoException).code === "ESRCH";
            }
          },
          { timeout: 2000 },
        )
        .toBe(true);
    } finally {
      await stopScriptedChild(owned.child, owned.closed, 50);
    }
  });
});

describe.skipIf(process.platform === "win32")("post-close process-group signal model", () => {
  const pid = 2_000_000_000;
  const child = { pid } as ChildProcess;
  const fault = (code: string) => Object.assign(new Error(`kill ${code}`), { code });
  const model = (signal: (value: Parameters<typeof process.kill>[1]) => ReturnType<typeof process.kill>) =>
    vi.spyOn(process, "kill").mockImplementation((target, value) => {
      expect(target).toBe(-pid);
      return signal(value);
    });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("accepts final EPERM only when signal 0 verifies the closed group is now missing", async () => {
    const kill = model((value) => {
      if (value === "SIGKILL") throw fault("EPERM");
      if (value === 0) throw fault("ESRCH");
      return true;
    });
    await expect(stopScriptedChild(child, Promise.resolve(), 50)).resolves.toBeUndefined();
    expect(kill.mock.calls).toEqual([
      [-pid, "SIGTERM"],
      [-pid, "SIGKILL"],
      [-pid, 0],
    ]);
  });

  it.each(["present", "EPERM", "EIO"])(
    "preserves final EPERM when the post-close group probe is %s",
    async (probe) => {
      const denied = fault("EPERM");
      const kill = model((value) => {
        if (value === "SIGKILL") throw denied;
        if (value === 0 && probe !== "present") throw fault(probe);
        return true;
      });
      await expect(stopScriptedChild(child, Promise.resolve(), 50)).rejects.toBe(denied);
      expect(kill.mock.calls).toEqual([
        [-pid, "SIGTERM"],
        [-pid, "SIGKILL"],
        [-pid, 0],
      ]);
    },
  );

  it("never reclassifies EPERM while the group closure is unresolved", async () => {
    const denied = fault("EPERM");
    const kill = model(() => {
      throw denied;
    });
    await expect(stopScriptedChild(child, new Promise<void>(() => {}), 50)).rejects.toBe(denied);
    expect(kill.mock.calls).toEqual([[-pid, "SIGTERM"]]);
  });

  it("keeps an escalation EPERM fatal before close even if a probe could report missing", async () => {
    vi.useFakeTimers();
    const denied = fault("EPERM");
    const kill = model((value) => {
      if (value === "SIGKILL") throw denied;
      if (value === 0) throw fault("ESRCH");
      return true;
    });
    const stopped = expect(stopScriptedChild(child, new Promise<void>(() => {}), 50)).rejects.toBe(
      denied,
    );
    await vi.advanceTimersByTimeAsync(50);
    await stopped;
    expect(kill.mock.calls).toEqual([
      [-pid, "SIGTERM"],
      [-pid, "SIGKILL"],
    ]);
  });

  it("preserves the grace and 3000ms post-KILL closure deadlines", async () => {
    vi.useFakeTimers();
    const kill = model(() => true);
    const stopped = expect(
      stopScriptedChild(child, new Promise<void>(() => {}), 50),
    ).rejects.toThrow("Test server did not close after SIGKILL");
    await vi.advanceTimersByTimeAsync(49);
    expect(kill.mock.calls).toEqual([[-pid, "SIGTERM"]]);
    await vi.advanceTimersByTimeAsync(1);
    expect(kill.mock.calls).toEqual([
      [-pid, "SIGTERM"],
      [-pid, "SIGKILL"],
    ]);
    await vi.advanceTimersByTimeAsync(2999);
    expect(kill).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    expect(kill).toHaveBeenCalledTimes(2); // No final signal without verified closure.
  });

  it("does not reclassify other errors on the final post-close signal", async () => {
    const denied = fault("EACCES");
    const kill = model((value) => {
      if (value === "SIGKILL") throw denied;
      return true;
    });
    await expect(stopScriptedChild(child, Promise.resolve(), 50)).rejects.toBe(denied);
    expect(kill.mock.calls).toEqual([
      [-pid, "SIGTERM"],
      [-pid, "SIGKILL"],
    ]);
  });

  it("still sends final KILL to the owned group after close without inherited pipes", async () => {
    const kill = model(() => true);
    await stopScriptedChild(child, Promise.resolve(), 50);
    expect(kill.mock.calls).toEqual([
      [-pid, "SIGTERM"],
      [-pid, "SIGKILL"],
    ]);
  });
});
