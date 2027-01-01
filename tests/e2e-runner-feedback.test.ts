import { execFile, spawn } from "node:child_process";
import { watch } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);
const runner = fileURLToPath(new URL("../scripts/run-all-tests.mjs", import.meta.url));
async function fixture(sourceOverride?: string) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-feedback-"));
  const bin = join(cwd, "node_modules", ".bin");
  await mkdir(bin, { recursive: true });
  const source = sourceOverride ?? `const fs = require("node:fs");
const args = process.argv.slice(2);
const record = event => fs.appendFileSync("tasks.jsonl", JSON.stringify({event, args, report: process.env.PLAYWRIGHT_HTML_OUTPUT_DIR}) + "\\n");
record("start");
if (process.env.TEST_FAIL && args.includes("--project=mobile")) {
  console.log("  x 1 [mobile] immediate failed attempt");
}
setTimeout(() => {
  record("finish");
  if (process.env.TEST_FAIL && args.includes("--project=mobile")) process.exitCode = 1;
}, process.env.TEST_DELAY ? 1000 : 20);
`;
  if (process.platform === "win32") {
    await writeFile(join(bin, "playwright.cjs"), source);
    await writeFile(join(bin, "playwright.cmd"), `@"${process.execPath}" "%~dp0playwright.cjs" %*\r\n`);
  } else {
    await writeFile(join(bin, "playwright"), `#!/usr/bin/env node\n${source}`);
    await chmod(join(bin, "playwright"), 0o755);
  }
  const env = { ...process.env, PI_WEB_E2E_SHARDS: "2", PI_WEB_E2E_CONCURRENCY: "2", PI_WEB_E2E_PORT_OFFSET: "0" };
  const invoke = (args: string[] = [], extra: Record<string, string> = {}) => run(process.execPath, [runner, "--e2e-only", "--skip-build", ...args], { cwd, env: { ...env, ...extra }, timeout: 15_000 });
  const records = async () => (await readFile(join(cwd, "tasks.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  return { cwd, env, invoke, records };
}

it("partitions the exact canonical invocation multiset into three independent CI groups", async () => {
  const f = await fixture();
  try {
    await f.invoke();
    const baseline = await f.records();
    expect(baseline.filter(r => r.event === "start")).toHaveLength(8);
    await writeFile(join(f.cwd, "tasks.jsonl"), "");
    for (const group of ["mobile", "tablet", "desktop"]) await f.invoke([`--e2e-group=${group}`]);
    const grouped = await f.records();
    const invocations = (records: typeof grouped) => records.filter(r => r.event === "start").map(r => JSON.stringify(r.args)).sort();
    expect(invocations(grouped)).toEqual(invocations(baseline));
    const started = grouped.filter(r => r.event === "start");
    expect(new Set(started.map(r => r.report)).size).toBe(8);
    expect(started.every(r => r.args.includes("--reporter=list,html"))).toBe(true);
    const isolatedIndex = grouped.findIndex(r => r.event === "start" && r.args.includes("--project=isolated"));
    expect(grouped.slice(0, isolatedIndex).filter(r => r.event === "finish")).toHaveLength(7);
    expect(grouped.filter(r => r.event === "finish")).toHaveLength(8);
  } finally { await rm(f.cwd, { recursive: true, force: true }); }
});

it.each([["mobile", 2], ["desktop", 3]] as const)("splits the %s group across %i machines without losing or repeating work", async (group, parts) => {
  const f = await fixture();
  try {
    const starts = async () => (await f.records()).filter(r => r.event === "start").map(r => JSON.stringify(r.args)).sort();
    await f.invoke([`--e2e-group=${group}`], { PI_WEB_E2E_SHARDS: String(parts * 2) });
    const whole = await starts();
    await writeFile(join(f.cwd, "tasks.jsonl"), "");
    for (let part = 1; part <= parts; part += 1) await f.invoke([`--e2e-group=${group}`, `--e2e-part=${part}/${parts}`]);
    expect(await starts()).toEqual(whole);
    expect(whole).toHaveLength(parts * 2 + (group === "desktop" ? 2 : 0));
    const records = await f.records();
    expect(new Set(records.map(r => r.report)).size).toBe(whole.length);
    // Desktop's auth and isolated fixtures run once, on the last machine.
    if (group === "desktop") expect(records.slice(-2).every(r => r.args.includes("--project=isolated"))).toBe(true);
  } finally { await rm(f.cwd, { recursive: true, force: true }); }
}, 15_000);

it("reports newline failures before child exit, drains output, and finishes in-flight peers without launching conditional work", async () => {
  const f = await fixture();
  let child: ReturnType<typeof spawn> | undefined;
  try {
    child = spawn(process.execPath, [runner, "--e2e-only", "--skip-build"], {
      cwd: f.cwd, env: { ...f.env, TEST_FAIL: "1", TEST_DELAY: "1" }, stdio: ["ignore", "pipe", "pipe"],
    });
    const closed = new Promise<number | null>((resolve, reject) => { child!.on("error", reject); child!.on("close", resolve); });
    const firstFailure = new Promise<void>((resolve, reject) => {
      let output = "";
      child!.stdout!.on("data", chunk => {
        output += chunk.toString();
        if (output.includes("[e2e:mobile:1/2]" ) && output.includes("immediate failed attempt\n")) resolve();
      });
      child!.on("error", reject);
      child!.on("close", () => reject(new Error("No live failure before exit")));
    });
    await firstFailure;
    expect(child.exitCode).toBeNull();
    expect((await f.records()).filter(r => r.event === "finish")).toHaveLength(0);
    expect(await closed).toBe(1);
    const records = await f.records();
    expect(records.filter(r => r.event === "start")).toHaveLength(2);
    expect(records.filter(r => r.event === "finish")).toHaveLength(2);
    expect(records.every(r => r.args.includes("--project=mobile"))).toBe(true);
  } finally {
    if (child && child.exitCode === null) child.kill();
    await rm(f.cwd, { recursive: true, force: true });
  }
}, 15_000);

it("rejects unknown, ambiguous or unsafe selectors before spawning work", async () => {
  const f = await fixture();
  try {
    for (const args of [["--unknown"], ["--e2e-group=auth"], ["--e2e-group=mobile", "--e2e-group=tablet"],
      ["--e2e-part=1/2"], ["--e2e-group=mobile", "--e2e-part=3/2"], ["--e2e-group=mobile", "--e2e-part=0/2"], ["--e2e-group=mobile", "--e2e-part=1/2", "--e2e-part=2/2"]]) {
      await expect(f.invoke(args)).rejects.toMatchObject({ code: 1 });
    }
    await expect(run(process.execPath, [runner, "--e2e-group=mobile"], { cwd: f.cwd })).rejects.toMatchObject({ code: 1 });
    await expect(f.records()).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await rm(f.cwd, { recursive: true, force: true }); }
});

// Filesystem events provide an explicit release/exit handshake for the owned
// fixture descendant; no guessed PIDs, sleeps, or production test hooks.
function waitForFile(path: string) {
  return new Promise<void>((resolve, reject) => {
    const watcher = watch(dirname(path), () => { void check(); });
    const deadline = setTimeout(() => finish(new Error(`Fixture did not write ${path}`)), 5_000);
    function finish(error?: unknown) {
      clearTimeout(deadline);
      watcher.close();
      if (error) reject(error); else resolve();
    }
    async function check() {
      try { await readFile(path); finish(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") finish(error); }
    }
    watcher.on("error", finish);
    void check();
  });
}

it.each([0, 7])("bounds inherited-open pipes and preserves primary exit %i without false success", async (exitCode) => {
  const descendant = `const fs = require("node:fs");
const watcher = fs.watch(".", () => {
  if (fs.existsSync("release")) { watcher.close(); process.exit(0); }
});
process.on("exit", () => fs.writeFileSync("descendant-exited", "yes"));
process.send("ready");`;
  const f = await fixture(`const { spawn } = require("node:child_process");
const child = spawn(process.execPath, ["-e", ${JSON.stringify(descendant)}], { stdio: ["ignore", 1, 2, "ipc"] });
child.once("message", () => {
  process.stdout.write("last diagnostic without newline", () => process.exit(${exitCode}));
});`);
  try {
    const result = await f.invoke(["--e2e-group=mobile"], { PI_WEB_E2E_SHARDS: "1" }).catch(error => error);
    expect(result).toMatchObject({
      code: 1,
      stderr: expect.stringContaining("Child output did not close within 3000ms after exit"),
      stdout: expect.stringContaining(`failed (exit ${exitCode || 1})`),
    });
    expect(result.stdout).toContain("last diagnostic without newline\n");
  } finally {
    const exited = waitForFile(join(f.cwd, "descendant-exited"));
    await writeFile(join(f.cwd, "release"), "release owned fixture");
    try { await exited; } finally { await rm(f.cwd, { recursive: true, force: true }); }
  }
}, 15_000);

it("drains normal trailing diagnostics without waiting for the grace timeout", async () => {
  const f = await fixture(`process.stdout.write("trailing failure diagnostic", () => process.exit(7));`);
  try {
    await expect(f.invoke(["--e2e-group=mobile"], { PI_WEB_E2E_SHARDS: "1" })).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining("trailing failure diagnostic\n"),
      stderr: "",
    });
  } finally { await rm(f.cwd, { recursive: true, force: true }); }
});
