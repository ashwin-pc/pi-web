import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rm, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, afterEach } from 'vitest';
import { chromium, expect as browserExpect } from '@playwright/test';
import { startAntigravityHostApp } from './fixtures/antigravityHostApp.js';
import { createAntigravityAdapter } from '../../examples/pi-web-harnesses/antigravity/index.js';
import { HarnessRegistry } from '../../server/session/harnessRegistry.js';
import { antigravityPeerPath, readAntigravityPeerJournal } from './fixtures/antigravityPeerControl.js';
import fixture from './fixtures/antigravity-completed-tools.json' with { type: 'json' };

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });
async function setup(fault = '', policy?: 'absent' | 'throws' | 'invalid') {
 const root = await realpath(await mkdtemp(join(tmpdir(), 'ag-lost-'))), cwd = join(root, 'work');
 const id = randomUUID(), sessionId = randomUUID(), file = join(root,'bindings.json'), geminiDir = join(root, 'gemini');
 await mkdir(cwd); cleanup.push(() => rm(root, {recursive:true,force:true}));
 const args = [antigravityPeerPath, `--control-dir=${root}`, '--list', '--replay', `--replay-fault=${fault}`];
 const registry = () => { const adapter = createAntigravityAdapter({command:process.execPath,args,geminiDir,profileMode:'existing',appDataDir:'ag',cliDirName:'cli',logDir:join(root,'log'),startupTimeoutMs:1200}); if(policy==='absent')delete adapter.canRecoverInterrupted; if(policy==='throws')adapter.canRecoverInterrupted=()=>{throw new Error('policy unavailable');}; if(policy==='invalid')adapter.canRecoverInterrupted=()=> 'yes' as unknown as boolean; const r = new HarnessRegistry([adapter],file);cleanup.push(()=>r.dispose());return r; };
 const logs=join(geminiDir,'ag','brain',sessionId,'.system_generated','logs');
 for(const dir of [geminiDir,join(geminiDir,'ag','cli'),logs,join(root,'log')]) await mkdir(dir,{recursive:true,mode:0o700});
 const firstMessage='Inspect the example',now=new Date().toISOString();
 const binding={id,harnessId:'antigravity',cwd,created:now,modified:now,draft:false,revision:0,admissions:{one:fault==='pending'?'pending':'accepted'},firstSubmissionId:'one',firstMessage,nativeSession:{harnessId:'antigravity',sessionId,persistence:'persistent',status:'unavailable'}};
 await writeFile(file,JSON.stringify({version:1,bindings:[binding]}));
 const tools=fixture.replay.filter(v=>v.sessionUpdate==='tool_call');
 const replay=[{sessionUpdate:'user_message_chunk',content:{type:'text',text:firstMessage}},...tools];
 await writeFile(join(root,`listed-${sessionId}.json`),JSON.stringify({sessionId,cwd:fault==='cwd'?root:cwd}));
 await writeFile(join(root,`replay-${sessionId}.json`),JSON.stringify(replay));
 const trace=[{type:'USER_INPUT',source:'USER_EXPLICIT',content:`<USER_REQUEST>\n${firstMessage}\n</USER_REQUEST>`},{type:'PLANNER_RESPONSE',source:'MODEL',tool_calls:tools.map(t=>({name:t.name,args:Object.fromEntries(Object.entries(t.args!).map(([k,v])=>[k,JSON.stringify(v)]))}))},...tools.map(()=>({type:'GENERIC',source:'MODEL',content:'Native result'}))].map((r,step_index)=>({...r,step_index,status:'DONE'}));
 if(fault==='missing-result')trace.pop();
 if(fault!=='no-trace') await writeFile(join(logs,'transcript.jsonl'),trace.map(r=>JSON.stringify(r)).join('\n'));
 const events=async()=> (await Promise.all((await readdir(join(root,'peers')).catch(()=>[])).map(pid=>readAntigravityPeerJournal(join(root,'peers',pid))))).flat().map(e=>e.event);
 const r=registry();await r.initialize();return {r,registry,id,sessionId,events,file,binding,tools,root,geminiDir,args};
}
it('explicitly reopens the bound interrupted native first turn, with no invented final response, approval or retry',async()=>{
 const {r,registry,id,sessionId,events,file,tools}=await setup();
 await expect(r.state(id)).rejects.toThrow(/live-only/);expect(await events()).toEqual([]);
 expect(await r.open(id)).toMatchObject({sessionId:id,isStreaming:false});
 const rows=await r.messages(id);expect(rows[0]).toMatchObject({role:'user',text:'Inspect the example'});
 expect(rows[1]).toMatchObject({role:'assistant',text:'',interrupted:true,toolCalls:tools.map(t=>({id:t.toolCallId,toolName:t.name,args:t.args}))});
 const record=JSON.parse(await readFile(file,'utf8')).bindings[0];expect(record.nativeSession).toMatchObject({sessionId,status:'resumable',replayWitness:expect.stringMatching(/^interrupted:v2:/)});
 await r.dispose();const next=registry();await next.initialize();await next.open(id);
 expect((await next.messages(id))[1]).toMatchObject({interrupted:true});
 expect((await events()).filter(e=>['session_new','prompt_received','permission_response','session_closed'].includes(e))).toEqual([]);
 await next.prompt(id,{message:'What did you find?',mode:'prompt',attachments:[],clientMessageId:'two'});
 await expect.poll(async()=> (await next.messages(id)).filter(m=>m.role==='user').map(m=>m.text)).toEqual(['Inspect the example','What did you find?']);
 // Local optimistic history does not prove the native process received the follow-up.
 await expect.poll(async()=> (await events()).filter(e=>e==='prompt_received')).toHaveLength(1);
 await expect.poll(async()=> JSON.parse(await readFile(file,'utf8')).bindings[0].nativeSession.replayWitness).toMatch(/^interrupted:v2:/);
 await next.dispose();const last=registry();await last.initialize();await last.open(id);expect((await last.messages(id))[1]).toMatchObject({interrupted:true});
});
it('opens the interrupted session from a saved mobile URL and only sends a new deliberate follow-up', async () => {
 const {r, id, file, events, root, geminiDir, args, sessionId}=await setup(); await r.dispose();
 const app=await startAntigravityHostApp({PI_WEB_NATIVE_BINDINGS_FILE:file,PI_WEB_ANTIGRAVITY_PROFILE_MODE:'existing',PI_WEB_ANTIGRAVITY_GEMINI_DIR:geminiDir,
  PI_WEB_ANTIGRAVITY_APP_DATA_DIR:'ag',PI_WEB_ANTIGRAVITY_CLI_DIR_NAME:'cli',PI_WEB_ANTIGRAVITY_LOG_DIR:join(root,'log'),
  PI_WEB_ANTIGRAVITY_ARGS:JSON.stringify([...args,'--model-options=ack','--approval-modes=ack'])}); cleanup.push(app.stop);
 const browser=await chromium.launch();cleanup.push(()=>browser.close());
 const page=await browser.newPage({extraHTTPHeaders:{'x-ag-fixture-user':'synthetic-owner','x-pi-web-test-client-intent':'playwright-test'},serviceWorkers:'block',isMobile:true,hasTouch:true,viewport:{width:390,height:844}});
 page.setDefaultTimeout(4000);
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(`${app.origin}/?sessionId=${id}`);
 const messages=page.locator('#messages');
 await browserExpect(messages).toContainText('Inspect the example');
 await browserExpect(messages).toContainText('Interrupted before a final reply');
 await browserExpect(messages).not.toContainText('live-only');
 await browserExpect(messages.locator('.toolCard')).toHaveCount(2);
 expect((await events()).filter(e=>['session_new','prompt_received','permission_response'].includes(e))).toEqual([]);
 await page.locator('#modelSettingsButton').click();
 const select=page.locator('#approvalModeSelect');await browserExpect(select).toHaveValue('default');
 await select.selectOption('plan');await expect.poll(async()=> (await app.request(`/api/state?sessionId=${id}`)).body.approvalMode.current).toBe('plan');
 await page.keyboard.press('Escape');
 await page.locator('#prompt').fill('Synthetic follow-up');await page.locator('#primaryButton').click();
 await browserExpect(messages).toContainText('Synthetic follow-up');
 await expect.poll(async()=> (await events()).filter(e=>e==='prompt_received').length).toBe(1);
 expect(JSON.parse(await readFile(file,'utf8')).bindings.find((b:{id:string})=>b.id===id).nativeSession.sessionId).toBe(sessionId);
 expect(new URL(page.url()).searchParams.get('sessionId')).toBe(id);expect(errors).toEqual([]);
}, 20000);
it.each(['changed','no-trace','missing-result','identity','pending','cwd','unsupported','partial','extra','foreign','request','rpc-error','hold'])('refuses %s without resubmission or replacement',async fault=>{
 const {r,id,file,binding,events}=await setup(fault);await expect(r.open(id)).rejects.toThrow();expect(JSON.parse(await readFile(file,'utf8')).bindings).toEqual([binding]);
 expect((await events()).filter(e=>['session_new','prompt_received','permission_response','session_closed'].includes(e))).toEqual([]);
});

it.each(['absent', 'throws', 'invalid'] as const)('fails closed with %s adapter recovery policy before starting a peer', async policy => {
 const {r,id,file,binding,events}=await setup('', policy);
 await expect(r.open(id)).rejects.toThrow(/live-only/);
 expect(await events()).toEqual([]);
 expect(JSON.parse(await readFile(file,'utf8')).bindings).toEqual([binding]);
});
