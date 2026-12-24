import {mkdtemp,mkdir,rm,realpath,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,it,expect} from 'vitest';
import {createAntigravityAdapter} from '../../examples/pi-web-harnesses/antigravity/index.js';
import type {SessionHandle,SessionAdapter} from '../../server/session/native/adapter.js';
import type {NativeSessionRefDto} from '../../server/session/native/dto.js';
import {antigravityPeerPath,readAntigravityPeerJournal,waitAntigravityPeerReady,commandAntigravityPeer} from './fixtures/antigravityPeerControl.js';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const c of cleanup.splice(0).reverse())await c();});
async function setup(extra:string[]=[]){
 const root=await realpath(await mkdtemp(join(tmpdir(),'ag-replay-')));await mkdir(join(root,'workspace'));
 const handles:SessionHandle[]=[];
 cleanup.push(async()=>{for(const h of handles)await h.dispose();await rm(root,{recursive:true,force:true});});
 const adapter=(args:string[]=[])=>createAntigravityAdapter({command:process.execPath,args:[antigravityPeerPath,`--control-dir=${root}`,'--replay',...extra,...args,'--emit-thought=true'],geminiDir:join(root,'profile'),startupTimeoutMs:1500,requestTimeoutMs:1500,promptTimeoutMs:3000});
 const initial=adapter();const handle=await initial.create({cwd:join(root,'workspace'),sessionId:'web-original'});handles.push(handle);
 const open=async(a:SessionAdapter,ref:NativeSessionRefDto)=>{const h=await a.open({cwd:join(root,'workspace'),sessionId:'web-original',nativeSession:ref});handles.push(h);return h;};
 return {root,adapter,initial,handle,open};
}
async function turn(h:SessionHandle,message='First synthetic question',executionId='turn-1'){
 const terminal=new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>{off();reject(new Error('terminal timeout'));},4000);const off=h.subscribe(e=>{if(e.type==='execution_terminal'){off();clearTimeout(timer);e.terminal.outcome==='succeeded'?resolve():reject(new Error(e.terminal.outcome));}});});
 const pending=h.prompt({message,executionId,mode:'prompt',attachments:[]});
 expect(h.state().nativeSession.replayWitness).toBeUndefined();
 await pending;await terminal;
}
it('restores two successful turns after disconnected restart and continues same native identity',async()=>{
 const s=await setup();await turn(s.handle);await turn(s.handle,'Second synthetic question','turn-2');
 const ref=s.handle.state().nativeSession;expect(ref.status).toBe('resumable');expect(ref.replayWitness).toMatch(/^v1:[0-9a-f]{64}$/);
 const before=await s.handle.messages();await s.handle.dispose();
 const restored=await s.open(s.adapter(),ref);expect(restored.state().nativeSession).toMatchObject(ref);expect(await restored.messages()).toMatchObject(before.map(m=>({role:m.role,text:m.text,parts:m.parts!.map(p=>({type:p.type,...('text'in p?{text:p.text}:{})}))})));
 await turn(restored,'Third synthetic question','turn-3');expect((await restored.messages()).map(m=>m.role)).toEqual(['user','assistant','user','assistant','user','assistant']);
 expect(restored.state().nativeSession.sessionId).toBe(ref.sessionId);expect(restored.state().nativeSession.replayWitness).not.toBe(ref.replayWitness);
});
it('accepts changed chunk boundaries without changing ordered thought/text content',async()=>{
 const s=await setup();await turn(s.handle);const ref=s.handle.state().nativeSession;await s.handle.dispose();const h=await s.open(s.adapter(['--replay-fault=rechunk']),ref);expect(h.state().nativeSession.replayWitness).toBe(ref.replayWitness);
});
it.each(['empty','partial','extra','changed','thought','unsupported','tool','reordered','foreign','identity','oversized','hold','rpc-error','request'])('fails closed on %s replay without new/prompt/close writes',async fault=>{
 const s=await setup();await turn(s.handle);const ref=s.handle.state().nativeSession;await s.handle.dispose();
 await expect(s.open(s.adapter([`--replay-fault=${fault}`]),ref)).rejects.toThrow();
 const all=await readdir(join(s.root,'peers'));const journals=await Promise.all(all.map(pid=>readAntigravityPeerJournal(join(s.root,'peers',pid))));const loaded=journals.find(j=>j.some(e=>e.event==='session_load'));expect(loaded).toBeDefined();
 expect(loaded!.filter(e=>['session_new','prompt_received','session_closed'].includes(e.event))).toEqual([]);
});
it('refuses no witness without launching and no advertised load without loading',async()=>{
 const s=await setup();await turn(s.handle);const ref=s.handle.state().nativeSession;await s.handle.dispose();const peers=await readdir(join(s.root,'peers'));
 await expect(s.open(s.adapter(),{...ref,replayWitness:undefined})).rejects.toThrow();expect(await readdir(join(s.root,'peers'))).toEqual(peers);
 await expect(s.open(s.adapter(['--load-support=false']),ref)).rejects.toThrow();
 for(const pid of await readdir(join(s.root,'peers')))expect((await readAntigravityPeerJournal(join(s.root,'peers',pid))).some(e=>e.event==='session_load')).toBe(false);
});
it('does not mint witness without advertised load support',async()=>{const s=await setup(['--load-support=false']);await turn(s.handle);expect(s.handle.state().nativeSession).toMatchObject({status:'live-only'});expect(s.handle.state().nativeSession.replayWitness).toBeUndefined();});
it('refuses simultaneous ownership before issuing load',async()=>{const s=await setup();await turn(s.handle);await expect(s.open(s.initial,s.handle.state().nativeSession)).rejects.toThrow(/ownership/i);});
it('clears witness immediately and never remints after cancellation even when native returns end_turn',async()=>{
 const s=await setup(['--mode=controlHold','--cancel-behavior=end_turn']);const peer=await waitAntigravityPeerReady(s.root);
 await s.handle.prompt({message:'One',executionId:'one',mode:'prompt',attachments:[]});await commandAntigravityPeer(peer.directory,{action:'emitUpdate',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'One answer'}}});await commandAntigravityPeer(peer.directory,{action:'respondPrompt'});
 await expect.poll(()=>s.handle.state().phase).toBe('idle');expect(s.handle.state().nativeSession.replayWitness).toBeDefined();
 await s.handle.prompt({message:'Two',executionId:'two',mode:'prompt',attachments:[]});expect(s.handle.state().nativeSession.replayWitness).toBeUndefined();await s.handle.interrupt('two');await expect.poll(()=>s.handle.state().phase).toBe('idle');expect(s.handle.state().nativeSession.replayWitness).toBeUndefined();
});

it('restores saved completed baseline after an abrupt disconnected peer restart',async()=>{
 const s=await setup();await turn(s.handle);const ref=s.handle.state().nativeSession;const peer=await waitAntigravityPeerReady(s.root);
 await commandAntigravityPeer(peer.directory,{action:'exit',code:0,abrupt:true});
 await expect.poll(()=>s.handle.state().phase).toBe('unavailable');expect(s.handle.state().nativeSession.replayWitness).toBeUndefined();await s.handle.dispose();
 const restored=await s.open(s.adapter(),ref);expect(restored.state().nativeSession.sessionId).toBe(ref.sessionId);await turn(restored,'Continuation after disconnected process','new-turn');
});
it.each(['cancelled','refusal','max_tokens','max_turn_requests'])('never remints after incomplete terminal %s and later successful turns',async stopReason=>{
 const s=await setup(['--mode=controlHold']);const peer=await waitAntigravityPeerReady(s.root);
 for(const [i,reason] of [stopReason,'end_turn'].entries()){
  await s.handle.prompt({message:'Question '+i,executionId:'turn-'+i,mode:'prompt',attachments:[]});
  await commandAntigravityPeer(peer.directory,{action:'emitUpdate',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Synthetic answer'}}});
  await commandAntigravityPeer(peer.directory,{action:'respondPrompt',stopReason:reason});
  await expect.poll(()=>s.handle.state().phase).toBe('idle');expect(s.handle.state().nativeSession.replayWitness).toBeUndefined();
 }
});
it.each([
 {sessionUpdate:'tool_call',toolCallId:'tool',title:'Synthetic read',status:'completed',rawInput:{path:'synthetic'},rawOutput:{data:'result'}},
 {sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Visible text',annotations:{unverified:'not equivalent'}}},
])('does not certify an unverified live update $sessionUpdate',async update=>{
 const s=await setup(['--mode=controlHold']);const peer=await waitAntigravityPeerReady(s.root);
 await s.handle.prompt({message:'Question',executionId:'turn',mode:'prompt',attachments:[]});
 await commandAntigravityPeer(peer.directory,{action:'emitUpdate',update});await commandAntigravityPeer(peer.directory,{action:'respondPrompt'});
 await expect.poll(()=>s.handle.state().phase).toBe('idle');expect(s.handle.state().nativeSession.replayWitness).toBeUndefined();
});
it('does not certify an empty successful assistant and preserves deferred descriptor',async()=>{
 const s=await setup(['--text=','--emit-thought=false']);await turn(s.handle);expect(s.handle.state().nativeSession.replayWitness).toBeUndefined();expect(s.initial.harness.capabilities.lifecycle?.coldOpen?.status).toBe('deferred');
});
it('binds witness to exact native identity and releases ownership after rejected replay',async()=>{
 const s=await setup();await turn(s.handle);const ref=s.handle.state().nativeSession;await s.handle.dispose();const adapter=s.adapter();
 await expect(s.open(adapter,{...ref,replayWitness:'v1:'+'0'.repeat(64)})).rejects.toThrow(/witness mismatch/);
 const h=await s.open(adapter,ref);expect(h.state().nativeSession.replayWitness).toBe(ref.replayWitness);
});
it('rejects malformed and foreign binding metadata before launching',async()=>{
 const s=await setup();await turn(s.handle);const ref=s.handle.state().nativeSession;await s.handle.dispose();const peers=await readdir(join(s.root,'peers'));
 for(const patch of [{harnessId:'foreign'},{persistence:'ephemeral' as const},{status:'live-only' as const},{sessionId:undefined},{replayWitness:'v2:'+'a'.repeat(64)},{replayWitness:'a'.repeat(129)}])await expect(s.open(s.adapter(),{...ref,...patch})).rejects.toThrow();
 expect(await readdir(join(s.root,'peers'))).toEqual(peers);
});
