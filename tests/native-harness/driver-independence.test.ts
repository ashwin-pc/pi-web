import { isBuiltin } from 'node:module';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { build } from 'esbuild';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { jsonRoundTrip } from '../../harnesses/_shared/jsonRoundTrip.js';

const root = resolve(import.meta.dirname, '../../harnesses');
const publicSdk = '@ashwin-pc/pi-web/harnesses';
const packageJson = JSON.parse(await readFile(join(root, '../package.json'), 'utf8'));
const packages = new Set(Object.keys(packageJson.dependencies ?? {}));
const inside = (base: string, file: string) => {
  const path = relative(base, file);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
};

/** Inspect declarations, re-exports, type queries, dynamic import and CommonJS.
 * Reject computed specifiers rather than silently missing their dependencies. */
function specifiers(source: string): string[] {
  const result: string[] = [];
  const literal = (value: ts.Node | undefined) => {
    if (!value || !ts.isStringLiteralLike(value)) throw new Error('Computed module dependency');
    result.push(value.text);
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) literal(node.moduleSpecifier);
    } else if (ts.isImportTypeNode(node)) {
      if (!ts.isLiteralTypeNode(node.argument)) throw new Error('Computed import type');
      literal(node.argument.literal);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      literal(node.moduleReference.expression);
    } else if (ts.isCallExpression(node)) {
      const target = node.expression;
      if (
        target.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(target) && target.text === 'require') ||
        (ts.isPropertyAccessExpression(target) &&
          ts.isIdentifier(target.expression) &&
          target.expression.text === 'require' &&
          target.name.text === 'resolve')
      ) {
        literal(node.arguments[0]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('driver.ts', source, ts.ScriptTarget.Latest, true));
  return result;
}

function dependency(importer: string, specifier: string): string | undefined {
  if (specifier === publicSdk || isBuiltin(specifier)) return;
  if (specifier.startsWith('.')) {
    const file = resolve(dirname(importer), specifier).replace(/\.js$/, '.ts');
    const owner = relative(root, importer).split(sep)[0];
    if (!inside(join(root, owner), file) && !inside(join(root, '_shared'), file)) {
      throw new Error(`Private or cross-driver dependency: ${specifier}`);
    }
    if (!existsSync(file)) throw new Error(`Missing local dependency: ${specifier}`);
    return file;
  }
  if (specifier.startsWith('@ashwin-pc/pi-web') || specifier.startsWith('@earendil-works/pi-coding-agent')) {
    throw new Error(`Private SDK dependency: ${specifier}`);
  }
  const packageName = specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0];
  if (isAbsolute(specifier) || !packages.has(packageName))
    throw new Error(`Undeclared dependency: ${specifier}`);
}

async function sources(directory: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error(`Driver source symlink: ${entry.name}`);
    const path = join(directory, entry.name);
    if (entry.isDirectory()) result.push(...(await sources(path)));
    else if (/\.[cm]?[jt]sx?$/.test(entry.name)) result.push(path);
  }
  return result;
}

it('all source files in both drivers and shared helpers stay inside their public boundary', async () => {
  const files = (
    await Promise.all(['codex', 'antigravity', '_shared'].map((name) => sources(join(root, name))))
  ).flat();
  expect(files.length).toBeGreaterThan(40);
  for (const file of files) {
    for (const specifier of specifiers(await readFile(file, 'utf8'))) dependency(file, specifier);
  }
});

it.each(['codex', 'antigravity'])('%s bundles without private server or SDK modules', async (driver) => {
  const result = await build({
    entryPoints: [join(root, driver, 'plugin.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    metafile: true,
    logLevel: 'silent',
    external: [publicSdk, ...packages],
  });
  const inputs = Object.keys(result.metafile!.inputs).map((file) => resolve(file));
  expect(inputs.length).toBeGreaterThan(5);
  for (const file of inputs) {
    expect(inside(join(root, driver), file) || inside(join(root, '_shared'), file), file).toBe(true);
  }
});

it('boundary guard detects static, re-exported, dynamic, CommonJS and type-only escapes', () => {
  const importer = join(root, 'codex/index.ts');
  for (const source of [
    "import type { X } from '../../server/harnesses/index.js';",
    "export { X } from '@ashwin-pc/pi-web/server/session/native/adapter';",
    "const X = import('../../server/session/native/dto.js');",
    "const X = require('@earendil-works/pi-coding-agent');",
    "type X = import('../../server/session/native/adapter.js').SessionHandle;",
    "import X = require('../../server/session/native/dto.js');",
    "const X = require.resolve('/private/server.ts');",
  ]) {
    expect(
      () => specifiers(source).forEach((specifier) => dependency(importer, specifier)),
      source,
    ).toThrow();
  }
  expect(() => specifiers('const X = import(computedPath)')).toThrow(/Computed/);
  expect(() => specifiers('const X = require(computedPath)')).toThrow(/Computed/);
});

it('shared JSON roundtrip preserves wire semantics rather than structured-clone semantics', () => {
  const input = {
    absent: undefined,
    array: [undefined, NaN, Infinity],
    date: new Date('2026-01-01Z'),
    nested: { value: 1 },
    wire: { toJSON: () => 'serialized' },
  };
  const copy = jsonRoundTrip(input);
  expect(copy).toEqual({
    array: [null, null, null],
    date: '2026-01-01T00:00:00.000Z',
    nested: { value: 1 },
    wire: 'serialized',
  });
  expect(copy.nested).not.toBe(input.nested);
  expect(() => jsonRoundTrip(undefined)).toThrow();
  expect(() => jsonRoundTrip({ big: 1n })).toThrow();
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  expect(() => jsonRoundTrip(cycle)).toThrow();
});
