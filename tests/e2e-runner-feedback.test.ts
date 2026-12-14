import { execFile, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);
const runner = fileURLToPath(new URL("../scripts/run-all-tests.mjs", import.meta.url));
const aggregate = fileURLToPath(new URL("../scripts/check-ci-results.mjs", import.meta.url));
const root = fileURLToPath(new URL("../", import.meta.url));

async function fixture() {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-feedback-"));
  const bin = join(cwd, "node_modules", ".bin");
  await mkdir(bin, { recursive: true });
  const source = `const fs = require("node:fs");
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
    for (const args of [["--unknown"], ["--e2e-group=auth"], ["--e2e-group=mobile", "--e2e-group=tablet"]]) {
      await expect(f.invoke(args)).rejects.toMatchObject({ code: 1 });
    }
    await expect(run(process.execPath, [runner, "--e2e-group=mobile"], { cwd: f.cwd })).rejects.toMatchObject({ code: 1 });
    await expect(f.records()).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await rm(f.cwd, { recursive: true, force: true }); }
});

it("keeps the required aggregate fail-closed for every missing, failed or cancelled group", async () => {
  const names = ["checks", "e2e-mobile", "e2e-tablet", "e2e-desktop"];
  const good = names.map(name => `${name}=success`);
  await run(process.execPath, [aggregate, ...good]);
  for (let index = 0; index < names.length; index++) {
    for (const result of ["failure", "cancelled", "skipped", "", "unexpected"]) {
      const args = [...good]; args[index] = `${names[index]}=${result}`;
      await expect(run(process.execPath, [aggregate, ...args])).rejects.toMatchObject({ code: 1 });
    }
    await expect(run(process.execPath, [aggregate, ...good.filter((_, i) => i !== index)])).rejects.toMatchObject({ code: 1 });
  }
  await expect(run(process.execPath, [aggregate, ...good, good[0]])).rejects.toMatchObject({ code: 1 });
});

it("wires every device and fast gate to the stable test check without changing other gates", async () => {
  const workflow = await readFile(join(root, ".github/workflows/pr.yml"), "utf8");
  expect(workflow).toContain("needs: [checks, e2e-mobile, e2e-tablet, e2e-desktop]");
  expect(workflow).toContain("  test:\n    if: always()");
  for (const group of ["mobile", "tablet", "desktop"]) {
    expect(workflow).toContain(`  e2e-${group}:\n    uses: ./.github/workflows/e2e.yml\n    with:\n      group: ${group}`);
    expect(workflow).toContain(`needs.e2e-${group}.result`);
  }
  for (const gate of ["website:", "dictation-portability:", "npm run typecheck", "npm run test:unit", "npm run test:package"]) expect(workflow).toContain(gate);
  const e2e = await readFile(join(root, ".github/workflows/e2e.yml"), "utf8");
  expect(e2e).toContain("PI_WEB_E2E_SHARDS: 2");
  expect(e2e).toContain("PI_WEB_E2E_CONCURRENCY: 2");
  expect(e2e).toContain("PLAYWRIGHT_FORCE_TTY: \"0\"");
  expect(e2e).toContain("--e2e-group=$E2E_GROUP");
  expect(e2e).toContain("name: playwright-report-${{ inputs.group }}");
});
