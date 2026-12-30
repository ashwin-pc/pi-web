import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AcpTransport } from '../../examples/pi-web-harnesses/antigravity/transport.js';
import { createAntigravityAdapter } from '../../examples/pi-web-harnesses/antigravity/index.js';
import type { SessionHandle } from '../../server/session/native/adapter.js';
import type { SessionServiceEvent } from '../../server/session/native/dto.js';
import { antigravityPeerPath, waitAntigravityPeerReady, commandAntigravityPeer, waitAntigravityPeerJournal } from './fixtures/antigravityPeerControl.js';
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { vi.useRealTimers(); for (const fn of cleanup.splice(0).reverse()) await fn(); });
async function setup(promptTimeoutMs?: number, interactionTimeoutMs?: number) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ag-deadline-')));
  await mkdir(join(root, 'workspace'));
  let handle: SessionHandle | undefined;
  cleanup.push(async () => { try { await handle?.dispose(); } finally { await rm(root, { recursive: true, force: true }); } });
  const adapter = createAntigravityAdapter({ command: process.execPath, args: [antigravityPeerPath, `--control-dir=${root}`, '--mode=controlHold', '--cancel-behavior=hold'], geminiDir: join(root, 'profile'), requestTimeoutMs: 3000, promptTimeoutMs, interactionTimeoutMs });
  handle = await adapter.create({ cwd: join(root, 'workspace') });
  return { handle, peer: await waitAntigravityPeerReady(root) };
}
const prompt = { executionId: 'deadline-execution', message: 'Synthetic deadline probe', mode: 'prompt' as const, attachments: [] };
async function eventDuring(handle: SessionHandle, type: SessionServiceEvent['type'], action: () => Promise<unknown>) {
  let off = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = new Promise<SessionServiceEvent>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Missing ${type}`)), 3000);
    off = handle.subscribe(e => { if (e.type === type) resolve(e); });
  });
  try { await action(); return await result; } finally { off(); clearTimeout(timer); }
}
const day = 86_400_000;
it('default prompt survives more than 120 seconds, six days awaiting permission, and continuation', async () => {
  const { handle, peer } = await setup();
  // Install clock before prompt so any former 120s deadline is captured.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await handle.prompt(prompt);
  await vi.advanceTimersByTimeAsync(120001);
  vi.useRealTimers();
  expect(handle.state().activeExecution?.id).toBe(prompt.executionId);
  // Peer-control polling needs its timers to progress while native IO delivers the request.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  const permission = await eventDuring(handle, 'interaction', () => commandAntigravityPeer(peer.directory, { action: 'requestPermission' }));
  if (permission.type !== 'interaction') throw new Error('Missing permission');
  const request = permission.request;
  expect(request.timeout).toBe(7 * day);
  await vi.advanceTimersByTimeAsync(6 * day); vi.useRealTimers();
  expect(handle.state()).toMatchObject({ activity: 'waiting-approval', pendingInteractions: [request] });
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(request.expiresAt!) - day);
  const reply = { id: request.id, sessionId: handle.sessionId, choiceID: request.choices![0]!.id };
  try {
    expect(handle.respondInteraction(reply)).toBe(true);
    expect(handle.respondInteraction(reply)).toBe(false);
  } finally { now.mockRestore(); }
  await waitAntigravityPeerJournal(peer.directory, e => e.event === 'permission_response');
  const terminal = await eventDuring(handle, 'execution_terminal', () => commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'end_turn' }));
  expect(terminal).toMatchObject({ terminal: { outcome: 'succeeded' } });
});
it.each(['timer', 'suspended timer', 'explicit override'])('expires permissions without granting: %s', async mode => {
  const override = mode === 'explicit override' ? 5_000 : undefined;
  const { handle, peer } = await setup(undefined, override);
  await handle.prompt(prompt);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  const event = await eventDuring(handle, 'interaction', () => commandAntigravityPeer(peer.directory, { action: 'requestPermission' }));
  if (event.type !== 'interaction') throw new Error('Missing permission');
  const request = event.request;
  const timeout = override ?? 7 * day;
  expect(request.timeout).toBe(timeout);
  const deadline = Date.parse(request.expiresAt!);
  expect(deadline).toBeGreaterThan(Date.now() + timeout - 3_000);
  expect(deadline).toBeLessThanOrEqual(Date.now() + timeout);
  if (mode !== 'suspended timer') await vi.advanceTimersByTimeAsync(timeout);
  vi.useRealTimers();
  if (mode !== 'suspended timer') expect(handle.state().pendingInteractions).toEqual([]);
  const now = vi.spyOn(Date, 'now').mockReturnValue(deadline);
  try {
    expect(handle.respondInteraction({ id: request.id, sessionId: handle.sessionId, choiceID: request.choices![0]!.id })).toBe(false);
  } finally { now.mockRestore(); }
  expect(handle.state().pendingInteractions).toEqual([]);
  const response = await waitAntigravityPeerJournal(peer.directory, e => e.event === 'permission_response');
  expect(response.frame).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } });
});
it('Stop remains effective after the former deadline and transport closure settles the wait', async () => {
  const { handle, peer } = await setup();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await handle.prompt(prompt); await vi.advanceTimersByTimeAsync(120001); vi.useRealTimers();
  expect((await handle.interrupt(prompt.executionId)).acknowledged).toBe(false);
  await waitAntigravityPeerJournal(peer.directory, e => e.event === 'cancel_received');
  expect(handle.state().activeExecution?.id).toBe(prompt.executionId);
  const terminal = await eventDuring(handle, 'execution_terminal', () => commandAntigravityPeer(peer.directory, { action: 'exit', code: 0, abrupt: true }));
  expect(terminal).toMatchObject({ terminal: { outcome: 'lost' } });
  expect(handle.state().phase).toBe('unavailable');
});
it('explicit finite prompt override remains enforced', async () => {
  const { handle } = await setup(75);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await handle.prompt(prompt); await vi.advanceTimersByTimeAsync(76); vi.useRealTimers();
  expect(handle.state().phase).toBe('unavailable');
  expect(handle.state().activeExecution).toBeUndefined();
});
it('control requests retain their default transport deadline', async () => {
  const { handle } = await setup();
  const transport = Reflect.get(handle, 'rpc') as AcpTransport;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const request = transport.request('synthetic/unanswered', {});
  await request.sent;
  const rejected = expect(request.result).rejects.toThrow('deadline exceeded');
  await vi.advanceTimersByTimeAsync(3001); vi.useRealTimers();
  await rejected;
  expect(transport.closed).toBe(true);
});
