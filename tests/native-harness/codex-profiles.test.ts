import { expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexProtocolProfile, incompleteHistory, validatePublicThreadEnvelope } from '../../harnesses/codex/profiles.js';
import { createCodexAdapter } from '../../harnesses/codex/index.js';
import { codexApproval } from '../../harnesses/codex/approvals.js';
import { controlPeer, peerForThread, readObserved } from './fixtures/codex-peer-control.js';

it('negotiates only exact tested versions, with required public initialize fields', () => {
  for (const version of ['0.155.0-alpha.16', '0.166.0', '0.180.0']) expect(codexProtocolProfile({ userAgent: `codex/${version} (test)`, codexHome: '/owned', platformFamily: 'unix', platformOs: 'linux' }).version).toBe(version);
  for (const version of ['0.166.1', '0.166.0-alpha.1', '0.155.0', '0.166.0/extra', '1.0.0']) expect(() => codexProtocolProfile({ userAgent: `codex/${version}` })).toThrow(/Validated.*protocol versions/);
  expect(() => codexProtocolProfile({ userAgent: 'codex/0.166.0' })).toThrow(/Invalid.*initialize/);
});
it('public-schema method evidence does not silently enable experimental settings writes', async () => {
  const contract = JSON.parse(await readFile(join(import.meta.dirname, 'fixtures/codex-0.166.0/public-methods.json'), 'utf8')) as { methods: string[] };
  expect(contract.methods).toContain('turn/start');
  expect(contract.methods).not.toContain('thread/settings/update'); expect(contract.methods).not.toContain('turn/settings/update');
  const approval = JSON.parse(await readFile(join(import.meta.dirname, 'fixtures/codex-0.166.0/public-approval-contract.json'), 'utf8'));
  expect(approval['CommandExecutionRequestApprovalParams.json'].properties).not.toContain('availableDecisions');
  expect(approval['CommandExecutionRequestApprovalParams.json'].properties).not.toContain('additionalPermissions');
  expect(approval['PermissionsRequestApprovalParams.json'].globScanMaxDepth.schema.minimum).toBe(1);
});
it('validates consumed public thread settings without interpreting structured policy as permission defaults', () => {
  const thread = { status: { type: 'idle' }, turns: [] };
  const settings = { model: 'observed', modelProvider: 'native', cwd: '/owned', sandbox: { type: 'readOnly' }, approvalPolicy: { granular: {} }, approvalsReviewer: 'user' };
  expect(() => validatePublicThreadEnvelope(thread, settings)).not.toThrow();
  for (const field of ['model', 'modelProvider', 'cwd', 'sandbox', 'approvalPolicy', 'approvalsReviewer']) expect(() => validatePublicThreadEnvelope(thread, { ...settings, [field]: undefined })).toThrow(/Invalid Codex/);
  expect(() => validatePublicThreadEnvelope({ ...thread, status: { type: 'notLoaded' } }, settings)).toThrow(/not loaded/);
});
it('does not equate thin history with empty history or invent ancestry', () => {
  expect(incompleteHistory({ historyMode: 'legacy', turns: [] }, {})).toBe(false);
  for (const thread of [{ historyMode: 'future', turns: [] }, { turns: [{ items: [] }] }, { historyMode: 'paginated', turns: [] }, { turns: [{ id: 't', items: [], itemsView: 'summary' }] }, { turns: [{ id: 't', items: [], itemsView: 'notLoaded' }] }]) expect(incompleteHistory(thread, {})).toBe(true);
  expect(incompleteHistory({ turns: [] }, { itemsBackwardsCursor: 'more' })).toBe(true);
});
it('0.166 respects explicit runtime command decisions without inventing Decline or granting a saved rule', () => {
  const request = (availableDecisions: unknown, other = {}) => codexApproval({ id: 1, method: 'item/commandExecution/requestApproval', params: {
    threadId: 'thread', turnId: 'turn', itemId: 'item', startedAtMs: 1, cwd: '/owned', command: 'printf reviewed', availableDecisions, ...other,
  } }, undefined, '0.166.0');
  const offered = request(['accept', 'cancel']);
  expect(offered?.choices.map(choice => choice.id)).toEqual(['accept', 'cancel']);
  expect(offered?.responses.get('accept')).toEqual({ decision: 'accept' });
  expect(offered?.responses.get('cancel')).toEqual({ decision: 'cancel' });
  expect(offered?.responses.has('decline')).toBe(false);
  const rule = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['printf'] } };
  expect([...request(['cancel', rule, 'acceptForSession', 'accept'])!.responses.keys()]).toEqual(['cancel', 'accept']);
  for (const invalid of [[], 'accept', ['accept', 'accept'], ['accept', 'newGrant'], [rule], [{ acceptWithExecpolicyAmendment: {} }]]) {
    expect(request(invalid)).toBeUndefined();
  }
  expect(request(['accept', 'cancel'], { additionalPermissions: { network: { enabled: true } } })).toBeUndefined();
});
it('uses public-profile conservative approval choices and positive glob depth without changing old profile', () => {
  const params = { threadId: 'thread', turnId: 'turn', itemId: 'item', startedAtMs: 1, cwd: '/owned', command: 'synthetic' };
  expect(codexApproval({ id: 1, method: 'item/commandExecution/requestApproval', params }, undefined, '0.166.0')!.choices.map(c => c.id)).toEqual(['accept', 'decline', 'cancel']);
  expect(codexApproval({ id: 1, method: 'item/commandExecution/requestApproval', params: { ...params, availableDecisions: ['acceptForSession'] } }, undefined, '0.166.0')).toBeUndefined();
  const permissions = { ...params, command: undefined, permissions: { fileSystem: { globScanMaxDepth: 0 } } };
  delete permissions.command;
  expect(codexApproval({ id: 2, method: 'item/permissions/requestApproval', params: permissions }, undefined, '0.166.0')).toBeUndefined();
  expect(codexApproval({ id: 2, method: 'item/permissions/requestApproval', params: permissions })).toBeDefined();
  expect(codexApproval({ id: 2, method: 'item/permissions/requestApproval', params: { ...permissions, permissions: { fileSystem: { globScanMaxDepth: 1 } } } }, undefined, '0.166.0')).toBeDefined();
});
it.each(['unknown-version', 'thread-unavailable'])('executable discovery is not readiness: public peer %s fails closed', async scenario => {
  const root = await mkdtemp(join(tmpdir(), 'piw-codex-fail-'));
  try {
    const adapter = createCodexAdapter({ command: process.execPath, args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')], env: { PATH: '', HOME: root, TMPDIR: root, CODEX_HOME: join(root, 'codex'), CLAUDE_CONFIG_DIR: join(root, 'claude'), PI_CODING_AGENT_DIR: join(root, 'agent'), PI_OFFLINE: '1', PI_WEB_CODEX_COMMAND: join(root, 'nonexistent'), PI_WEB_CODEX_PEER_DIR: root, ...(scenario === 'unknown-version' ? { PI_WEB_CODEX_PEER_VERSION: '0.167.0' } : { PI_WEB_CODEX_PEER_START_FAILURE: '1' }) }, requestTimeoutMs: 2000 });
    expect(adapter.harness.available).toBe(true);
    await expect(adapter.create({ cwd: root })).rejects.toThrow(scenario === 'unknown-version' ? /Validated Codex/ : /configuration blocked/);
    const [pid] = await readdir(join(root, 'peers'));
    const wire = (await readFile(join(root, 'peers', pid!, 'observed.jsonl'), 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line) as {direction:string;message:{method?:string}});
    expect(wire.filter(r => r.direction === 'client' && r.message.method === 'thread/start')).toHaveLength(scenario === 'unknown-version' ? 0 : 1);
    expect(wire.some(r => r.direction === 'client' && r.message.method === 'turn/start')).toBe(false);
    expect(wire.some(r => r.direction === 'client' && r.message.method === 'initialized')).toBe(scenario !== 'unknown-version');
  } finally { await rm(root, { recursive: true, force: true }); }
});
it.each(['nonfull', 'malformed', 'repeated', 'unknown-item'] as const)('166 paginated loader rejects %s history without publishing a thin candidate', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'piw-codex-paged-reject-'));
  const adapter = createCodexAdapter({ command: process.execPath, args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')], env: { PATH: '', HOME: root, TMPDIR: root, PI_CODING_AGENT_DIR: join(root, 'agent'), CODEX_HOME: join(root, 'codex'), CLAUDE_CONFIG_DIR: join(root, 'claude'), PI_OFFLINE: '1', PI_WEB_CODEX_COMMAND: join(root, 'nonexistent'), PI_WEB_CODEX_PEER_DIR: root, PI_WEB_CODEX_PEER_RESUME_PARTIAL: '1', PI_WEB_CODEX_PEER_LIST_MODE: mode }, requestTimeoutMs: 2000 });
  let handle; let resumed;
  try {
    handle = await adapter.create({ cwd: root }); const initial = handle.state();
    const peer = await peerForThread(root, initial.nativeSession.sessionId!);
    await handle.prompt({ message: 'Retained bounded history', mode: 'prompt', attachments: [], executionId: 'owned-history' });
    await controlPeer(peer, { action: 'complete' }); await handle.dispose();
    resumed = await adapter.open({ cwd: root, sessionId: initial.sessionId, nativeSession: initial.nativeSession });
    expect(resumed.state().phase).toBe('unavailable');
    expect(resumed.state().nativeSession.sessionId).toBe(initial.nativeSession.sessionId);
    expect((await resumed.messages()).length).toBeLessThanOrEqual(1);
  } finally { await handle?.dispose(); await resumed?.dispose(); await rm(root, { recursive: true, force: true }); }
});

async function openControlledPaginated(root: string, mode: string, requestTimeoutMs?: number) {
  const adapter = createCodexAdapter({ command: process.execPath, args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')], env: { PATH: '', HOME: root, TMPDIR: root, PI_CODING_AGENT_DIR: join(root, 'agent'), CODEX_HOME: join(root, 'codex'), CLAUDE_CONFIG_DIR: join(root, 'claude'), PI_OFFLINE: '1', PI_WEB_CODEX_COMMAND: join(root, 'nonexistent'), PI_WEB_CODEX_PEER_DIR: root, PI_WEB_CODEX_PEER_RESUME_PARTIAL: '1', PI_WEB_CODEX_PEER_LIST_MODE: mode }, ...(requestTimeoutMs ? { requestTimeoutMs } : {}) });
  const created = await adapter.create({ cwd: root }); const native = created.state().nativeSession;
  await created.dispose();
  return { adapter, native, resumed: await adapter.open({ cwd: root, sessionId: created.state().sessionId, nativeSession: native }) };
}

it('166 paginated loader keeps asc order, one identical boundary anchor, and no pre-hydration turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'piw-codex-paged-multi-'));
  let resumed;
  try {
    ({ resumed } = await openControlledPaginated(root, 'duplicate-anchor'));
    expect(resumed.state().phase).toBe('idle');
    expect((await resumed.messages()).map(message => message.nativeItemId)).toEqual(['paged-user-item', 'paged-assistant-item']);
    const peer = await peerForThread(root, resumed.state().nativeSession.sessionId!);
    const requests = (await readObserved(peer)).filter(row => row.direction === 'client' && row.message.method === 'thread/turns/list');
    expect(requests.map(row => row.message.params?.cursor)).toEqual([null, 'page-2']);
    expect((await readObserved(peer)).some(row => row.direction === 'client' && row.message.method === 'turn/start')).toBe(false);
  } finally { await resumed?.dispose(); await rm(root, { recursive: true, force: true }); }
});

it.each(['duplicate-conflict', 'nonprogress', 'empty-continued', 'invalid-cursor', 'oversize-cursor', 'bad-status', 'duplicate-item', 'page-cap', 'turn-cap', 'item-cap', 'byte-cap', 'exit-list'] as const)('166 paginated loader fails closed for %s guard without hydration or a turn', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'piw-codex-paged-guard-'));
  let resumed;
  try {
    ({ resumed } = await openControlledPaginated(root, mode));
    expect(resumed.state().phase).toBe('unavailable');
    expect(await resumed.messages()).toEqual([]);
    // A failed bootstrap disposes its only transport before it can publish or start a turn.
  } finally { await resumed?.dispose(); await rm(root, { recursive: true, force: true }); }
});

it('166 paginated loader bounds a no-reply page at the fixed deadline and disposes without publication', async () => {
  const root = await mkdtemp(join(tmpdir(), 'piw-codex-paged-deadline-'));
  let resumed; const started = Date.now();
  try {
    ({ resumed } = await openControlledPaginated(root, 'no-reply'));
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(9_000); expect(elapsed).toBeLessThan(13_000);
    expect(resumed.state().phase).toBe('unavailable'); expect(await resumed.messages()).toEqual([]);
    // Expiry takes the unavailable/dispose path before any hydration or turn start.
  } finally { await resumed?.dispose(); await rm(root, { recursive: true, force: true }); }
}, 15_000);

it.each(['0.166.0', '0.180.0'])('%s invalid selection only reads catalog; paginated resume loads full history without a turn', async version => {
  const root = await mkdtemp(join(tmpdir(), 'piw-codex-profile-'));
  const adapter = createCodexAdapter({ command: process.execPath, args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')], env: { PATH: '', HOME: root, TMPDIR: root, PI_CODING_AGENT_DIR: join(root, 'agent'), CODEX_HOME: join(root, 'codex'), CLAUDE_CONFIG_DIR: join(root, 'claude'), PI_OFFLINE: '1', PI_WEB_CODEX_COMMAND: join(root, 'nonexistent'), PI_WEB_CODEX_PEER_DIR: root, PI_WEB_CODEX_PEER_RESUME_PARTIAL: '1', PI_WEB_CODEX_PEER_VERSION: version }, requestTimeoutMs: 2000 });
  let handle; let resumed;
  try {
    handle = await adapter.create({ cwd: root });
    const initial = handle.state();
    const peer = await peerForThread(root, initial.nativeSession.sessionId!);
    const before = await readObserved(peer);
    await expect(handle.modelOperations!.select({ kind: 'native', model: 'draft-not-applied' })).rejects.toThrow(/not in the native Codex catalog/);
    expect((await readObserved(peer)).filter(r => r.direction === 'client').slice(before.filter(r => r.direction === 'client').length).map(r => r.message.method)).toEqual(['model/list']);
    expect(handle.state().model?.id).toBe('observed-model');
    await handle.prompt({ message: 'Observed partial history survives', mode: 'prompt', attachments: [], executionId: 'owned-history' });
    await expect.poll(async () => (await handle!.messages()).length).toBe(1);
    await controlPeer(peer, { action: 'complete' });
    await handle.dispose();
    resumed = await adapter.open({ cwd: root, sessionId: initial.sessionId, nativeSession: initial.nativeSession });
    expect(resumed.state().phase).toBe('idle');
    expect(resumed.state().nativeSession.sessionId).toBe(initial.nativeSession.sessionId);
    expect((await resumed.messages())[0]?.text).toBe('Observed partial history survives');
    expect(resumed.state().stats.userMessages).toBe(1);
    const resumedPeer = await peerForThread(root, initial.nativeSession.sessionId!);
    const resumedWire = await readObserved(resumedPeer);
    expect(resumedWire.some(r => r.direction === 'client' && r.message.method === 'thread/turns/list')).toBe(true);
    expect(resumedWire.some(r => r.direction === 'client' && r.message.method === 'turn/start')).toBe(false);
  } finally { await handle?.dispose(); await resumed?.dispose(); await rm(root, { recursive: true, force: true }); }
});
