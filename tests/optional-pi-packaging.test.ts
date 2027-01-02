import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile, copyFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import { installationFiles } from '../server/harnesses/installations.js';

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

it('discovers a different package layout from data without loading a driver or searching the workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'harness-layout-'));
  roots.push(root);
  await mkdir(join(root, 'server/harnesses'), { recursive: true });
  await writeFile(join(root, 'package.json'), '{"type":"module"}');
  for (const file of ['server/harnesses/config.ts', 'server/harnesses/installations.ts']) {
    await copyFile(file, join(root, file));
  }
  for (const name of ['orchard', 'unlisted']) {
    const directory = join(root, 'harnesses', name);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'install.json'), '{"dependencies":["orchard-sdk"]}');
    await writeFile(join(directory, 'plugin.ts'), 'throw Error("Unexpected eager import");');
  }
  const index = join(root, 'harnesses/installed.json');
  const load = () => exec(process.execPath, ['--import', resolve('node_modules/tsx/dist/loader.mjs'),
    '--input-type=module', '-e', `
      import { installedHarnesses, harnessSpecifiers } from './server/harnesses/config.ts';
      console.log(JSON.stringify([harnessSpecifiers({}), [...installedHarnesses.keys()], installedHarnesses.get('orchard')?.dependencies]));
    `], { cwd: root });
  await writeFile(index, '["harnesses/orchard"]');
  expect(JSON.parse((await load()).stdout)).toEqual([['orchard'], ['orchard'], ['orchard-sdk']]);
  await writeFile(index, '["harnesses/orchard", "harnesses/orchard"]');
  await expect(load()).rejects.toThrow(/Duplicate installed harness/);
  await writeFile(index, '["../outside"]');
  await expect(load()).rejects.toThrow(/Invalid harness installation index/);
  await writeFile(index, '["harnesses/orchard"]');
  await writeFile(join(root, 'harnesses/orchard/install.json'), '{"instance":{"forwardEnv":[],"seedFiles":["../outside.json"]}}');
  await expect(load()).rejects.toThrow(/Invalid harness installation metadata/);
});

it.each(['["codex"]', '["/trusted/adapter.ts"]', '["pi"]', undefined])("CLI only runs Pi onboarding when Pi is selected: %s", async selection => {
  const root = await mkdtemp(join(tmpdir(), "pi-web-cli-"));
  roots.push(root);
  for (const file of ["bin/pi-web.js", "server/harnesses/config.ts", "server/harnesses/installations.ts", ...installationFiles, "server/bundled/pi/onboard.ts"]) {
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
