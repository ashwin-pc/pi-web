import { afterEach, expect, it } from 'vitest';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAntigravityAdapter } from '../../examples/pi-web-harnesses/antigravity/index.js';
import { object } from '../../examples/pi-web-harnesses/antigravity/protocol.js';
import { modelCatalog } from '../../examples/pi-web-harnesses/antigravity/models.js';
import { antigravityPeerPath, waitAntigravityPeerReady, commandAntigravityPeer, readAntigravityPeerJournal } from './fixtures/antigravityPeerControl.js';
const cleanup: Array<() => Promise<void>>=[];
afterEach(async()=>{for(const stop of cleanup.splice(0).reverse())await stop();});
async function setup(mode?:string,thinking?:string){
 const root=await realpath(await mkdtemp(join(tmpdir(),'ag-models-')));await mkdir(join(root,'workspace'));
 const adapter=createAntigravityAdapter({command:process.execPath,args:[antigravityPeerPath,`--control-dir=${root}`,'--mode=controlHold',...(mode?[`--model-options=${mode}`]:[]),...(thinking?[`--thinking-options=${thinking}`]:[])],geminiDir:join(root,'profile'),requestTimeoutMs:500});
 const handle=await adapter.create({cwd:join(root,'workspace')});
 cleanup.push(async()=>{await handle.dispose();await rm(root,{recursive:true,force:true});});
 const peer=await waitAntigravityPeerReady(root);return {handle,peer};
}
it('uses authoritative thought levels, validates locally, refreshes after model ACK and sends selected value with prompt',async()=>{
 const {handle,peer}=await setup('ack');
 expect(handle.state()).toMatchObject({thinkingLevel:'high',thinkingLevels:['low','high'],capabilities:{thinkingLevel:true}});
 await expect(handle.modelOperations!.select({kind:'native',model:'synthetic-model-a',thinkingLevel:'invented'})).rejects.toThrow(/thinking/);
 await handle.modelOperations!.select({kind:'native',model:'synthetic-model-b',thinkingLevel:'low'});
 expect(await handle.modelOperations!.list()).toMatchObject({thinkingLevel:'low',thinkingLevels:['low','high']});
 expect(handle.state().model).toMatchObject({thinkingLevels:['low','high']});
 await handle.prompt({message:'hold',mode:'prompt',attachments:[],executionId:'thought-proof'});
 await expect.poll(async()=>(await readAntigravityPeerJournal(peer.directory)).find(row=>row.event==='prompt_received')).toMatchObject({model:'synthetic-model-b',thoughtLevel:'low'});
});
it.each(['none-on-b','reject'])('exposes actual model on partial model/thinking selection failure (%s)',async thinking=>{
 const {handle,peer}=await setup('ack',thinking);
 await expect(handle.modelOperations!.select({kind:'native',model:'synthetic-model-b',thinkingLevel:'low'})).rejects.toThrow(/thinking|Thinking|request rejected/);
 expect(handle.state().model?.id).toBe('synthetic-model-b');
 expect(handle.modelOperations!.mutationState()).toBe('idle');
 expect(handle.state().phase).toBe('idle');
 if(thinking==='none-on-b'){
   expect(handle.state()).toMatchObject({thinkingLevels:[],capabilities:{thinkingLevel:false}});
   expect((await readAntigravityPeerJournal(peer.directory)).filter(row=>object(object(row.frame)?.params)?.configId==='thought_level')).toHaveLength(0);
 }else expect(handle.state().thinkingLevel).toBe('high');
});
it('restores target-specific effort after a fresh handle model ACK, not against initial choices',async()=>{
 const {handle}=await setup('ack','medium-on-b');
 expect(handle.state().thinkingLevels).not.toContain('medium');
 const selected=await handle.modelOperations!.select({kind:'native',model:'synthetic-model-b',thinkingLevel:'medium'});
 expect(selected).toMatchObject({model:{id:'synthetic-model-b'},thinkingLevel:'medium'});
});
it('effort-only current-model selection does not resend model, but explicit model selection does',async()=>{
 const {handle,peer}=await setup('ack');
 await handle.modelOperations!.select({kind:'native',model:'synthetic-model-a',thinkingLevel:'low'});
 let requests=(await readAntigravityPeerJournal(peer.directory)).filter(row=>object(row.frame)?.method==='session/set_config_option');
 expect(requests.map(row=>object(object(row.frame)?.params)?.configId)).toEqual(['thought_level']);
 await handle.modelOperations!.select({kind:'native',model:'synthetic-model-a'});
 requests=(await readAntigravityPeerJournal(peer.directory)).filter(row=>object(row.frame)?.method==='session/set_config_option');
 expect(requests.map(row=>object(object(row.frame)?.params)?.configId)).toEqual(['thought_level','model']);
});
it('does not claim success if final thinking ACK switches the model',async()=>{
 const {handle}=await setup('ack','switch-model');
 await expect(handle.modelOperations!.select({kind:'native',model:'synthetic-model-b',thinkingLevel:'low'})).rejects.toThrow(/model/);
 expect(handle.state().model?.id).toBe('synthetic-model-a');
 expect(handle.state().phase).toBe('unavailable');
});
const modelOption=(currentValue='dynamic',options:unknown[]=[{value:'dynamic',name:'Dynamic model'}])=>[{id:'model',name:'Model',type:'select',currentValue,options}];
it('only enables advertised ACP models; selection ACK changes observed current without inference',async()=>{
 const {handle,peer}=await setup('ack');
 const other=await setup('ack');
 expect(handle.state().capabilities.models).toBe(true);
 expect((await handle.modelOperations!.list()).models.map(m=>m.id)).toEqual(['synthetic-model-a','synthetic-model-b']);
 const selected=await handle.modelOperations!.select({kind:'native',model:'synthetic-model-b'});
 expect(selected.model?.id).toBe('synthetic-model-b');expect(selected.pendingModel).toBeUndefined();
 expect(other.handle.state().model?.id).toBe('synthetic-model-a');
 const requests=(await readAntigravityPeerJournal(peer.directory)).filter(row=>row.event==='frame_received');
 expect(requests.filter(row=>object(row.frame)?.method==='session/set_config_option').map(row=>object(row.frame)?.params)).toEqual([{sessionId:selected.nativeSession.sessionId,configId:'model',value:'synthetic-model-b'}]);
 expect(requests.some(row=>object(row.frame)?.method==='session/prompt')).toBe(false);
});
it('rejects unadvertised selections locally and preserves observed model on native rejection',async()=>{
 const {handle,peer}=await setup('reject');
 await expect(handle.modelOperations!.select({kind:'native',model:'invented'})).rejects.toThrow(/advertised/);
 await expect(handle.modelOperations!.select({kind:'native',model:'synthetic-model-b'})).rejects.toThrow(/request rejected/);
 expect(handle.state().model?.id).toBe('synthetic-model-a');expect(handle.modelOperations!.mutationState()).toBe('idle');
 expect((await readAntigravityPeerJournal(peer.directory)).filter(row=>row.event==='frame_received'&&object(row.frame)?.method==='session/set_config_option')).toHaveLength(1);
});
it.each(['mismatch','empty-ack'])('does not claim selection success for an incoherent native ACK (%s)',async mode=>{
 const {handle}=await setup(mode);
 await expect(handle.modelOperations!.select({kind:'native',model:'synthetic-model-b'})).rejects.toThrow(/did not acknowledge/);
 expect(handle.state().model?.id).toBe('synthetic-model-a');
 expect(handle.state().phase).toBe('unavailable');
});
it('no catalog is disabled; configuration notifications can add, replace and remove a catalog',async()=>{
 const {handle,peer}=await setup();expect(handle.state().capabilities.models).toBe(false);
 expect(handle.state().capabilities.thinkingLevel).toBe(false);
 expect(handle.state().thinkingLevels).toEqual([]);
 await commandAntigravityPeer(peer.directory,{action:'emitUpdate',update:{sessionUpdate:'config_option_update',configOptions:modelOption()}});
 await expect.poll(()=>handle.state().capabilities.models).toBe(true);
 expect((await handle.modelOperations!.list()).models.map(m=>m.id)).toEqual(['dynamic']);
 await commandAntigravityPeer(peer.directory,{action:'emitUpdate',update:{sessionUpdate:'config_option_update',configOptions:[]}});
 await expect.poll(()=>handle.state().capabilities.models).toBe(false);
 expect((await handle.modelOperations!.list()).models).toEqual([]);
 await expect(handle.modelOperations!.select({kind:'native',model:'dynamic'})).rejects.toThrow(/advertised/);
});
it('uncertain update times out unavailable without changing observed model or retrying',async()=>{
 const {handle,peer}=await setup('hold');
 const request=handle.modelOperations!.select({kind:'native',model:'synthetic-model-b'});
 expect(handle.modelOperations!.mutationState()).toBe('pending');
 await expect(handle.prompt({message:'not admitted',mode:'prompt',attachments:[],executionId:'no-turn'})).rejects.toThrow(/active work/);
 await expect(request).rejects.toThrow(/deadline/);
 expect(handle.state().phase).toBe('unavailable');expect(handle.state().model?.id).toBe('synthetic-model-a');
 expect((await readAntigravityPeerJournal(peer.directory)).filter(row=>row.event==='frame_received'&&object(row.frame)?.method==='session/set_config_option')).toHaveLength(1);
});
it('model selection is blocked during a native prompt and malformed config updates fail closed',async()=>{
 const {handle,peer}=await setup('ack');
 await handle.prompt({message:'synthetic controlled hold',mode:'prompt',attachments:[],executionId:'active'});
 await expect(handle.modelOperations!.select({kind:'native',model:'synthetic-model-b'})).rejects.toThrow(/idle/);
 await commandAntigravityPeer(peer.directory,{action:'emitUpdate',update:{sessionUpdate:'config_option_update',configOptions:modelOption('a',[{value:'a'}])}});
 await expect.poll(()=>handle.state().phase).toBe('unavailable');
 expect(handle.state().model?.id).toBe('synthetic-model-a');
});
it('parses grouped select choices, keeps opaque values, and rejects malformed or duplicate catalogs',()=>{
 expect(modelCatalog(modelOption('opaque/value',[{group:'Group',options:[{value:'opaque/value',name:'Opaque'}]}]),'owner').models[0]).toMatchObject({id:'opaque/value',provider:'owner',name:'Opaque'});
 expect(modelCatalog([{id:'thought_level',type:'select',currentValue:'high',options:[]}],'owner').models).toEqual([]);
 expect(()=>modelCatalog([...modelOption(),...modelOption()],'owner')).toThrow(/Duplicate/);
 expect(()=>modelCatalog(modelOption('a',[{value:'a',name:'A'},{value:'a',name:'A'}]),'owner')).toThrow(/duplicate/);
 expect(()=>modelCatalog(modelOption('a',[{value:'a'}]),'owner')).toThrow(/model name/);
});
