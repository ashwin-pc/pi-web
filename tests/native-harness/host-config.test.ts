import { expect, it } from 'vitest';
import { join, resolve } from 'node:path';
import { harnessSpecifiers } from '../../server/harnesses/config.js';

it('defaults to Pi and can select just one arbitrary trusted module without a feature flag', () => {
  expect(harnessSpecifiers({})).toEqual(['pi']);
  expect(harnessSpecifiers({ PI_WEB_MULTI_HARNESS: '1' })).toEqual(['pi', 'codex', 'antigravity']);
  const path = join(resolve('.'), 'example with spaces.mjs');
  for (const entries of [['codex'], [path], ['antigravity', 'pi'], [path, 'codex']]) {
    expect(harnessSpecifiers({ PI_WEB_HARNESSES: JSON.stringify(entries) })).toEqual(entries);
  }
});

it.each(['', '[]', '{}', 'null', '"pi"', '[null]', '[1]', '["pi","pi"]', '["./repo.ts"]', '["https://invalid"]', '["pip"]'])('rejects invalid or ambiguous startup selection %s', PI_WEB_HARNESSES => {
  expect(() => harnessSpecifiers({ PI_WEB_HARNESSES })).toThrow(/PI_WEB_HARNESSES/);
});
