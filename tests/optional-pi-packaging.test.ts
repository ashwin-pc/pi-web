import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile, copyFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";

const exec = promisify(execFile);
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

it.each(['pi-coding-agent', 'pi-ai'])('keeps the Pi package %s optional in both manifests', async name => {
  const key = `@earendil-works/${name}`;
  const pkg = JSON.parse(await readFile("package.json", "utf8"));
  const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
  expect(pkg.dependencies[key]).toBeUndefined();
  expect(pkg.optionalDependencies[key]).toBe('1.10.0');
  expect(lock.packages[""].optionalDependencies).toEqual(pkg.optionalDependencies);
  expect(lock.packages[`node_modules/${key}`].optional).toBe(true);
});

it.each(['["codex"]', '["/trusted/adapter.ts"]', '["pi"]', undefined])("CLI only runs Pi onboarding when Pi is selected: %s", async selection => {
  const root = await mkdtemp(join(tmpdir(), "pi-web-cli-"));
  roots.push(root);
  for (const file of ["bin/pi-web.js", "server/harnesses/config.ts", "server/bundled/manifest.ts"]) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await copyFile(file, join(root, file));
  }
  await writeFile(join(root, "package.json"), '{"type":"module"}');
  await writeFile(join(root, "supervisor.ts"), 'console.log("supervisor started");');
  await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: root, PI_CODING_AGENT_DIR: join(root, "agent"), PI_WEB_HARNESSES: selection };
  const result = await exec(process.execPath, [join(root, "bin/pi-web.js")], { env, timeout: 15_000 });
  expect(result.stdout).toContain("supervisor started");
  expect(result.stderr.includes("no Pi provider credentials found")).toBe(selection === undefined || selection === '["pi"]');
});
