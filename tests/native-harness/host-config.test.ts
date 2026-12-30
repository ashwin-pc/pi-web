import { expect, it } from 'vitest';
import { join, resolve } from 'node:path';
import { harnessSpecifiers } from '../../server/harnesses/config.js';
import { installedHarnesses } from '../../server/bundled/manifest.js';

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
    expect(entry.module).toBeInstanceOf(URL);
    expect(entry.module.href).toBe(new URL(`../../server/bundled/${name}/plugin.ts`, import.meta.url).href);
  }
  expect(installedHarnesses.get('pi')).toMatchObject({ mock: true, dependencies: ['@earendil-works/pi-coding-agent'] });
});

it.each(['', '[]', '{}', 'null', '"pi"', '[null]', '[1]', '["pi","pi"]', '["./repo.ts"]', '["https://invalid"]', '["pip"]'])('rejects invalid or ambiguous startup selection %s', PI_WEB_HARNESSES => {
  expect(() => harnessSpecifiers({ PI_WEB_HARNESSES })).toThrow(/PI_WEB_HARNESSES/);
});
