import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { createAntigravityAdapter } from '../../examples/pi-web-harnesses/antigravity/index.js';
import type { SessionHandle } from '../../server/session/native/adapter.js';
import { captureLaunch, type AntigravityOptions } from '../../examples/pi-web-harnesses/antigravity/launch.js';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { antigravityPeerPath, readAntigravityPeerJournal, waitAntigravityPeerReady } from './fixtures/antigravityPeerControl.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ag-existing-profile-')));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const profile = join(root, 'profile'), logs = join(root, 'external-logs'), cwd = join(root, 'workspace');
  const app = join(profile, 'native-app'), cli = join(app, 'native-cli');
  for (const directory of [profile, logs, cwd, app, cli]) await mkdir(directory, { mode: 0o700 });
  await chmod(app, 0o755); await chmod(cli, 0o755);
  await writeFile(join(cli, 'synthetic-profile.txt'), 'synthetic existing profile; not credentials', { mode: 0o600 });
  const options: AntigravityOptions = { command: process.execPath, profileMode: 'existing', geminiDir: profile, appDataDir: 'native-app', cliDirName: 'native-cli', logDir: logs };
  return { root, profile, logs, cwd, app, cli, options };
}
/** Reads ONLY this test's explicitly created synthetic profile. Never native data. */
async function snapshot(root: string) {
  const result: Array<{ name: string; mode: number; uid: number; content?: string; target?: string }> = [];
  const visit = async (path: string): Promise<void> => {
    const st = await lstat(path);
    const row = { name: relative(root, path), mode: st.mode & 0o777, uid: st.uid };
    if (st.isSymbolicLink()) result.push({ ...row, target: await readlink(path) });
    else if (st.isDirectory()) { result.push(row); for (const name of (await readdir(path)).sort()) await visit(join(path, name)); }
    else result.push({ ...row, content: (await readFile(path)).toString('base64') });
  };
  await visit(root); return result;
}
it('explicit existing mode reuses markerless native0755 descendants without source-profile writes or chmod', async () => {
  const f = await fixture(); const before = await snapshot(f.profile);
  expect((await lstat(f.profile)).uid).toBe(process.getuid?.()); expect((await lstat(f.profile)).mode & 0o777).toBe(0o700);
  for (const directory of [f.app, f.cli]) { const st = await lstat(directory); expect(st.uid).toBe(process.getuid?.()); expect(st.mode & 0o777).toBe(0o755); expect(st.mode & 0o022).toBe(0); }
  const launch = captureLaunch(f.options);
  const first = launch.prepare(f.cwd); const second = launch.prepare(f.cwd);
  expect(first.args).toEqual(expect.arrayContaining([`--gemini-dir=${f.profile}`, '--app-data-dir=native-app', '--cli_dir_name=native-cli', '--include-default-customizations=false', '--disable-telemetry=true']));
  expect(await snapshot(f.profile)).toEqual(before);
  expect((await readdir(f.profile)).sort()).toEqual(['native-app']);
  const logs = await readdir(f.logs); expect(logs).toHaveLength(2);
  for (const name of logs) { expect(name).toMatch(/^native-[a-f0-9-]+\.log$/); expect((await lstat(join(f.logs, name))).mode & 0o777).toBe(0o600); expect((await readFile(join(f.logs, name))).length).toBe(0); }
  expect(first.args.find(arg => arg.startsWith('--log-file='))).toMatch(`--log-file=${f.logs}/`);
  expect(second.args.find(arg => arg.startsWith('--log-file='))).not.toBe(first.args.find(arg => arg.startsWith('--log-file=')));
});
it('managed remains default and never falls back to existing-mode adoption', async () => {
  const f = await fixture(); const before = await snapshot(f.profile);
  for (const profileMode of [undefined, 'managed'] as const) {
    expect(() => captureLaunch({ ...f.options, profileMode }).prepare(f.cwd)).toThrow(/not claimed/);
  }
  expect(await snapshot(f.profile)).toEqual(before); expect(await readdir(f.logs)).toEqual([]);
});
it.each(['geminiDir', 'appDataDir', 'cliDirName', 'logDir'] as const)('existing mode requires explicit %s without a fallback', async field => {
  const f = await fixture(); const options = { ...f.options }; delete options[field];
  expect(() => captureLaunch(options)).toThrow(/requires explicit/);
  expect(await readdir(f.logs)).toEqual([]);
});
it.each(['profile', 'app', 'cli', 'logs'] as const)('existing mode does not create missing %s', async field => {
  const f = await fixture(); await rm(f[field], { recursive: true });
  const before = await readdir(f.root);
  expect(() => captureLaunch(f.options).prepare(f.cwd)).toThrow();
  expect(await readdir(f.root)).toEqual(before);
  if (field === 'logs') await expect(lstat(f.logs)).rejects.toMatchObject({ code: 'ENOENT' }); else expect(await readdir(f.logs)).toEqual([]);
});
it.each(['profile', 'app', 'cli', 'logs'] as const)('existing mode rejects unsafe %s permissions without repairing them', async field => {
  const f = await fixture(); await chmod(f[field], field === 'profile' || field === 'logs' ? 0o755 : 0o775);
  const before = await snapshot(f.profile); const logMode = (await lstat(f.logs)).mode & 0o777;
  expect(() => captureLaunch(f.options).prepare(f.cwd)).toThrow();
  expect(await snapshot(f.profile)).toEqual(before); expect((await lstat(f.logs)).mode & 0o777).toBe(logMode); expect(await readdir(f.logs)).toEqual([]);
});
it.each(['profile', 'app', 'cli', 'logs'] as const)('existing mode rejects %s symlink aliases without following profile contents', async field => {
  const f = await fixture(); const path = f[field]; const target = join(f.root, `saved-${field}`);
  // Move no native data: rebuild this test's synthetic alias target explicitly.
  if (field === 'app' || field === 'cli') { await rm(path, { recursive: true }); await mkdir(target, { mode: 0o700 }); await symlink(target, path); }
  else { await mkdir(target, { mode: 0o700 }); await rm(path, { recursive: true }); await symlink(target, path); }
  const before = await snapshot(f.profile);
  expect(() => captureLaunch(f.options).prepare(f.cwd)).toThrow(/symlink|private/);
  expect(await snapshot(f.profile)).toEqual(before); expect(await readdir(target)).toEqual([]);
});
it.each(['profile', 'app', 'cli', 'logs'] as const)('existing mode rejects regular-file %s without changing it', async field => {
  const f = await fixture(); await rm(f[field], { recursive: true }); await writeFile(f[field], 'synthetic file, not a directory', { mode: 0o600 });
  const before = await snapshot(f.profile); const contents = await readFile(f[field], 'utf8');
  expect(() => captureLaunch(f.options).prepare(f.cwd)).toThrow();
  expect(await snapshot(f.profile)).toEqual(before); expect(await readFile(f[field], 'utf8')).toBe(contents);
});
it('existing mode refuses an external-looking log symlink back into the profile', async () => {
  const f = await fixture(); await rm(f.logs, { recursive: true }); await symlink(f.cli, f.logs); const before = await snapshot(f.profile);
  expect(() => captureLaunch(f.options).prepare(f.cwd)).toThrow(/symlink/); expect(await snapshot(f.profile)).toEqual(before);
});
it('existing profile uses unchanged per-factory duplicate admission, concurrent sessions and confirmed retirement', async () => {
  const f = await fixture(); const before = await snapshot(f.profile); const handles: SessionHandle[] = [];
  const args = [antigravityPeerPath, `--control-dir=${f.root}`, '--mode=controlHold'];
  const concurrent = createAntigravityAdapter({ ...f.options, args });
  try {
    handles.push(await concurrent.create({ cwd: f.cwd })); handles.push(await concurrent.create({ cwd: f.cwd }));
    expect(handles[0]!.state().nativeSession.sessionId).not.toBe(handles[1]!.state().nativeSession.sessionId);
    const claimed = createAntigravityAdapter({ ...f.options, args: [...args, '--duplicate-session-id=synthetic-existing-claim'] });
    const first = await claimed.create({ cwd: f.cwd }); handles.push(first);
    await expect(claimed.create({ cwd: f.cwd })).rejects.toThrow(/Duplicate live/);
    await first.dispose(); expect(first.retirementConfirmed?.()).toBe(true);
    handles.push(await claimed.create({ cwd: f.cwd }));
    expect(await snapshot(f.profile)).toEqual(before);
  } finally { await Promise.all(handles.map(handle => handle.dispose())); }
}, 15000);
it('existing mode rejects inside-profile logs, normalized aliases, invalid mode and synthetic home root', async () => {
  const f = await fixture(); const before = await snapshot(f.profile);
  expect(() => captureLaunch({ ...f.options, logDir: f.cli })).toThrow(/outside/);
  const rootNames = await readdir(f.root);
  expect(() => captureLaunch({ ...f.options, logDir: f.root }).prepare(f.cwd)).toThrow(/ancestor|outside/);
  expect(await readdir(f.root)).toEqual(rootNames);
  expect(() => captureLaunch({ ...f.options, logDir: `${f.logs}/../external-logs` })).toThrow(/canonical/);
  expect(() => Reflect.apply(captureLaunch, undefined, [{ ...f.options, profileMode: 'automatic' }])).toThrow(/managed or existing/);
  vi.stubEnv('HOME', f.profile);
  try { expect(() => captureLaunch(f.options)).toThrow(/home/); } finally { vi.unstubAllEnvs(); }
  expect(await snapshot(f.profile)).toEqual(before); expect(await readdir(f.logs)).toEqual([]);
});
it('existing catalog is lazy and normal default composition propagates explicit profile/log flags to the real Node peer', async () => {
  const f = await fixture(); const before = await snapshot(f.profile);
  const app = await startAntigravityHostApp({ PI_WEB_ANTIGRAVITY_PROFILE_MODE: 'existing', PI_WEB_ANTIGRAVITY_GEMINI_DIR: f.profile, PI_WEB_ANTIGRAVITY_APP_DATA_DIR: 'native-app', PI_WEB_ANTIGRAVITY_CLI_DIR_NAME: 'native-cli', PI_WEB_ANTIGRAVITY_LOG_DIR: f.logs });
  try {
    for (let i = 0; i < 2; i++) {
      const catalog = await app.request('/api/harnesses');
      expect(catalog.status).toBe(200); expect(catalog.body.harnesses).toContainEqual(expect.objectContaining({ id: 'antigravity', available: true }));
    }
    expect(await readdir(app.peers)).toEqual([]); expect(await readdir(f.logs)).toEqual([]); expect(await snapshot(f.profile)).toEqual(before);
    const created = await app.request('/api/sessions/new', { cwd: app.cwd, harnessId: 'antigravity' });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const peer = await waitAntigravityPeerReady(app.peers);
    const journal = await readAntigravityPeerJournal(peer.directory);
    expect(journal.find(row => row.event === 'started')).toMatchObject({ launchFlags: { geminiDir: f.profile, appDataDir: 'native-app', cliDirName: 'native-cli', includeDefaultCustomizations: false, disableTelemetry: true } });
    const logs = await readdir(f.logs); expect(logs).toHaveLength(1);
    expect(journal.find(row => row.event === 'started')).toMatchObject({ launchFlags: { logFile: join(f.logs, logs[0]!) } });
    expect(journal.filter(row => row.event === 'prompt_received')).toHaveLength(0);
    expect(await snapshot(f.profile)).toEqual(before);
  } finally { await app.stop(); }
  expect(await snapshot(f.profile)).toEqual(before);
}, 40000);
it('normal trusted configuration rejects unknown profile mode before any AG process', async () => {
  await expect(startAntigravityHostApp({ PI_WEB_ANTIGRAVITY_PROFILE_MODE: 'automatic' })).rejects.toThrow('PI_WEB_ANTIGRAVITY_PROFILE_MODE must be managed or existing');
}, 40000);
