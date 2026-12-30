import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessRegistry } from '../../server/session/harnessRegistry.js';
import { createCodexAdapter } from '../../server/bundled/codex/index.js';
import { BindingLedger, loadBindings, type Binding } from '../../server/session/bindingLedger.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'binding-ledger-'));
  roots.push(root);
  return join(root, 'bindings.json');
}
function draft(id: string, retired = false): Binding {
  return {
    id,
    harnessId: 'disabled',
    cwd: '/synthetic',
    created: '2026-01-01',
    modified: '2026-01-01',
    draft: true,
    retired,
    revision: 0,
    admissions: {},
    nativeSession: { harnessId: 'disabled', status: 'unmaterialized', persistence: 'persistent' },
  };
}
const oldId = '12345678-1234-4123-8123-123456789012';
const reservedId = 'd3660000-1234-8123-8123-123456789012';

it('bounds new retired draft rows but preserves legacy claims, native bindings and disabled drafts', async () => {
  const file = await fixture();
  const legacy = draft(oldId, true),
    active = draft('d3660000-2222-8222-8222-222222222222');
  const native: Binding = {
    ...draft('d3660000-3333-8333-8333-333333333333'),
    draft: false,
    revision: 7,
    admissions: { admitted: 'accepted' },
    editReceipts: { admitted: 'a'.repeat(64) },
    firstSubmissionId: 'admitted',
    nativeSession: {
      harnessId: 'disabled',
      status: 'resumable',
      persistence: 'persistent',
      sessionId: 'native-history',
    },
  };
  let rows = new Map([legacy, active, native].map((b) => [b.id, b]));
  const ledger = new BindingLedger(file);
  for (let i = 0; i < 64; i++)
    await ledger.commit(
      () => rows,
      (next) =>
        next.set(
          `d3660000-1234-8123-8123-${i.toString().padStart(12, '0')}`,
          draft(`d3660000-1234-8123-8123-${i.toString().padStart(12, '0')}`, true),
        ),
      (next) => {
        rows = next;
      },
    );
  expect(rows.size).toBe(3);
  expect(await loadBindings(file)).toEqual(new Map([legacy, active, native].map((b) => [b.id, b])));
  const cold = new HarnessRegistry([], file);
  await cold.initialize();
  expect(cold.owns(reservedId)).toBe(true);
  expect(cold.owner(active.id)).toBe('disabled');
  expect(cold.owns(oldId)).toBe(true);
  await expect(cold.open(reservedId)).rejects.toThrow(/retired|unavailable/);
  await expect(cold.open(active.id)).rejects.toThrow(/no fallback/);
  await cold.dispose();
  // Old v1 binaries reject the new ledger instead of silently routing pruned IDs to Pi.
  expect(JSON.parse(await readFile(file, 'utf8')).version).toBe(2);
});

it('reads v1 without rewriting history and retains legacy retired IDs on migration', async () => {
  const file = await fixture();
  const row = draft(oldId, true);
  await writeFile(file, JSON.stringify({ version: 1, bindings: [], drafts: [row] }));
  expect(await loadBindings(file)).toEqual(new Map([[oldId, row]]));
  const before = await readFile(file, 'utf8');
  const registry = new HarnessRegistry([], file);
  await registry.initialize();
  expect(await readFile(file, 'utf8')).toBe(before);
  expect(registry.owns(oldId)).toBe(true);
  await expect(registry.open(oldId)).rejects.toThrow(/retired/);
  await registry.dispose();
});

it.each([1, 2])('rejects malformed %i admission status rather than ignoring a pending lock', async (version) => {
  const file = await fixture();
  const row = { ...draft(oldId), admissions: { submitted: ['pending'] } };
  const input = JSON.stringify({ version, bindings: [], drafts: [row] });
  await writeFile(file, input);
  await expect(loadBindings(file)).rejects.toThrow(/admission ledger/);
  expect(await readFile(file, 'utf8')).toBe(input);
});

it('never compacts pending admission evidence or native references from retired draft rows', async () => {
  const file = await fixture();
  const pending = {
    ...draft(reservedId, true),
    materializing: true,
    firstSubmissionId: 'pending',
    admissions: { pending: 'pending' as const },
  };
  const reference = {
    ...draft('d3660000-2222-8222-8222-222222222222', true),
    nativeSession: {
      harnessId: 'disabled',
      persistence: 'persistent' as const,
      status: 'resumable' as const,
      sessionId: 'must-not-drop',
    },
  };
  let rows = new Map([pending, reference].map((b) => [b.id, b as Binding]));
  await new BindingLedger(file).commit(
    () => rows,
    () => {},
    (next) => {
      rows = next;
    },
  );
  expect(await loadBindings(file)).toEqual(new Map([pending, reference].map((b) => [b.id, b])));
});

it('creates non-reusable UUID drafts and atomically rotates the landing without growing tombstones', async () => {
  const file = await fixture();
  const adapter = createCodexAdapter({
    registrationId: 'synthetic',
    command: process.execPath,
    args: ['--eval', 'throw new Error("draft lifecycle must not spawn")'],
  });
  const registry = new HarnessRegistry([adapter], file);
  await registry.initialize();
  const root = join(file, '..');
  const first = await registry.initialDraft('synthetic', root);
  expect(first.sessionId).toMatch(/^d3660000-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  let current = first;
  for (let i = 0; i < 20; i++) {
    await registry.discardDraft(current.sessionId);
    expect(registry.owns(current.sessionId)).toBe(true);
    expect(registry.owner(current.sessionId)).toBeUndefined();
    await expect(registry.open(current.sessionId)).rejects.toThrow(/retired/);
    current = await registry.initialDraft('synthetic', root);
  }
  expect((await loadBindings(file)).size).toBe(1);
  expect(registry.landingId).toBe(current.sessionId);
  await registry.dispose();
  const cold = new HarnessRegistry([], file);
  await cold.initialize();
  expect(cold.owns(first.sessionId)).toBe(true);
  await expect(cold.open(first.sessionId)).rejects.toThrow(/retired/);
  await cold.dispose();
});

it('does not publish failed writes and serializes commits against the latest published rows', async () => {
  const file = await fixture();
  let rows = new Map<string, Binding>();
  const ledger = new BindingLedger(file);
  await expect(
    ledger.commit(
      () => rows,
      () => {
        throw new Error('synthetic failure');
      },
      (next) => {
        rows = next;
      },
    ),
  ).rejects.toThrow('synthetic failure');
  expect(rows.size).toBe(0);
  await Promise.all(
    [oldId, reservedId].map((id) =>
      ledger.commit(
        () => rows,
        (next) => {
          next.set(id, draft(id));
        },
        (next) => {
          rows = next;
        },
      ),
    ),
  );
  expect((await loadBindings(file)).size).toBe(2);
});
