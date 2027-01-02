// Separate from the offline package smoke test: intentionally resolves a new
// production dependency tree, never a link to the checkout's node_modules.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const npm = process.env.npm_execpath;
assert.ok(npm, 'Run npm run test:harness-install after npm run build');
const dir = await mkdtemp(join(tmpdir(), 'pi-web-consumer-'));
try {
  const [pack] = JSON.parse(execFileSync(process.execPath, [npm, 'pack', '--json', '--pack-destination', dir], { encoding: 'utf8' }));
  await writeFile(join(dir, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  const nodeTypes = JSON.parse(await readFile(resolve('package.json'), 'utf8')).devDependencies['@types/node'];
  execFileSync(process.execPath, [npm, 'install', '--omit=dev', '--omit=optional', '--no-audit', '--no-fund', '--prefer-offline', join(dir, pack.filename), `@types/node@${nodeTypes}`], { cwd: dir, stdio: 'inherit' });
  const modules = join(dir, 'node_modules');
  assert.ok(!(await lstat(join(modules, '@ashwin-pc/pi-web'))).isSymbolicLink());
  const tree = execFileSync(process.execPath, [npm, 'ls', '--all', '--parseable'], { cwd: dir, encoding: 'utf8' });
  assert.match(tree, /@ashwin-pc[/\\]pi-web$/m);
  assert.doesNotMatch(tree, /@earendil-works[/\\]pi-/);
  await copyFile(join(import.meta.dirname, 'fixtures/external-harness.mjs'), join(dir, 'external-harness.mjs'));
  // Typecheck an independent indexed provider against the actual packed SDK.
  // Use the consumer's compiler/declarations, with no source aliases or Pi SDK.
  await copyFile(join(import.meta.dirname, 'fixtures/indexed-consumer.ts'), join(dir, 'indexed-consumer.ts'));
  execFileSync(process.execPath, [join(modules, 'typescript/bin/tsc'), '--noEmit', '--strict', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--types', 'node', 'indexed-consumer.ts'], { cwd: dir, stdio: 'inherit' });
  execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import plugin from './indexed-consumer.ts';
    let driver;
    const receipt = Symbol();
    import { readFileSync } from 'node:fs';
    const guidance = readFileSync('./node_modules/@ashwin-pc/pi-web/contexts/web-ui.md', 'utf8');
    assert.equal(plugin(Object.freeze({ guidance, sessions: value => { driver = value; return receipt; } })), receipt);
    assert.equal(driver.webIdentity, 'provider');
    assert.equal(await driver.locate('not-owned'), undefined);
    const { sessionId } = await driver.start();
    const before = await driver.state(sessionId);
    assert.deepEqual(await driver.locate(sessionId), { cwd: before.cwd });
    assert.deepEqual(await driver.messages(sessionId), []);
    assert.deepEqual(await driver.prompt(sessionId, { message: 'Synthetic typed consumer', mode: 'prompt', attachments: [] }), { sessionId, admission: 'confirmed' });
    assert.equal((await driver.open(sessionId)).stats.conversationMessages, 2);
    assert.equal((await driver.messages(sessionId))[1].role, 'assistant');
    assert.equal((await driver.list())[0].id, sessionId);
    await assert.rejects(driver.open('not-owned'), /Unknown synthetic indexed session/);
  `], { cwd: dir, stdio: 'inherit' });
  // Resolve public exports in Node from the consumer, outside Vitest aliases.
  execFileSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import * as sdk from '@ashwin-pc/pi-web/harnesses';
    assert.deepEqual(Object.keys(sdk).sort(), ['DEFAULT_APPROVAL_TIMEOUT_MS', 'NativePromptRejectedError', 'validQuestionResponse']);
    import { checkSessionAdapter } from '@ashwin-pc/pi-web/harnesses/testing';
    import plugin from './external-harness.mjs';
    await plugin({ sessions: async driver => {
      assert.ok(Object.isFrozen(driver), 'The external driver must support immutable registration');
      assert.ok(Object.isFrozen(driver.harness), 'The external descriptor must remain immutable');
      const cwd = process.cwd();
      await checkSessionAdapter(driver, { cwd });
      await checkSessionAdapter(driver, { cwd, firstTurn: { message: 'Synthetic installed SDK check' } });
      assert.deepEqual((await driver.list(cwd)).map(row => row.messageCount).sort(), [0, 2]);
    } });
  `], { cwd: dir, stdio: 'inherit' });
  execFileSync(process.execPath, [resolve('node_modules/vitest/vitest.mjs'), 'run', 'tests/native-harness/harness-host.test.ts'], {
    stdio: 'inherit', env: { ...process.env, PI_WEB_TEST_INSTALLED_CONSUMER: dir },
  });
} finally { await rm(dir, { recursive: true, force: true }); }
