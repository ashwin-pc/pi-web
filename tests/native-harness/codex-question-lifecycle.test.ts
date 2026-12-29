import { it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createCodexAdapter } from '../../examples/pi-web-harnesses/codex/index.js';
import { acceptedTurn, controlPeer, peerForThread, readObserved, waitObserved } from './fixtures/codex-peer-control.js';

for (const scenario of [
  'secret',
  'malformed',
  'foreign',
  'stale',
  'timeout',
  'lost',
  'resolved',
  'stop',
  'nonblocking',
] as const)
  it(`fails closed for ${scenario} clarification`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'piw-codex-question-lifecycle-'));
    const adapter = createCodexAdapter({
      command: process.execPath,
      args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')],
      ...(scenario === 'timeout' ? { questionTimeoutMs: 100 } : {}),
      env: { HOME: root, PATH: '', TMPDIR: root, CODEX_HOME: join(root, 'codex'), PI_WEB_CODEX_PEER_DIR: root },
    });
    const handle = await adapter.create({ cwd: root });
    try {
      await handle.prompt({ mode: 'prompt', executionId: 'question-turn', message: 'controlled only', attachments: [] });
      const peer = await peerForThread(root, (await handle.state()).nativeSession!.sessionId!);
      const ownership = await acceptedTurn(peer);
      const native = {
        id: 9201,
        method: 'item/tool/requestUserInput',
        params: {
          ...ownership,
          itemId: 'question-item',
          isBlocking: scenario !== 'nonblocking',
          autoResolutionMs: 1,
          questions: [
            {
              id: 'native-q',
              header: 'Details',
              question: 'Provide details',
              ...(scenario === 'secret' ? { isSecret: true } : {}),
              ...(scenario === 'malformed' ? { unsupported: true } : {}),
            },
          ],
          ...(scenario === 'foreign' ? { threadId: 'foreign-thread' } : {}),
          ...(scenario === 'stale' ? { turnId: 'old-turn' } : {}),
        },
      };
      await controlPeer(peer, { action: 'emit', message: native });
      if (['secret', 'malformed', 'foreign', 'stale'].includes(scenario)) {
        expect(
          (await waitObserved(peer, (row) => row.direction === 'client' && row.message.id === 9201)).message,
        ).toHaveProperty('error');
        expect((await handle.state()).pendingInteractions).toEqual([]);
      } else {
        let request = (await handle.state()).pendingInteractions[0];
        for (let i = 0; !request && i < 100; i++) {
          await delay(5);
          request = (await handle.state()).pendingInteractions[0];
        }
        expect(request).toBeDefined();
        if (scenario === 'stop') {
          await handle.interrupt('question-turn');
          expect(handle.state().pendingInteractions).toEqual([]);
          expect(handle.state().activeExecution?.id).toBe('question-turn');
          await controlPeer(peer, { action: 'emit', message: { ...native, id: 9202 } });
          expect(
            (await waitObserved(peer, (row) => row.direction === 'client' && row.message.id === 9202)).message,
          ).toHaveProperty('error');
          expect((await readObserved(peer)).filter((row) => row.message.method === 'turn/interrupt')).toHaveLength(1);
        }
        if (scenario === 'nonblocking') {
          expect(handle.respondInteraction({ id: request.id, sessionId: request.sessionId, cancelled: true })).toBe(true);
          expect(
            (await waitObserved(peer, (row) => row.direction === 'client' && row.message.id === 9201)).message,
          ).toHaveProperty('error');
          expect((await readObserved(peer)).filter((row) => row.message.method === 'turn/interrupt')).toHaveLength(0);
        }
        if (scenario === 'lost') await controlPeer(peer, { action: 'exit' });
        if (scenario === 'resolved')
          await controlPeer(peer, {
            action: 'emit',
            message: { method: 'serverRequest/resolved', params: { threadId: ownership.threadId, requestId: 9201 } },
          });
        for (let i = 0; (await handle.state()).pendingInteractions.length && i < 100; i++) await delay(10);
        expect((await handle.state()).pendingInteractions).toEqual([]);
        expect(
          handle.respondInteraction!({
            id: request.id,
            sessionId: request.sessionId,
            answers: { [request.questions![0].id]: 'late' },
          }),
        ).toBe(false);
        if (scenario === 'timeout')
          expect(
            (await waitObserved(peer, (row) => row.direction === 'client' && row.message.id === 9201)).message,
          ).toHaveProperty('error');
      }
    } finally {
      await handle.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
