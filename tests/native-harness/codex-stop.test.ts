import { it, expect, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCodexAdapter } from '../../examples/pi-web-harnesses/codex/index.js';
import { acceptedTurn, controlPeer, peerForThread, readObserved, waitObserved } from './fixtures/codex-peer-control.js';

for (const outcome of ['ack', 'reject', 'no-reply'] as const) it(`Stop settles every native control exactly once (${outcome} interrupt)`, async () => {
  const root = await mkdtemp(join(tmpdir(), 'piw-codex-stop-'));
  const handle = await createCodexAdapter({ command: process.execPath,
    args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')],
    env: { HOME: root, PATH: '', TMPDIR: root, CODEX_HOME: join(root, 'codex'), PI_WEB_CODEX_PEER_DIR: root,
      PI_WEB_CODEX_PEER_INTERRUPT: outcome },
  }).create({ cwd: root });
  const requests: ReturnType<typeof handle.state>['pendingInteractions'] = [];
  const resolved: Array<{ id: string; reason: string }> = [];
  let received!: () => void;
  const allReceived = new Promise<void>(resolve => { received = resolve; });
  const off = handle.subscribe(event => {
    if (event.type === 'interaction') { requests.push(event.request); if (requests.length === 3) received(); }
    if (event.type === 'interaction_resolved') resolved.push({ id: event.id, reason: event.reason });
  });
  try {
    await handle.prompt({ mode: 'prompt', executionId: 'stop-turn', message: 'controlled only', attachments: [] });
    const peer = await peerForThread(root, handle.state().nativeSession.sessionId!);
    const ownership = await acceptedTurn(peer);
    for (const [id, blocking] of [[9301, true], [9302, false]] as const) await controlPeer(peer, { action: 'emit', message: {
      id, method: 'item/tool/requestUserInput', params: { ...ownership, itemId: `q-${id}`, isBlocking: blocking,
        questions: [{ id: 'q', header: 'Details', question: 'Provide details' }] },
    } });
    await controlPeer(peer, { action: 'emit', message: { id: 9303, method: 'item/commandExecution/requestApproval',
      params: { ...ownership, itemId: 'approval', command: 'synthetic only', cwd: root } } });
    await allReceived;
    if (outcome === 'no-reply') {
      // Freeze only native RPC deadlines; fixture I/O/polling stays real.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const stopped = expect(handle.interrupt('stop-turn')).rejects.toMatchObject({ code: 'timeout', ambiguous: true });
      await waitObserved(peer, row => row.direction === 'client' && row.message.method === 'turn/interrupt');
      await vi.advanceTimersByTimeAsync(45_000);
      await stopped;
      vi.useRealTimers();
    } else if (outcome === 'reject') await expect(handle.interrupt('stop-turn')).rejects.toThrow('Synthetic interrupt rejected');
    else await handle.interrupt('stop-turn');
    // A protocol observation is the barrier, not a timer or native auto-completion.
    await waitObserved(peer, row => row.direction === 'client' && row.message.method === 'turn/interrupt');
    const rows = await readObserved(peer);
    for (const id of [9301, 9302, 9303]) {
      const replies = rows.filter(row => row.direction === 'client' && row.message.id === id);
      expect(replies).toHaveLength(1);
      if (id === 9303) expect(replies[0].message.result).toEqual({ decision: 'cancel' });
      else expect(replies[0].message.error).toEqual({ code: -32600, message: 'User input was cancelled; no answer supplied' });
    }
    expect(handle.state().pendingInteractions).toEqual([]);
    expect(resolved).toEqual(requests.map(request => ({ id: request.id, reason: 'cancelled' })));
    expect(handle.state().activeExecution?.id).toBe('stop-turn');
    await expect(handle.prompt({ mode: 'prompt', executionId: 'premature', message: 'do not queue or replay', attachments: [] })).rejects.toThrow('already active');
    if (outcome === 'no-reply') expect(handle.state().executionControl).toMatchObject({ status: 'unconfirmed', operation: 'interrupt', executionId: 'stop-turn' });
    else expect(handle.state().executionControl).toBeUndefined();
    for (const request of requests) expect(handle.respondInteraction({ id: request.id, sessionId: request.sessionId, cancelled: true })).toBe(false);
    await expect(handle.interrupt('wrong-execution')).rejects.toThrow();
    if (outcome !== 'reject') await expect(handle.interrupt('stop-turn')).rejects.toThrow('already requested');
    await controlPeer(peer, { action: 'emit', message: { id: 9304, method: 'item/tool/requestUserInput', params: {
      ...ownership, itemId: 'late', isBlocking: true, questions: [{ id: 'late', header: 'Late', question: 'Late?' }],
    } } });
    if (outcome === 'reject') {
      // The turn is still running: a fresh control must be answerable. The
      // earlier three were already settled; another Stop is user-initiated.
      await expect.poll(() => handle.state().pendingInteractions.length).toBe(1);
      const fresh = handle.state().pendingInteractions[0];
      const question = fresh.questions![0];
      expect(question.description).toBe('Late?');
      expect(handle.respondInteraction({ id: fresh.id, sessionId: fresh.sessionId, answers: { [question.id]: 'A deliberate answer' } })).toBe(true);
      const answer = await waitObserved(peer, row => row.direction === 'client' && row.message.id === 9304);
      expect(answer.message.result).toEqual({ answers: { late: { answers: ['A deliberate answer'] } } });
      expect((await readObserved(peer)).filter(row => row.message.method === 'turn/interrupt')).toHaveLength(1);
      await expect(handle.interrupt('stop-turn')).rejects.toThrow('Synthetic interrupt rejected');
      expect(handle.state().pendingInteractions).toEqual([]);
      expect(handle.state().executionControl).toBeUndefined();
    } else {
      expect((await waitObserved(peer, row => row.direction === 'client' && row.message.id === 9304)).message).toHaveProperty('error');
    }
    const terminal = new Promise<void>(resolve => {
      const unsubscribe = handle.subscribe(() => { if (!handle.state().activeExecution) { unsubscribe(); resolve(); } });
    });
    await controlPeer(peer, { action: 'complete', status: 'interrupted' });
    await terminal;
    expect(handle.state().executionControl).toBeUndefined();
    expect((await readObserved(peer)).filter(row => row.message.method === 'turn/interrupt')).toHaveLength(outcome === 'reject' ? 2 : 1);
    // Only a real, new user submission starts a follow-up; the stopped prompt is not replayed.
    await handle.prompt({ mode: 'prompt', executionId: 'follow-up', message: 'new user follow-up', attachments: [] });
    const finalRows = await readObserved(peer);
    const starts = finalRows.filter(row => row.direction === 'client' && row.message.method === 'turn/start');
    expect(starts).toHaveLength(2);
    expect(starts[1].message.params.input[0].text).toBe('new user follow-up');
    for (const id of [9301, 9302, 9303, 9304]) expect(finalRows.filter(row => row.direction === 'client' && row.message.id === id)).toHaveLength(1);
    expect(resolved).toHaveLength(outcome === 'reject' ? 4 : 3);
    for (const request of requests) expect(handle.respondInteraction({ id: request.id, sessionId: request.sessionId, cancelled: true })).toBe(false);
    await expect(handle.interrupt('stop-turn')).rejects.toThrow();
  } finally { vi.useRealTimers(); off(); await handle.dispose(); await rm(root, { recursive: true, force: true }); }
});
