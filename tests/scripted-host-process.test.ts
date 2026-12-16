import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { describe, expect, it } from "vitest";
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
