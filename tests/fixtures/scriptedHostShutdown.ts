import type { ChildProcess } from "node:child_process";

/** Signal only the group created by this fixture; wait for process and pipe closure. */
export async function stopScriptedChild(
  child: ChildProcess,
  closed: Promise<void>,
  graceMs = 3000,
): Promise<void> {
  const signal = (value: NodeJS.Signals, afterClose = false) => {
    if (!child.pid) return;
    try {
      if (process.platform === "win32") child.kill(value);
      else process.kill(-child.pid, value);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ESRCH") return;
      if (afterClose && process.platform !== "win32" && code === "EPERM") {
        // Close alone does not prove descendants are gone. A fresh signal-0
        // ESRCH verifies disappearance after a teardown-racing final EPERM.
        try {
          process.kill(-child.pid, 0);
        } catch (probe) {
          if ((probe as NodeJS.ErrnoException).code === "ESRCH") return;
        }
      }
      throw error;
    }
  };
  const wait = (milliseconds: number): Promise<boolean> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), milliseconds);
      void closed.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  signal("SIGTERM");
  if (!(await wait(graceMs))) {
    signal("SIGKILL");
    if (!(await wait(3000))) throw new Error("Test server did not close after SIGKILL");
  }
  // Also retire descendants which closed their inherited pipes before the leader.
  // Both wait paths above have verified close before this final cleanup signal.
  signal("SIGKILL", true);
}
