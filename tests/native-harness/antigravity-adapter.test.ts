import { mkdtemp, mkdir, rm, realpath, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, it, expect, vi } from 'vitest';
import { ChildProcess } from 'node:child_process';
import { AcpTransport } from '../../examples/pi-web-harnesses/antigravity/transport.js';
import { createAntigravityAdapter } from '../../examples/pi-web-harnesses/antigravity/index.js';
import type { SessionHandle, AdapterPromptInput } from '../../server/session/native/adapter.js';
import type { SessionServiceEvent } from '../../server/session/native/dto.js';
import { antigravityPeerPath, waitAntigravityPeerReady, commandAntigravityPeer, waitAntigravityPeerJournal, readAntigravityPeerJournal } from './fixtures/antigravityPeerControl.js';
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of cleanup.splice(0).reverse()) await c(); });
async function setup(extraArgs: string[] = []) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ag-adapter-')));
  await mkdir(join(root, 'workspace'));
  let handle: SessionHandle | undefined;
  cleanup.push(async () => { try { await handle?.dispose(); } finally { await rm(root, { recursive: true, force: true }); } });
  const adapter = createAntigravityAdapter({ id: 'opaque-third', command: process.execPath, args: [antigravityPeerPath, `--control-dir=${root}`, '--mode=controlHold', ...extraArgs], geminiDir: join(root, 'profile'), requestTimeoutMs: 3000, promptTimeoutMs: 5000, interactionTimeoutMs: 2000 });
  handle = await adapter.create({ cwd: join(root, 'workspace'), sessionId: 'web-owned' });
  const peer = await waitAntigravityPeerReady(root);
  return { root, adapter, handle, peer };
}
function ownedTransport(handle: SessionHandle): AcpTransport {
  const transport: unknown = Reflect.get(handle, 'rpc');
  if (!(transport instanceof AcpTransport)) throw new Error('Expected the real owned ACP transport');
  return transport;
}
async function nativeExitBarrier(transport: AcpTransport, action: () => Promise<unknown>) {
  const child: unknown = Reflect.get(transport, 'child');
  if (!(child instanceof ChildProcess)) throw new Error('Expected owned guardian child');
  // Metadata only from this test's owned child, never protocol payload/profile data.
  const trace: string[] = [];
  const stdoutEnd = () => { trace.push('stdout-end'); };
  const guardianExit = () => { trace.push('guardian-exit'); };
  child.stdout?.on('end', stdoutEnd); child.on('exit', guardianExit);
  const realDispose = transport.dispose.bind(transport);
  const disposal = vi.spyOn(transport, 'dispose').mockImplementation(() => { trace.push('dispose'); return realDispose(); });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let listener: (value: unknown) => void = () => {};
  const exited = new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Owned guardian did not report native exit; trace=${JSON.stringify(trace)}`)), 3000);
    listener = value => {
      if (value && typeof value === 'object') {
        const type: unknown = Reflect.get(value, 'type');
        if (typeof type === 'string') trace.push(`ipc:${type}`);
        if (type === 'native-exit') resolve();
      }
    };
    child.on('message', listener);
  });
  try {
    await action(); await exited;
    await new Promise<void>(resolve => setImmediate(resolve)); trace.push('dispatch-barrier');
    return { trace, guardianExitCode: child.exitCode, guardianConnected: child.connected, reaped: transport.reaped };
  } finally {
    clearTimeout(timer); child.off('message', listener); child.off('exit', guardianExit);
    child.stdout?.off('end', stdoutEnd); disposal.mockRestore();
  }
}
it.each([false, true])('regression: native exit fences idle or pending owner without request timeout (pending=%s)', async pending => {
  const { handle, peer } = await setup();
  if (pending) await handle.prompt(prompt());
  const terminals: SessionServiceEvent[] = [];
  const unsubscribe = handle.subscribe(e => { if (e.type === 'execution_terminal') terminals.push(e); });
  try {
    // Abrupt process exit closes ONLY the native child's descriptors. Graceful
    // stdout.end() can half-close the inherited guardian pipe and tests a
    // different EOF path, potentially disposing the guardian before its IPC.
    const evidence = await nativeExitBarrier(ownedTransport(handle), () => commandAntigravityPeer(peer.directory, { action: 'exit', code: 0, abrupt: true }));
    const journal = await readAntigravityPeerJournal(peer.directory);
    expect(journal.some(e => e.event === 'closed' && e.code === 0)).toBe(true);
    expect(evidence.trace).toContain('ipc:native-exit');
    expect(handle.state().phase, JSON.stringify({ evidence, peerEvents: journal.map(e => e.event) })).toBe('unavailable');
    expect(handle.state().activeExecution).toBeUndefined();
    expect(terminals).toEqual(pending ? [expect.objectContaining({ terminal: expect.objectContaining({ outcome: 'lost' }) })] : []);
  } finally { unsubscribe(); }
});
it.each([{ status: '__proto__' }, { status: 'constructor' }, { status: 'toString' }, { status: ['constructor'] }])('regression: inherited or nonstring native tool status cannot earn success ($status)', async ({ status }) => {
  const { handle, peer } = await setup(); await handle.prompt(prompt());
  const terminal = await eventDuring(handle, e => e.type === 'execution_terminal', async () => {
    // A command ACK proves emission, not consumption. The original prompt
    // terminal supplies the baseline behavioral oracle; fixed peers may already
    // have been retired by malformed-status failure before this second command.
    await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: { sessionUpdate: 'tool_call', toolCallId: 'malformed-status-tool', title: 'Synthetic tool', status } }, { timeoutMs: 500 }).catch(() => {});
    await commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'end_turn' }, { timeoutMs: 500 }).catch(() => {});
  });
  expect(terminal).toMatchObject({ terminal: { outcome: 'lost' } });
  expect(handle.state().phase).toBe('unavailable');
});
it('valid completed native tool remains a successful positive control', async () => {
  const { handle, peer } = await setup(); await handle.prompt(prompt());
  await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: { sessionUpdate: 'tool_call', toolCallId: 'valid-tool', title: 'Synthetic tool', status: 'completed' } });
  expect(await eventDuring(handle, e => e.type === 'execution_terminal', () => commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'end_turn' }))).toMatchObject({ terminal: { outcome: 'succeeded' } });
});
it('regression: throwing failure subscriber cannot prevent owned cleanup', async () => {
  const { handle } = await setup(); const transport = ownedTransport(handle);
  const dispose = vi.spyOn(transport, 'dispose');
  const unsubscribe = handle.subscribe(() => { throw new Error('synthetic subscriber failure'); });
  try {
    expect(() => transport.fail(new Error('synthetic controlled failure'))).not.toThrow();
    expect(dispose).toHaveBeenCalled();
    await transport.dispose(); expect(handle.retirementConfirmed?.()).toBe(true);
  } finally { unsubscribe(); dispose.mockRestore(); }
});
it('regression: unconfirmed retirement retains native identity lease and disposes duplicate candidate', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ag-lease-'))); await mkdir(join(root, 'workspace'));
  const adapter = createAntigravityAdapter({ command: process.execPath, args: [antigravityPeerPath, `--control-dir=${root}`, '--mode=controlHold', '--duplicate-session-id=synthetic-shared-native'], geminiDir: join(root, 'profile') });
  const original = await adapter.create({ cwd: join(root, 'workspace'), sessionId: 'original-web' });
  const originalPeer = await waitAntigravityPeerReady(root);
  const transport = ownedTransport(original); const realDispose = transport.dispose.bind(transport);
  let candidate: SessionHandle | undefined;
  const fault = vi.spyOn(transport, 'dispose').mockImplementationOnce(async () => {
    await realDispose(); // Real owned process is cleaned for safety.
    transport.reaped = false; // Controlled state seam CONSISTENTLY models no confirmation.
    throw new Error('synthetic retirement unconfirmed');
  });
  const candidateCleanup = vi.spyOn(AcpTransport.prototype, 'dispose');
  try {
    await expect(original.dispose()).rejects.toThrow('synthetic retirement unconfirmed');
    expect(original.retirementConfirmed?.()).toBe(false);
    const attempt = adapter.create({ cwd: join(root, 'workspace'), sessionId: 'candidate-web' }).then(handle => { candidate = handle; return handle; });
    await expect(attempt).rejects.toThrow(/Duplicate live/);
    const peers = await readdir(join(root, 'peers'));
    expect(peers).toHaveLength(2);
    const rejectedPeer = peers.find(pid => pid !== String(originalPeer.pid))!;
    const rejectedJournal = await readAntigravityPeerJournal(join(root, 'peers', rejectedPeer));
    expect(rejectedJournal.some(row => row.event === 'frame_received' && (row.frame as { method?: string })?.method === 'session/close')).toBe(false); // Never close another owner's duplicate native identity.
    expect(candidateCleanup.mock.contexts.some(context => context instanceof AcpTransport && context !== transport && context.reaped)).toBe(true);
  } finally {
    fault.mockRestore(); candidateCleanup.mockRestore(); transport.reaped = true; await realDispose(); await candidate?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
it('confirmed retirement releases native identity lease for a new web owner', async () => {
  const { root, handle } = await setup(['--duplicate-session-id=synthetic-repeat']);
  // Reuse the same adapter, not a second registry with an independent lease map.
  const adapter = createAntigravityAdapter({ command: process.execPath, args: [antigravityPeerPath, `--control-dir=${root}`, '--mode=controlHold', '--duplicate-session-id=synthetic-repeat-positive'], geminiDir: join(root, 'profile') });
  const first = await adapter.create({ cwd: handle.state().cwd });
  await first.dispose(); expect(first.retirementConfirmed?.()).toBe(true);
  const second = await adapter.create({ cwd: handle.state().cwd });
  try { expect(second.state().nativeSession.sessionId).toBe('synthetic-repeat-positive'); } finally { await second.dispose(); }
});
const prompt = (executionId = 'e'): AdapterPromptInput => ({ executionId, message: 'plain synthetic input', mode: 'prompt', attachments: [] });
async function eventDuring(handle: SessionHandle, predicate: (e: SessionServiceEvent) => boolean, action: () => Promise<unknown>): Promise<SessionServiceEvent> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe = () => {};
  const found = new Promise<SessionServiceEvent>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('event deadline')), 3000);
    unsubscribe = handle.subscribe(e => { if (predicate(e)) { clearTimeout(timer); resolve(e); } });
  });
  try { await action(); return await found; } finally { clearTimeout(timer); unsubscribe(); }
}
it('uses actual ACP initialize/new/text path with local-only receipt and no hidden model/mode calls', async () => {
  const { handle, peer } = await setup();
  expect(await handle.prompt(prompt())).toEqual({ sessionId: 'web-owned', executionId: 'e', acknowledgement: 'not-exposed' });
  expect(handle.state().nativeSession).toMatchObject({ persistence: 'persistent', status: 'live-only' });
  await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'synthetic answer' } } });
  await eventDuring(handle, e => e.type === 'execution_terminal', () => commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'end_turn' }));
  expect((await handle.messages()).at(-1)).toMatchObject({ text: 'synthetic answer', status: 'completed' });
  const journal = await readAntigravityPeerJournal(peer.directory);
  expect(journal.filter(e => e.event === 'prompt_received')).toHaveLength(1);
  expect(journal.filter(e => e.event === 'frame_received').map(e => (e.frame as { method?: string }).method).filter(Boolean)).toEqual(['initialize', 'session/new', 'session/prompt']);
  expect(handle.state().phase).toBe('idle');
});
it('cancel write does not settle; stale guard emits nothing; real end-turn wins race', async () => {
  const { handle, peer } = await setup(['--cancel-behavior=hold']); await handle.prompt(prompt());
  await expect(handle.interrupt('stale')).rejects.toThrow(); expect((await handle.interrupt('e')).acknowledged).toBe(false);
  expect(await waitAntigravityPeerJournal(peer.directory, e => e.event === 'cancel_received')).toMatchObject({ hasId: false });
  expect(handle.state().activeExecution?.id).toBe('e'); await expect(handle.prompt(prompt('next'))).rejects.toThrow();
  expect(await eventDuring(handle, e => e.type === 'execution_terminal', () => commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'end_turn' }))).toMatchObject({ terminal: { outcome: 'succeeded' } });
  expect((await readAntigravityPeerJournal(peer.directory)).filter(e => e.event === 'cancel_received')).toHaveLength(1);
});
it('permission id collides with pending prompt; foreign, unknown and double replies produce no native outputs', async () => {
  const { handle, peer } = await setup(); await handle.prompt(prompt());
  const pending = await waitAntigravityPeerJournal(peer.directory, e => e.event === 'prompt_received');
  const event = await eventDuring(handle, e => e.type === 'interaction', () => commandAntigravityPeer(peer.directory, { action: 'requestPermission', id: pending.requestId as number }));
  if (event.type !== 'interaction') throw new Error('missing interaction');
  const request = event.request; const reject = request.choices!.find(c => c.meaning === 'decline')!;
  expect(handle.respondInteraction({ id: request.id, sessionId: 'foreign', choiceID: reject.id })).toBe(false);
  expect(handle.respondInteraction({ id: request.id, sessionId: handle.sessionId, choiceID: 'unknown' })).toBe(false);
  expect(handle.respondInteraction({ id: request.id, sessionId: handle.sessionId, choiceID: reject.id })).toBe(true);
  expect(handle.respondInteraction({ id: request.id, sessionId: handle.sessionId, choiceID: reject.id })).toBe(false);
  await waitAntigravityPeerJournal(peer.directory, e => e.event === 'permission_response');
  const replies = (await readAntigravityPeerJournal(peer.directory)).filter(e => e.event === 'permission_response');
  expect(replies).toHaveLength(1); expect(replies[0]).toMatchObject({ valid: true, requestId: pending.requestId, frame: { jsonrpc: '2.0', id: pending.requestId, result: { outcome: { outcome: 'selected', optionId: 'synthetic-reject-once' } } } });
});
it('cancel resolves permission with typed cancellation and stale callback cannot answer next turn', async () => {
  const { handle, peer } = await setup(['--cancel-behavior=hold']); await handle.prompt(prompt());
  const event = await eventDuring(handle, e => e.type === 'interaction', () => commandAntigravityPeer(peer.directory, { action: 'requestPermission' }));
  if (event.type !== 'interaction') throw new Error('missing interaction');
  await handle.interrupt('e');
  const response = await waitAntigravityPeerJournal(peer.directory, e => e.event === 'permission_response');
  expect(response.frame).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } });
  await eventDuring(handle, e => e.type === 'execution_terminal', () => commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'cancelled' }));
  await handle.prompt(prompt('next'));
  expect(handle.respondInteraction({ id: event.request.id, sessionId: handle.sessionId, choiceID: event.request.choices![0]!.id })).toBe(false);
});
it.each([false, true])('preserves a neutral interrupted assistant on cancellation (partial=%s)', async (partial) => {
  const { handle, peer } = await setup(['--cancel-behavior=hold']);
  await handle.prompt(prompt());
  if (partial) await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'preserved partial' } } });
  await eventDuring(handle, e => e.type === 'execution_terminal', () => commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'cancelled' }));
  const stopped = (await handle.messages()).filter(row => row.role === 'assistant' && row.stopped === true);
  expect(stopped).toHaveLength(1);
  expect(stopped[0]?.errorMessage).toBeUndefined();
  expect(stopped[0]?.parts?.filter(part => part.type === 'text').map(part => part.text).join('')).toBe(partial ? 'preserved partial' : '');
});
it.each(['in_progress', 'failed'])('cancellation does not invent failure or erase native tool failure (%s)', async (status) => {
  const { handle, peer } = await setup();
  await handle.prompt(prompt());
  await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: { sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'Native tool', status } });
  await eventDuring(handle, e => e.type === 'execution_terminal', () => commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'cancelled' }));
  const row = (await handle.messages()).at(-1);
  expect(row).toMatchObject({ status: 'interrupted' });
  expect(row?.errorMessage).toBeUndefined();
  expect(row?.parts?.find(part => part.type === 'toolCall')).toMatchObject({ status: status === 'failed' ? 'error' : 'cancelled' });
});
it.each([['cancelled', 'interrupted'], ['max_tokens', 'incomplete'], ['max_turn_requests', 'incomplete'], ['refusal', 'failed']])('preserves %s terminal outcome', async (stopReason, outcome) => {
  const { handle, peer } = await setup(); await handle.prompt(prompt());
  expect(await eventDuring(handle, e => e.type === 'execution_terminal', () => commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason }))).toMatchObject({ terminal: { outcome } });
});
it('foreign content fails closed without hidden retry or host reads', async () => {
  const { handle, peer } = await setup(); await handle.prompt(prompt());
  await eventDuring(handle, e => e.type === 'execution_terminal', () => commandAntigravityPeer(peer.directory, { action: 'emitUpdate', sessionId: 'foreign', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'not ours' } } }));
  expect(handle.state().phase).toBe('unavailable'); expect(JSON.stringify(await handle.messages())).not.toContain('not ours'); await expect(handle.prompt(prompt('next'))).rejects.toThrow();
});
it('unadvertised client filesystem and terminal methods return method-not-found, not host execution', async () => {
  const { handle, peer } = await setup();
  for (const [id, method] of [[41, 'fs/read_text_file'], [42, 'terminal/create']] as const) {
    await commandAntigravityPeer(peer.directory, { action: 'emitFrame', frame: { jsonrpc: '2.0', id, method, params: { path: '/never-read', command: 'never-execute' } } });
    const reply = await waitAntigravityPeerJournal(peer.directory, e => e.event === 'frame_received' && (e.frame as { id?: number }).id === id);
    expect(reply.frame).toMatchObject({ error: { code: -32601 } });
  }
  expect(handle.state().phase).toBe('idle');
});
it('rejects ephemeral, discovery, cold open and unsupported admission before native effects', async () => {
  const { adapter, handle, peer, root } = await setup();
  const peersBefore = await readdir(join(root, 'peers'));
  await expect(adapter.create({ cwd: handle.state().cwd, persistence: 'ephemeral' })).rejects.toThrow(/ephemeral/);
  await expect(adapter.list(handle.state().cwd)).rejects.toThrow(/discovery/);
  await expect(adapter.open({ cwd: handle.state().cwd, sessionId: 'web', nativeSession: handle.state().nativeSession })).rejects.toThrow(/cold open/);
  await expect(handle.prompt({ ...prompt(), mode: 'steer' })).rejects.toThrow();
  expect((await readAntigravityPeerJournal(peer.directory)).filter(e => e.event === 'prompt_received')).toHaveLength(0);
  expect(await readdir(join(root, 'peers'))).toEqual(peersBefore);
});
it('rejects ACP2 before session/new', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ag-v2-'))); await mkdir(join(root, 'workspace'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const adapter = createAntigravityAdapter({ command: process.execPath, args: [antigravityPeerPath, `--control-dir=${root}`, '--protocol-version=2'], geminiDir: join(root, 'profile') });
  await expect(adapter.create({ cwd: join(root, 'workspace') })).rejects.toThrow(/version 1/);
  const peer = await waitAntigravityPeerReady(root);
  expect((await readAntigravityPeerJournal(peer.directory)).some(e => e.event === 'session_new')).toBe(false);
});
