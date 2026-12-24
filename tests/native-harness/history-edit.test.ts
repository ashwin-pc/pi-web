import { expect, it } from 'vitest';
import { join } from 'node:path';
import { editTargets, planEdit } from '../../server/session/historyEdit.js';
import type { SessionHandle } from '../../server/session/native/adapter.js';
import type { MessageDto } from '../../server/session/native/dto.js';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';

const config = { PI_WEB_MOCK: '0', PI_WEB_HARNESSES: JSON.stringify([join(import.meta.dirname, 'fixtures', 'external-harness.mjs')]) };

it('never interprets a malformed replacement as an ordinary prompt or a first submission', async () => {
  const app = await startAntigravityHostApp(config);
  try {
    const { sessionId, creationRevision } = (await app.request('/api/state')).body;
    const input = { sessionId, creationRevision, clientMessageId: 'bad', message: 'must not send' };
    const editTarget = { sessionId, reference: 'unknown' };
    expect((await app.request('/api/prompt', { ...input, editTarget })).status).toBe(400);
    for (const target of [undefined, null, 'x', { sessionId }, { ...editTarget, sessionId: 'foreign' }]) {
      expect((await app.request('/api/prompt/edit', { ...input, editTarget: target })).status).toBe(400);
    }
    expect((await app.request(`/api/state?sessionId=${sessionId}`)).body.isCreationDraft).toBe(true);
  } finally { await app.stop(); }
});

it('supports same-session correction without tree support; rejects stale or cross-session context and duplicate sends', async () => {
  let app = await startAntigravityHostApp(config);
  try {
    const { sessionId, creationRevision, capabilities } = (await app.request('/api/state')).body;
    expect(capabilities.tree).toBe(false);
    const messages = async () => {
      const {messages, editTargets} = (await app.request(`/api/messages?sessionId=${sessionId}`)).body;
      return messages.map((row:{entryId:string; role:string; text:string}) => ({...row,editTarget:editTargets?.[row.entryId]})) as Array<{
        role: string; text: string; editTarget?: {sessionId:string;reference:string};
      }>;
    };
    const users = async () => (await messages()).filter(row => row.role === 'user').map(row => row.text);
    const send = async (message: string, first = false) => {
      expect((await app.request('/api/prompt', { sessionId, clientMessageId: message, message, ...(first ? { creationRevision } : {}) })).status).toBe(200);
    };
    await send('prefix', true); await send('old');
    const stale = (await messages())[2]!.editTarget;
    expect(stale).toEqual({ sessionId, reference: expect.any(String) });
    await send('later');
    const rows = await messages();
    expect(rows.filter(row => row.role === 'assistant').every(row => !row.editTarget)).toBe(true);
    const editTarget = rows[2]!.editTarget!;
    expect(editTarget).not.toEqual(stale);
    const request = { sessionId, message:'corrected', editTarget, clientMessageId: 'change' };
    const edit = (overrides = {}) => app.request('/api/prompt/edit', { ...request, ...overrides });
    const second = (await app.request('/api/sessions/new', { sessionId, harnessId: 'external-example', cwd: app.cwd })).body.sessionId;
    expect((await edit({ sessionId: second })).status).toBe(400);
    expect((await edit({ editTarget: stale })).status).toBe(409);
    expect((await edit({ editTarget: { ...editTarget, effect: 'branch' } })).status).toBe(409);
    expect((await edit({ message: ' /new' })).status).toBe(400);
    expect((await edit({ expectedExecutionId: 'not-a-queue-item' })).status).toBe(400);
    expect((await edit({ clientMessageId:'prefix' })).status).toBe(409); // not a receipt for this edit
    expect(await users()).toEqual(['prefix','old','later']);
    expect((await edit()).status).toBe(200);
    expect((await edit()).status).toBe(200); // exact same client id, must not append or rewind again
    expect((await edit({ message:'different correction' })).status).toBe(409);
    expect((await edit({ clientMessageId: 'stale-update' })).status).toBe(409);
    expect(await users()).toEqual(['prefix','corrected']);
    app = await app.restart();
    expect((await app.request('/api/sessions/open',{sessionId})).status).toBe(200);
    expect(await users()).toEqual(['prefix','corrected']);
    await send('followup');
    expect(await users()).toEqual(['prefix','corrected','followup']);
    const first = (await messages())[0]!.editTarget;
    expect((await edit({ editTarget:first, clientMessageId:'first-edit', message:'new-root' })).status).toBe(200);
    expect(await users()).toEqual(['new-root']);
    expect((await messages())[1]!.text).toBe('External response: new-root');
    const list = (await app.request('/api/sessions')).body.sessions;
    expect(list.find((row:{id:string}) => row.id === sessionId).firstMessage).toBe('new-root');
  } finally { await app.stop(); }
}, 30_000);

it('rejects a retained prefix with unchanged prose but altered tool results, even on driver-owned arrays', async () => {
  const target = { sessionId:'web', reference:'turn' };
  const result = { type:'text' as const, id:'result', text:'kept' };
  const rows: MessageDto[] = [
    { id:'prefix', role:'assistant', isError:false, status:'completed', text:'', parts:[
      { type:'toolCall', id:'tool', toolCallId:'call', toolName:'read', args:{}, status:'completed', result:{isError:false,parts:[result]} },
    ] },
    { id:'user', role:'user', status:'completed', text:'replace', parts:[{ type:'text', id:'input', text:'replace' }], operationTargets:{edit:target} },
  ];
  const handle = {
    sessionId:'web', harnessId:'example', messages:async () => rows,
    state:() => ({ phase:'idle', pendingInteractions:[], nativeSession:{sessionId:'native'}, capabilities:{operationSupport:{edit:{status:'supported'}}} }),
    async rewind() { rows.pop(); result.text = 'changed'; },
  } as unknown as SessionHandle;
  const guard = editTargets(handle, rows).get(rows[1]!)!;
  const plan = await planEdit(handle, guard);
  await expect(plan.apply()).rejects.toThrow(/prefix/);
});
