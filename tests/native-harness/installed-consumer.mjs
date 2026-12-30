// Separate from the offline package smoke test: intentionally resolves a new
// production dependency tree, never a link to the checkout's node_modules.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, lstat, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const npm = process.env.npm_execpath;
assert.ok(npm, 'Run npm run test:harness-install after npm run build');
const dir = await mkdtemp(join(tmpdir(), 'pi-web-consumer-'));
try {
  const [pack] = JSON.parse(execFileSync(process.execPath, [npm, 'pack', '--json', '--pack-destination', dir], { encoding: 'utf8' }));
  await writeFile(join(dir, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  execFileSync(process.execPath, [npm, 'install', '--omit=dev', '--omit=optional', '--no-audit', '--no-fund', '--prefer-offline', join(dir, pack.filename)], { cwd: dir, stdio: 'inherit' });
  const modules = join(dir, 'node_modules');
  assert.ok(!(await lstat(join(modules, '@ashwin-pc/pi-web'))).isSymbolicLink());
  const tree = execFileSync(process.execPath, [npm, 'ls', '--all', '--parseable'], { cwd: dir, encoding: 'utf8' });
  assert.match(tree, /@ashwin-pc[/\\]pi-web$/m);
  assert.doesNotMatch(tree, /@earendil-works[/\\]pi-/);
  await copyFile(join(import.meta.dirname, 'fixtures/external-harness.mjs'), join(dir, 'external-harness.mjs'));
  // Resolve public exports in Node from the consumer, outside Vitest aliases.
  execFileSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import * as sdk from '@ashwin-pc/pi-web/harnesses';
    assert.deepEqual(Object.keys(sdk).sort(), ['DEFAULT_APPROVAL_TIMEOUT_MS', 'NativePromptRejectedError', 'validQuestionResponse']);
    import { checkSessionAdapter } from '@ashwin-pc/pi-web/harnesses/testing';
    import plugin from './external-harness.mjs';
    await plugin({ sessions: driver => {
      assert.ok(Object.isFrozen(driver), 'The external driver must support immutable registration');
      assert.ok(Object.isFrozen(driver.harness), 'The external descriptor must remain immutable');
      return checkSessionAdapter(driver, { cwd: process.cwd() });
    } });
  `], { cwd: dir, stdio: 'inherit' });
  execFileSync(process.execPath, [resolve('node_modules/vitest/vitest.mjs'), 'run', 'tests/native-harness/harness-host.test.ts'], {
    stdio: 'inherit', env: { ...process.env, PI_WEB_TEST_INSTALLED_CONSUMER: dir },
  });
} finally { await rm(dir, { recursive: true, force: true }); }
