import { it, expect } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { antigravityPeerPath, commandAntigravityPeer, readAntigravityPeerJournal, waitAntigravityPeerJournal, waitAntigravityPeerReady } from './fixtures/antigravityPeerControl.js';

// The synthetic peer owns history. A host receipt is not itself a transcript.
for (const failure of ['none', 'partial', 'interrupted'] as const) it(`loads only verified ACP history after server retirement (${failure})`, async () => {
  let app = await startAntigravityHostApp({ PI_WEB_MOCK: '0', PI_WEB_HARNESSES: '["antigravity"]' }, undefined, { replay:true });
  try {
    const { sessionId, creationRevision } = (await app.request('/api/state')).body;
    const binding = async () => JSON.parse(await readFile(join(app.root,'bindings.json'),'utf8')).bindings.find((row:{id:string}) => row.id === sessionId);
    const history = async () => (await app.request(`/api/messages?sessionId=${sessionId}`)).body.messages.map((row:{text:string}) => row.text);
    const send = async (message:string, first = false) => {
      const result = await app.request('/api/prompt', {sessionId, message, clientMessageId:message, ...(first ? {creationRevision} : {})});
      expect(result.status).toBe(200);
    };
    const finish = async (directory:string, text:string) => {
      await waitAntigravityPeerJournal(directory,r=>r.event==='prompt_received');
      await commandAntigravityPeer(directory, { action:'emitUpdate', update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}} });
      await commandAntigravityPeer(directory,{action:'respondPrompt',stopReason:'end_turn'});
      await expect.poll(async () => (await app.request(`/api/state?sessionId=${sessionId}`)).body.isStreaming).toBe(false);
      await expect.poll(async () => (await binding()).nativeSession.replayWitness).toEqual(expect.any(String));
    };
    await send('alpha', true);
    const peer = await waitAntigravityPeerReady(app.peers);
    await finish(peer.directory,'prior answer');
    const before = await binding();
    expect(before.nativeSession.status).toBe('resumable');
    expect(JSON.stringify(before)).not.toContain('prior answer');
    if (failure === 'interrupted') {
      await send('unsettled');
      expect((await binding()).nativeSession.replayWitness).toBeUndefined();
    }
    const args = [antigravityPeerPath,`--control-dir=${app.peers}`,'--mode=controlHold','--replay',`--replay-fault=${failure}`];
    app = await app.restart({PI_WEB_ANTIGRAVITY_ARGS:JSON.stringify(args)});
    const opened = await app.request('/api/sessions/open',{sessionId});
    if (failure === 'interrupted') {
      expect(opened.status).toBe(501);
      expect(await readdir(join(app.peers,'peers'))).toEqual([String(peer.pid)]);
      return;
    }
    expect(opened.status).toBe(failure === 'none' ? 200 : 409);
    const loaded = await waitAntigravityPeerReady(app.peers,{excludePids:[peer.pid]});
    const journal = await readAntigravityPeerJournal(loaded.directory);
    expect(journal.filter(r=>r.event==='session_load')).toMatchObject([{sessionId:before.nativeSession.sessionId}]);
    expect(journal.filter(r=>r.event==='session_new' || r.event==='prompt_received')).toEqual([]);
    expect((await binding()).nativeSession).toEqual(before.nativeSession);
    if (failure === 'partial') {
      expect(opened.body.error).toMatch(/verify|verified/i);
      return;
    }
    expect(await history()).toEqual(['alpha','prior answer']);
    await send('beta');
    expect((await binding()).nativeSession.replayWitness).toBeUndefined();
    await finish(loaded.directory, 'second answer');
    expect(await history()).toEqual(['alpha','prior answer','beta','second answer']);
    const after = await binding();
    expect(after.nativeSession.sessionId).toBe(before.nativeSession.sessionId);
    expect(after.nativeSession.replayWitness).not.toBe(before.nativeSession.replayWitness);
  } finally { await app.stop(); }
}, 30_000);
