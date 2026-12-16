import type { ChildProcess } from "node:child_process";

/** Signal only the group created by this fixture; wait for process and pipe closure. */
export async function stopScriptedChild(
  child: ChildProcess,
  closed: Promise<void>,
  graceMs = 3000,
): Promise<void> {
  const signal = (value: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      if (process.platform === "win32") child.kill(value);
      else process.kill(-child.pid, value);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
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
    if (!(await wait(3000)))
      throw new Error("Test server did not close after SIGKILL");
  }
  // Also retire descendants which closed their inherited pipes before the leader.
  signal("SIGKILL");
}
