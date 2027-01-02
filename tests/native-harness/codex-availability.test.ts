import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { cliVersionProblem, probeCodexCli } from '../../harnesses/codex/availability.js';

it('accepts only recognized CLI banners and known releases, not arbitrary build strings or diagnostics', () => {
  for (const value of [
    'codex-cli 0.155.0-alpha.16',
    'codex-cli 0.166.0\n',
    '0.180.0.1123',
    'codex 0.180.0',
    '0.180.0.1123 (stable)',
    'codex-cli 0.180.0\t(stable)\r\n',
  ])
    expect(cliVersionProblem(value), value).toBeUndefined();
  expect(cliVersionProblem('0.181.0 (stable)')).toMatch(/^Unsupported Codex CLI/);
  for (const value of [
    '',
    'codex-cli 0.180.1',
    'codex-cli 0.180.0-dev',
    'codex-cli 0.180.0.1.2',
    '0.180.0 (stable) extra',
    '0.180.0.1123 (stable) (other)',
    '0.180.0.1123 (two words)',
    '0.180.0.1123\n(stable)',
    '0.180.0.1123 ()',
    '0.180.0.1123 (0.181.0)',
    'noise\ncodex-cli 0.166.0',
    'codex-cli\n0.180.0',
    'some-wrapper 0.166.0',
    'codex-cli 0.166.0\nprivate',
  ])
    expect(cliVersionProblem(value)).toMatch(/Validated Codex/);
});

it.skipIf(process.platform === 'win32').each([
  ['nonzero exit', 'exit 7'],
  ['oversized stdout', "printf '%300s' ' '"],
  ['blocked wrapper', 'exec /bin/sleep 60'],
  ['inherited stdout after wrapper exit', '/bin/sleep 60 & exit 0'],
])('fails closed on %s even after a valid banner', async (_, tail) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-probe-'));
  try {
    const cli = join(root, 'cli');
    await writeFile(cli, `#!/bin/sh\necho 'codex-cli 0.180.0'\n${tail}\n`, { mode: 0o700 });
    const problem = await probeCodexCli(cli, { HOME: root, TMPDIR: root });
    expect(problem).toMatch(/^Cannot verify the Codex CLI version/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// This is a CLI entrypoint, not an app-server peer. Every invocation is recorded,
// including an accidental native launch when reading the catalog or selecting New.
it.skipIf(process.platform === 'win32').each([
  ['codex-cli 0.180.0.1123', true],
  ['0.180.0.1123 (stable)', true],
  ['0.181.0 (stable)', false],
  ['codex-cli 0.180.1', false],
  ['codex-cli 0.180.0-alpha.1', false],
  ['unrecognized private text', false],
] as const)(
  'checks the configured CLI once before publishing availability: %s',
  async (banner, available) => {
    const dir = await mkdtemp(join(tmpdir(), 'codex version-'));
    const cli = join(dir, 'codex');
    const calls = `${cli}.calls`;
    await writeFile(
      cli,
      `#!/bin/sh
printf '%s\\n' "$*" >> "$0.calls"
[ "$#" = 1 ] && [ "$1" = --version ] || exit 17
printf '%s\\n' 'private diagnostic' >&2
printf '%s\\n' '${banner}'
`,
      { mode: 0o700 },
    );
    let app;
    try {
      app = await startAntigravityHostApp({
        PI_WEB_HARNESSES: '["pi","codex"]',
        PI_WEB_CODEX_COMMAND: cli,
        PI_WEB_CODEX_ARGS: undefined,
      });
      for (let i = 0; i < 2; i++) {
        const catalog = await app.request('/api/harnesses');
        expect(catalog.status).toBe(200);
        const [pi, codex] = catalog.body.harnesses;
        expect(pi).toMatchObject({ id: 'pi', available: true });
        expect(codex).toMatchObject({ id: 'codex', enabled: true, available });
        if (!available) expect(codex.unavailableReason).toContain('0.180.0');
        expect(JSON.stringify(catalog.body)).not.toMatch(/private|codex version-/);
      }
      const id = (await app.request('/api/state')).body.sessionId;
      const created = await app.request('/api/sessions/new', {
        sessionId: id,
        cwd: app.cwd,
        harnessId: 'codex',
        deferred: true,
      });
      expect(created.status).toBe(available ? 200 : 409);
      expect(await readFile(calls, 'utf8')).toBe('--version\n');
    } finally {
      await app?.stop();
      await rm(dir, { recursive: true, force: true });
    }
  },
  30_000,
);
