import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {expect,it} from 'vitest';
import {startAntigravityHostApp} from './fixtures/antigravityHostApp.js';
import {realAntigravityLoopback,firstText,followupText,assistantText} from './fixtures/realAntigravityLoopback.js';

it.skipIf(process.env.PI_WEB_TEST_REAL_ANTIGRAVITY_RESTART!=='1')('real agy 1.5.14 restores completed text through an authenticated normal host restart with offline context continuation',async()=>{
 const fixture=await realAntigravityLoopback(process.env.PI_WEB_REAL_ANTIGRAVITY_COMMAND);
 let app:Awaited<ReturnType<typeof startAntigravityHostApp>>|undefined;
 const evidence:Record<string,unknown>={configuration:'Real agy, env -i, fake key, documented modelProvider + GOOGLE_GEMINI_BASE_URL; no explicit ACP authenticate; external network and personal-HOME reads denied; authenticated normal host, retired real server process.'};
 try{
  expect(fixture.version()).toBe('1.5.14');evidence.version=fixture.version();
  app=await startAntigravityHostApp(fixture.env);
  const created=await app.request('/api/state');expect(created.status).toBe(200);expect(created.body).toMatchObject({harnessId:'antigravity',isCreationDraft:true});
  const id=created.body.sessionId;
  const messages=async()=>(await app!.request(`/api/messages?sessionId=${id}`)).body.messages;
  const state=async()=>(await app!.request(`/api/state?sessionId=${id}`)).body;
  const binding=async()=>JSON.parse(await readFile(join(app!.root,'bindings.json'),'utf8')).bindings.find((b:{id:string})=>b.id===id);
  expect((await app.request('/api/prompt',{sessionId:id,message:firstText,clientMessageId:'real-ag-first',creationRevision:created.body.creationRevision})).status).toBe(200);
  await expect.poll(async()=>JSON.stringify(await messages()),{timeout:20000}).toContain(assistantText);
  await expect.poll(async()=>(await state()).isStreaming,{timeout:20000}).toBe(false);
  const before=await messages();expect(before.map((m:{role:string})=>m.role)).toEqual(['user','assistant']);
  expect(before[0].text).toBe(firstText);expect(before[1].text).toBe(assistantText);expect((await state()).activeExecution).toBeUndefined();
  const native=(await binding()).nativeSession;expect(native.status).toBe('resumable');expect(native.replayWitness).toMatch(/^v1:[a-f0-9]{64}$/);expect(native.sessionId).toBeTruthy();
  evidence.before={id,native,messages:before};const requestsBefore=fixture.requests.length;expect(requestsBefore).toBeGreaterThan(0);
  app=await app.restart(); // Existing helper waits for actual owned server close before relaunch.
  const opened=await app.request('/api/sessions/open',{sessionId:id});expect(opened.status,JSON.stringify(opened.body)).toBe(200);
  expect((await state()).sessionId).toBe(id);expect((await binding()).nativeSession).toEqual(native);
  const restored=await messages();const semantic=(m:{role:string;text?:string;content:Array<{type:string;text?:string}>})=>({role:m.role,text:m.text,content:m.content.map(p=>({type:p.type,text:p.text}))});expect(restored.map(semantic)).toEqual(before.map(semantic));
  expect(fixture.requests).toHaveLength(requestsBefore);evidence.restored={id,native:(await binding()).nativeSession,messages:restored,requestsBefore,requestsAfterLoad:fixture.requests.length};
  expect((await app.request('/api/prompt',{sessionId:id,message:followupText,clientMessageId:'real-ag-next'})).status).toBe(200);
  await expect.poll(()=>fixture.requests.some(r=>r.followup&&r.first&&r.assistant),{timeout:20000}).toBe(true);
  await expect.poll(async()=>(await state()).isStreaming,{timeout:20000}).toBe(false);
  const after=await messages();expect(after.map((m:{role:string})=>m.role)).toEqual(['user','assistant','user','assistant']);expect(after.at(-2).text).toBe(followupText);expect(after.at(-1).text).toBe(assistantText);expect(after.slice(0,before.length).map(semantic)).toEqual(before.map(semantic));
  const context=fixture.requests.find(r=>r.followup&&r.first&&r.assistant)!;expect(context).toMatchObject({firstCount:1,followupCount:1,assistantCount:1});
  expect((await binding()).nativeSession.sessionId).toBe(native.sessionId);expect((await binding()).nativeSession.replayWitness).toMatch(/^v1:[a-f0-9]{64}$/);expect((await binding()).nativeSession.replayWitness).not.toBe(native.replayWitness);
  evidence.followup={messages:after,native:(await binding()).nativeSession};evidence.requests=fixture.requests;
 }finally{
  evidence.requests=fixture.requests;
  try{if(process.env.PI_WEB_TEST_AG_RESTART_OUTPUT){const path=resolve(process.env.PI_WEB_TEST_AG_RESTART_OUTPUT);await mkdir(resolve(path,'..'),{recursive:true});await writeFile(path,JSON.stringify(evidence,null,2));}}
  finally{
   // Always close the endpoint; retain native files if server retirement fails.
   let retired=!app;try{await app?.stop();retired=true;}finally{await fixture.dispose({retainRoot:!retired});}
  }
 }
},90000);
