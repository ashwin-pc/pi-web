import {it,expect} from 'vitest';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCodexAdapter} from '../../examples/pi-web-harnesses/codex/index.js';
import {controlPeer,peerForThread,readObserved} from './fixtures/codex-peer-control.js';

it.each(['normal','unknown-head','bad-revert','legacy','wrong-id','no-reply','reject'] as const)('native 166 rewind %s is authoritative and never prompts',async mode=>{
 const root=await mkdtemp(join(tmpdir(),'piw-rewind-'));let h;let reopened;
 const adapter=createCodexAdapter({command:process.execPath,args:[join(import.meta.dirname,'fixtures/codex-0166-app-server-peer.mjs')],env:{PATH:'',HOME:root,TMPDIR:root,CODEX_HOME:join(root,'codex'),PI_WEB_CODEX_PEER_DIR:root,...(['bad-revert','wrong-id','no-reply','reject'].includes(mode)?{PI_WEB_CODEX_PEER_REVERT_MODE:mode==='bad-revert'?'wrong-prefix':mode}:{})},requestTimeoutMs:2000});
 try{
 h=await adapter.create({cwd:root});const native=h.state().nativeSession;const peer=await peerForThread(root,native.sessionId!);
 for(const text of ['prefix','target','later']){await h.prompt({message:text,mode:'prompt',attachments:[],executionId:text});await controlPeer(peer,{action:'complete',status:'completed'});await expect.poll(()=>h!.state().phase).toBe('idle');}
 const before=await h.messages();const target=before.find(x=>x.role==='user'&&x.text==='target')!;
 if(mode==='legacy'){await h.dispose();const file=join(root,'threads',native.sessionId+'.json');const t=JSON.parse(await readFile(file,'utf8'));t.historyMode='legacy';await writeFile(file,JSON.stringify(t));reopened=await adapter.open({cwd:root,sessionId:h.state().sessionId,nativeSession:native});expect(reopened.state().capabilities.operationSupport?.edit?.status).not.toBe('supported');await expect((reopened as typeof reopened & {rewind(id:string):Promise<void>}).rewind(target.id)).rejects.toThrow();return;}
 expect(target.operationTargets?.edit).toEqual({sessionId:h.state().sessionId,reference:target.id});
 expect(h.state().capabilities.operationSupport?.edit?.status).toBe('supported');
 await expect((h as typeof h & {rewind(id:string):Promise<void>}).rewind('not-a-message')).rejects.toThrow();
 if(mode==='unknown-head')await controlPeer(peer,{action:'appendUnknownTurn'});
 const rewind=h as typeof h & {rewind(id:string):Promise<void>};
 if(mode==='normal'){await rewind.rewind(target.id);expect((await h.messages()).filter(x=>x.role==='user').map(x=>x.text)).toEqual(['prefix']);expect(h.state().nativeSession.sessionId).toBe(native.sessionId);await h.dispose();reopened=await adapter.open({cwd:root,sessionId:h.state().sessionId,nativeSession:native});expect((await reopened.messages()).filter(x=>x.role==='user').map(x=>x.text)).toEqual(['prefix']);}
 else{await expect(rewind.rewind(target.id)).rejects.toThrow();expect(h.state().phase).toBe('unavailable');await expect(h.prompt({message:'must not submit',mode:'prompt',attachments:[],executionId:'blocked'})).rejects.toThrow();}
 const wire=await readObserved(peer);expect(wire.filter(x=>x.direction==='client'&&x.message.method==='turn/start')).toHaveLength(3);expect(wire.filter(x=>x.direction==='client'&&x.message.method==='thread/revert')).toHaveLength(mode==='unknown-head'?0:1);
 }finally{await h?.dispose();await reopened?.dispose();await rm(root,{recursive:true,force:true});}
});
