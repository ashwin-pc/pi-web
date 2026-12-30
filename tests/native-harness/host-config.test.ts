import { expect, it } from 'vitest';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { harnessSpecifiers, installedHarnesses } from '../../server/harnesses/config.js';

it('defaults to Pi and can select just one arbitrary trusted module without a feature flag', () => {
  expect(harnessSpecifiers({})).toEqual(['pi']);
  expect(harnessSpecifiers({ PI_WEB_HARNESSES: '["pi","codex","antigravity"]' })).toEqual(['pi', 'codex', 'antigravity']);
  const path = join(resolve('.'), 'example with spaces.mjs');
  for (const entries of [['codex'], [path], ['antigravity', 'pi'], [path, 'codex']]) {
    expect(harnessSpecifiers({ PI_WEB_HARNESSES: JSON.stringify(entries) })).toEqual(entries);
  }
});

it('declares trusted installation paths independently of the enabled selection', () => {
  expect(harnessSpecifiers({ PI_WEB_HARNESSES: '["/trusted/custom.ts"]' })).toEqual(['/trusted/custom.ts']);
  expect([...installedHarnesses.keys()]).toEqual(['pi', 'codex', 'antigravity']);
  for (const [name, entry] of installedHarnesses) {
    const parent = name === 'pi' ? 'server/bundled' : 'harnesses';
    expect(entry.module).toBeInstanceOf(URL);
    expect(entry.module.href).toBe(new URL(`../../${parent}/${name}/plugin.ts`, import.meta.url).href);
  }
  expect(installedHarnesses.get('pi')).toMatchObject({ mock: true, dependencies: ['@earendil-works/pi-coding-agent'] });
});

it('packages the installation index and leaves vendor configuration with each driver', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  expect(pkg.files).toContain('harnesses/');
  for (const [name, entry] of installedHarnesses) {
    const metadata = JSON.parse(readFileSync(new URL('./install.json', entry.module), 'utf8'));
    expect(entry.instance).toEqual(metadata.instance);
    if (name !== 'pi') expect(entry.instance?.forwardEnv).toContain(`PI_WEB_${name.toUpperCase()}_COMMAND`);
  }
});

it.each(['', '[]', '{}', 'null', '"pi"', '[null]', '[1]', '["pi","pi"]', '["./repo.ts"]', '["https://invalid"]', '["pip"]'])('rejects invalid or ambiguous startup selection %s', PI_WEB_HARNESSES => {
  expect(() => harnessSpecifiers({ PI_WEB_HARNESSES })).toThrow(/PI_WEB_HARNESSES/);
});
