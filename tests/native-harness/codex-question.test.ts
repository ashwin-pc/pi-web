import { it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createCodexAdapter } from '../../examples/pi-web-harnesses/codex/index.js';
import { codexQuestions } from '../../examples/pi-web-harnesses/codex/questions.js';
import { acceptedTurn, controlPeer, peerForThread, waitObserved } from './fixtures/codex-peer-control.js';
const nativeQuestion = {
  id: 'native-q',
  header: 'Color',
  question: 'Choose a color',
  isOther: true,
  options: [{ label: 'Blue', description: 'Cool color' }],
};
const params = {
  threadId: 'thread',
  turnId: 'turn',
  itemId: 'question-item',
  isBlocking: true,
  questions: [nativeQuestion],
};
it('fails closed on secret, malformed, duplicate and unsupported question shapes', () => {
  for (const questions of [
    [{ ...nativeQuestion, isSecret: true }],
    [{ ...nativeQuestion, isSecret: 'false' }],
    [{ ...nativeQuestion, password: true }],
    [nativeQuestion, nativeQuestion],
    [{ ...nativeQuestion, options: [] }],
    [{ ...nativeQuestion, options: [{ label: 'Blue' }] }],
  ]) {
    expect(
      codexQuestions({ id: 1, method: 'item/tool/requestUserInput', params: { ...params, questions } }),
    ).toBeUndefined();
  }
  expect(
    codexQuestions({ id: 1, method: 'item/tool/requestUserInput', params: { ...params, isBlocking: undefined } }),
  ).toBeUndefined();
});

it('maps opaque local choices/custom/free text to exact native answers and rejects stale or foreign replies', async () => {
  const root = await mkdtemp(join(tmpdir(), 'piw-codex-question-'));
  const adapter = createCodexAdapter({
    command: process.execPath,
    args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')],
    env: { HOME: root, PATH: '', TMPDIR: root, CODEX_HOME: join(root, 'codex'), PI_WEB_CODEX_PEER_DIR: root },
  });
  const handle = await adapter.create({ cwd: root });
  try {
    await handle.prompt({ mode: 'prompt', executionId: 'question-turn', message: 'controlled only', attachments: [] });
    const peer = await peerForThread(root, (await handle.state()).nativeSession!.sessionId!);
    const ownership = await acceptedTurn(peer);
    const ask = async (id: number, questions = [nativeQuestion]) => {
      await controlPeer(peer, {
        action: 'emit',
        message: { id, method: 'item/tool/requestUserInput', params: { ...params, ...ownership, questions } },
      });
      for (let i = 0; i < 100; i++) {
        const request = (await handle.state()).pendingInteractions[0];
        if (request) return request;
        await delay(10);
      }
      throw new Error('No clarification form');
    };
    const request = await ask(9101);
    expect(request).toMatchObject({ source: 'clarify', kind: 'question', timeout: 600_000 });
    const q = request.questions![0];
    expect(q.id).not.toBe('native-q');
    expect(q.options![0].id).not.toBe('Blue');
    const response = { id: request.id, sessionId: request.sessionId, answers: { [q.id]: q.options![0].id } };
    expect(handle.respondInteraction!({ ...response, sessionId: 'foreign' })).toBe(false);
    expect(handle.respondInteraction!({ ...response, answers: { [q.id]: 'Blue' } })).toBe(false);
    expect(handle.respondInteraction!(response)).toBe(true);
    expect((await waitObserved(peer, (row) => row.direction === 'client' && row.message.id === 9101)).message).toEqual({
      id: 9101,
      result: { answers: { 'native-q': { answers: ['Blue'] } } },
    });
    expect(handle.respondInteraction!(response)).toBe(false);
    const custom = await ask(9102);
    expect(
      handle.respondInteraction!({
        id: custom.id,
        sessionId: custom.sessionId,
        answers: {},
        textAnswers: { [custom.questions![0].id]: 'Green' },
      }),
    ).toBe(true);
    expect(
      (await waitObserved(peer, (row) => row.direction === 'client' && row.message.id === 9102)).message.result,
    ).toEqual({ answers: { 'native-q': { answers: ['Green'] } } });
    const free = await ask(9103, [
      {
        id: 'native-text',
        header: 'Details',
        question: 'Provide details',
        isOther: false,
        options: null,
      } as unknown as typeof nativeQuestion,
    ]);
    expect(
      handle.respondInteraction!({
        id: free.id,
        sessionId: free.sessionId,
        answers: { [free.questions![0].id]: 'My details' },
      }),
    ).toBe(true);
    expect(
      (await waitObserved(peer, (row) => row.direction === 'client' && row.message.id === 9103)).message.result,
    ).toEqual({ answers: { 'native-text': { answers: ['My details'] } } });
    const cancel = await ask(9104);
    expect(handle.respondInteraction!({ id: cancel.id, sessionId: cancel.sessionId, cancelled: true })).toBe(true);
    expect(
      (await waitObserved(peer, (row) => row.direction === 'client' && row.message.id === 9104)).message,
    ).toHaveProperty('error');
    await waitObserved(
      peer,
      (row) =>
        row.direction === 'client' &&
        row.message.method === 'turn/interrupt' &&
        row.message.params.turnId === ownership.turnId,
    );
    expect((await handle.state()).pendingInteractions).toEqual([]);
  } finally {
    await handle.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
