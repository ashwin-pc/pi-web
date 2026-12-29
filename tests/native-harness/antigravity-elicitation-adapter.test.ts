import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createAntigravityAdapter } from '../../examples/pi-web-harnesses/antigravity/index.js';
import type { SessionHandle } from '../../server/session/native/adapter.js';
import type { InteractionRequestDto, SessionServiceEvent } from '../../server/session/native/dto.js';
import {
  antigravityPeerPath,
  commandAntigravityPeer,
  readAntigravityPeerJournal,
  waitAntigravityPeerJournal,
  waitAntigravityPeerReady,
} from './fixtures/antigravityPeerControl.js';
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});
const schema = {
  type: 'object',
  properties: {
    q1: {
      type: 'string',
      title: 'Which fruit?',
      oneOf: [
        { const: '1', title: 'Apple' },
        { const: '2', title: 'Plum' },
      ],
    },
    q1_other: { type: 'string', title: 'Other' },
  },
  required: ['q1'],
};
async function setup(questionTimeoutMs?: number) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ag-elicitation-')));
  await mkdir(join(root, 'workspace'));
  let handle: SessionHandle | undefined;
  cleanup.push(async () => {
    await handle?.dispose();
    await rm(root, { recursive: true, force: true });
  });
  handle = await createAntigravityAdapter({
    command: process.execPath,
    args: [antigravityPeerPath, `--control-dir=${root}`, '--mode=controlHold', '--replay'],
    geminiDir: join(root, 'profile'),
    requestTimeoutMs: 3000,
    interactionTimeoutMs: 20,
    questionTimeoutMs,
  }).create({ cwd: join(root, 'workspace'), sessionId: 'web' });
  const peer = await waitAntigravityPeerReady(root),
    events: SessionServiceEvent[] = [];
  handle.subscribe((e) => events.push(e));
  await handle.prompt({ executionId: 'run', message: 'Ask', mode: 'prompt', attachments: [] });
  return { handle, peer, events };
}
async function ask(s: Awaited<ReturnType<typeof setup>>, id: string | number = 'question') {
  await commandAntigravityPeer(s.peer.directory, { action: 'requestForm', id, requestedSchema: schema });
  // command ACK follows the written frame; await its corresponding interaction locally.
  await expect.poll(() => s.handle.state().pendingInteractions.length).toBe(1);
  return s.handle.state().pendingInteractions[0]!;
}
function response(q: InteractionRequestDto) {
  return { id: q.id, sessionId: q.sessionId, answers: { [q.questions![0]!.id]: q.questions![0]!.options![1]!.id } };
}
it('does not witness a text-only replay when the native question has no transcript item', async () => {
  const s = await setup();
  const q = await ask(s);
  expect(s.handle.respondInteraction(response(q))).toBe(true);
  await waitAntigravityPeerJournal(s.peer.directory, (e) => e.event === 'form_response');
  await commandAntigravityPeer(s.peer.directory, {
    action: 'emitUpdate',
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Choice noted.' } },
  });
  await commandAntigravityPeer(s.peer.directory, { action: 'respondPrompt', stopReason: 'end_turn' });
  await expect.poll(() => s.handle.state().phase).toBe('idle');
  expect(s.handle.state().nativeSession.status).toBe('live-only');
  expect(s.handle.state().nativeSession.replayWitness).toBeUndefined();
});
it('advertises ACP forms and sends the full answer on the same RPC, never a new prompt or approval', async () => {
  const s = await setup();
  const init = (await readAntigravityPeerJournal(s.peer.directory)).find(
    (e) => e.event === 'frame_received' && (e.frame as { method?: string })?.method === 'initialize',
  )!;
  expect(init.frame).toMatchObject({ params: { clientCapabilities: { elicitation: { form: {} } } } });
  await commandAntigravityPeer(s.peer.directory, {
    action: 'emitUpdate',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'ask',
      name: 'ask_question',
      title: 'Run ask_question',
      status: 'pending',
    },
  });
  const q = await ask(s);
  expect(q.timeout).toBe(600000);
  expect(q.source).toBe('clarify');
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(s.handle.state().pendingInteractions).toHaveLength(1); // survives the independent 20 ms permission deadline
  expect(s.handle.respondInteraction({ ...response(q), sessionId: 'foreign' })).toBe(false);
  expect(s.handle.respondInteraction(response(q))).toBe(true);
  expect(s.handle.respondInteraction(response(q))).toBe(false);
  const received = await waitAntigravityPeerJournal(s.peer.directory, (e) => e.event === 'form_response');
  expect(received.frame).toMatchObject({ id: 'question', result: { action: 'accept', content: { q1: '2' } } });
  expect(s.handle.state().activeExecution?.id).toBe('run');
  await commandAntigravityPeer(s.peer.directory, {
    action: 'emitUpdate',
    update: { sessionUpdate: 'tool_call_update', toolCallId: 'ask', name: 'ask_question', status: 'in_progress' },
  });
  await commandAntigravityPeer(s.peer.directory, {
    action: 'emitUpdate',
    update: { sessionUpdate: 'tool_call_update', toolCallId: 'ask', name: 'ask_question', status: 'completed' },
  });
  await commandAntigravityPeer(s.peer.directory, { action: 'respondPrompt', stopReason: 'end_turn' });
  await expect.poll(() => s.handle.state().phase).toBe('idle');
  expect(s.events.filter((e) => e.type === 'execution_terminal')).toMatchObject([{ terminal: { outcome: 'succeeded' } }]);
  const methods = (await readAntigravityPeerJournal(s.peer.directory))
    .filter((e) => e.event === 'frame_received')
    .map((e) => (e.frame as { method?: string }).method);
  expect(methods.filter((m) => m === 'session/prompt')).toHaveLength(1);
});
it.each(['stop', 'terminal', 'dispose', 'expiry', 'disconnect'] as const)(
  'cancels unresolved forms on %s and rejects stale replies',
  async (how) => {
    const s = await setup(how === 'expiry' ? 30 : undefined),
      q = await ask(s, 7);
    if (how === 'stop') await s.handle.interrupt('run');
    if (how === 'terminal')
      await commandAntigravityPeer(s.peer.directory, { action: 'respondPrompt', stopReason: 'end_turn' });
    if (how === 'dispose') await s.handle.dispose();
    if (how === 'disconnect')
      await commandAntigravityPeer(s.peer.directory, { action: 'exit', code: 0, abrupt: true }).catch(() => {});
    await expect.poll(() => s.handle.state().pendingInteractions).toEqual([]);
    expect(s.handle.respondInteraction(response(q))).toBe(false);
    if (how !== 'dispose' && how !== 'disconnect') {
      const received = await waitAntigravityPeerJournal(s.peer.directory, (e) => e.event === 'form_response');
      expect(received.frame).toMatchObject({ id: 7, result: { action: 'cancel' } });
    }
  },
);
it('does not reopen a question after Stop while the native terminal is still pending', async () => {
  const s = await setup();
  await commandAntigravityPeer(s.peer.directory, { action: 'configure', values: { cancelBehavior: 'hold' } });
  const q = await ask(s, 'before-stop');
  await s.handle.interrupt('run');
  expect(s.handle.respondInteraction(response(q))).toBe(false);
  await commandAntigravityPeer(s.peer.directory, { action: 'requestForm', id: 'after-stop', requestedSchema: schema });
  const received = await waitAntigravityPeerJournal(
    s.peer.directory,
    (e) => e.event === 'form_response' && e.requestId === 'after-stop',
  );
  expect(received.frame).toMatchObject({ id: 'after-stop', result: { action: 'cancel' } });
  expect(s.handle.state().pendingInteractions).toEqual([]);
});
it('fails closed for foreign sessions and unsupported schemas without a pending question', async () => {
  const s = await setup();
  await commandAntigravityPeer(s.peer.directory, {
    action: 'requestForm',
    id: 'foreign',
    sessionId: 'foreign',
    requestedSchema: schema,
  });
  expect((await waitAntigravityPeerJournal(s.peer.directory, (e) => e.event === 'form_response')).frame).toMatchObject({
    id: 'foreign',
    error: { code: -32602 },
  });
  expect(s.handle.state().pendingInteractions).toEqual([]);
});
