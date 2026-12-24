import {execFileSync} from 'node:child_process';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {realCodexFixture} from './real-codex-fixture.js';

it.skipIf(process.env.PI_WEB_TEST_REAL_CODEX !== '1')('real native 0.166 rewind preserves prefix across reopen and excludes discarded model context',async()=>{
 const command=process.env.PI_WEB_REAL_CODEX_COMMAND ?? join(homedir(),'.local/bin/codex');
 const fixture=await realCodexFixture(command);let handle;let reopened;
 try{
 expect(execFileSync(command,['--version'],{env:fixture.env,encoding:'utf8'}).trim()).toBe('codex-cli 0.166.0');
 handle=await fixture.adapter.create({cwd:fixture.work});const native=handle.state().nativeSession;
 for(const message of ['PREFIX_NATIVE_111','TARGET_NATIVE_222','LATER_NATIVE_333']){
 await handle.prompt({message,mode:'prompt',attachments:[],executionId:message});await expect.poll(()=>handle!.state().phase,{timeout:15000}).toBe('idle');
 }
 const target=(await handle.messages()).find(row=>row.text==='TARGET_NATIVE_222')!;
 expect(target.operationTargets?.edit).toEqual({sessionId:handle.state().sessionId,reference:target.id});
 await handle.rewind!(target.operationTargets!.edit!.reference);
 expect((await handle.messages()).filter(row=>row.role==='user').map(row=>row.text)).toEqual(['PREFIX_NATIVE_111']);
 await handle.dispose();reopened=await fixture.adapter.open({cwd:fixture.work,sessionId:handle.state().sessionId,nativeSession:native});
 expect(reopened.state().nativeSession.sessionId).toBe(native.sessionId);expect(reopened.state().phase).toBe('idle');
 const index=fixture.requests.length;await reopened.prompt({message:'CORRECTED_NATIVE_444',mode:'prompt',attachments:[],executionId:'corrected'});
 await expect.poll(()=>reopened!.state().phase,{timeout:15000}).toBe('idle');
 const input=JSON.stringify(fixture.requests[index]?.body.input);
 expect(input).toContain('PREFIX_NATIVE_111');expect(input).toContain('CORRECTED_NATIVE_444');expect(input).toContain('REAL_CODEX_TOOL_OUTPUT');
 expect(input).not.toContain('TARGET_NATIVE_222');expect(input).not.toContain('LATER_NATIVE_333');
 }finally{await handle?.dispose();await reopened?.dispose();await fixture.dispose();}
},30000);
