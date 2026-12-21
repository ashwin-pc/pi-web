import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { AcpTransport } from '../../examples/pi-web-harnesses/antigravity/transport.js';
import { captureLaunch } from '../../examples/pi-web-harnesses/antigravity/launch.js';

const enabled=process.env.PI_WEB_TEST_REAL_ANTIGRAVITY_REPLAY==='1';
it.skipIf(!enabled)('real agy 1.5.14 replays a persisted offline user turn after process restart without inference',async()=>{
 const command=process.env.PI_WEB_REAL_ANTIGRAVITY_COMMAND??join(homedir(),'.local/share/pi-antigravity-cli-test/bin/agy');
 expect(process.platform).toBe('darwin');expect(existsSync('/usr/bin/sandbox-exec')).toBe(true);
 expect(execFileSync(command,['--version'],{encoding:'utf8'}).trim()).toBe('1.5.14');
 const root=await realpath(await mkdtemp(join(tmpdir(),'real-ag-replay-')));
 const paths=Object.fromEntries(['home','workspace','profile','logs','config','data','cache','state','tmp'].map(name=>[name,join(root,name)]));
 for(const path of Object.values(paths))await mkdir(path,{mode:0o700});
 const requests:Array<{method:string;path:string}>=[];
 const loopback=createServer((req,res)=>{requests.push({method:req.method??'',path:req.url??''});res.writeHead(403);res.end();});
 await new Promise<void>(resolve=>loopback.listen(0,'127.0.0.1',resolve));
 const address=loopback.address();if(!address||typeof address==='string')throw new Error('Missing loopback address');
 const settings={modelProvider:'gemini',model:'Synthetic A',customModelsConfig:{customModels:{a:{modelName:`gemini-api://http://127.0.0.1:${address.port}/models/synthetic-a`,label:'Synthetic A'}}}};
 const app=join(paths.profile!,'probe-app'),cli=join(app,'probe-cli');await mkdir(cli,{recursive:true,mode:0o700});
 const settingsPath=join(cli,'settings.json');await writeFile(settingsPath,JSON.stringify(settings));
 const policy=join(root,'loopback.sb');
 const literal=(value:string)=>JSON.stringify(value);
 await writeFile(policy,`(version 1)\n(allow default)\n(deny network*)\n(deny file-read* (subpath ${literal(homedir())}))\n(allow file-read* (literal ${literal(command)}))\n(allow network-outbound (remote ip "localhost:*"))\n(allow network-inbound (local ip "localhost:*"))\n`);
 const quote=(value:string)=>`'${value.replaceAll("'", "'\\''")}'`;
 const wrapper=join(root,'isolated-agy');
 await writeFile(wrapper,`#!/bin/sh\nexec /usr/bin/env -i PATH=/usr/bin:/bin HOME=${quote(paths.home!)} TMPDIR=${quote(paths.tmp!)} XDG_CONFIG_HOME=${quote(paths.config!)} XDG_DATA_HOME=${quote(paths.data!)} XDG_CACHE_HOME=${quote(paths.cache!)} XDG_STATE_HOME=${quote(paths.state!)} GEMINI_API_KEY=synthetic-loopback-not-a-credential /usr/bin/sandbox-exec -f ${quote(policy)} ${quote(command)} "$@"\n`);await chmod(wrapper,0o700);
 const launch=captureLaunch({command:wrapper,args:['acp','--stdio'],profileMode:'existing',geminiDir:paths.profile!,appDataDir:'probe-app',cliDirName:'probe-cli',logDir:paths.logs!});
 const frames:import('../../examples/pi-web-harnesses/antigravity/protocol.js').Envelope[]=[];const evidence:Record<string,unknown>={};
 // Metadata can arrive after the request ACK; it is not transcript replay.
 const replayFrames=()=>frames.filter(frame=>{const update=(frame.params as {update?:{sessionUpdate?:string}}|undefined)?.update;return !['available_commands_update','usage_update','session_info_update','current_mode_update','config_option_update'].includes(update?.sessionUpdate??'');});
 let rpc:AcpTransport|undefined;
 const open=()=>{rpc=new AcpTransport(launch.prepare(paths.workspace!),{message:frame=>{frames.push(frame);if(frame.id!==undefined)void rpc!.respond(frame.id,undefined,{code:-32601,message:'Synthetic test client has no tools'});},closed:()=>{}},10000);return rpc;};
 const request=async(method:string,params:unknown)=>{const pending=rpc!.request(method,params);await pending.sent;return await pending.result;};
 try{
  open();evidence.initialize=await request('initialize',{protocolVersion:1,clientInfo:{name:'synthetic-replay-probe',version:'1'},clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false}});
  const created=await request('session/new',{cwd:paths.workspace!,mcpServers:[]}) as {sessionId:string};
  expect(typeof created.sessionId).toBe('string');evidence.created=created;
  try{evidence.prompt=await request('session/prompt',{sessionId:created.sessionId,prompt:[{type:'text',text:'Synthetic offline replay sentinel 8f08b6. Do not call any tools.'}]});}catch(error){evidence.promptError=String(error);}
  evidence.promptFrames=[...frames];await rpc!.dispose();frames.length=0;
  open();await request('initialize',{protocolVersion:1,clientInfo:{name:'synthetic-replay-probe',version:'1'},clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false}});
  try{evidence.load=await request('session/load',{sessionId:created.sessionId,cwd:paths.workspace!,mcpServers:[]});}catch(error){evidence.loadError=String(error);}
  evidence.loadFrames=[...frames];evidence.requests=requests;
  expect(evidence.promptError).toBe('AcpError: Antigravity request deadline exceeded');
  expect(evidence.loadError).toBeUndefined();
  expect(evidence.load).toMatchObject({sessionId:created.sessionId});
  expect(replayFrames()).toEqual([{jsonrpc:'2.0',method:'session/update',params:{sessionId:created.sessionId,update:{sessionUpdate:'user_message_chunk',content:{type:'text',text:'Synthetic offline replay sentinel 8f08b6. Do not call any tools.'}}}}]);
  // An ACK without content is not restoration: resume deliberately does not replay.
  await rpc!.dispose();frames.length=0;open();
  await request('initialize',{protocolVersion:1,clientInfo:{name:'synthetic-replay-probe',version:'1'},clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false}});
  evidence.resume=await request('session/resume',{sessionId:created.sessionId,cwd:paths.workspace!,mcpServers:[]});
  evidence.resumeFrames=[...frames];expect(replayFrames()).toEqual([]);
  // Installed 1.5.14 also ACKs a nonexistent ID with no history. This is an
  // upstream hazard regression, NOT permission for the host to accept that ACK.
  frames.length=0;
  evidence.missingLoad=await request('session/load',{sessionId:'00000000-0000-4000-8000-000000000000',cwd:paths.workspace!,mcpServers:[]});
  evidence.missingLoadFrames=[...frames];
  expect(evidence.missingLoad).toMatchObject({sessionId:'00000000-0000-4000-8000-000000000000'});
  expect(replayFrames()).toEqual([]);
  // No external inference is possible: only this rejecting loopback server is reachable.
  expect(requests).toEqual([]);
  expect(JSON.parse(await readFile(settingsPath,'utf8'))).toEqual(settings);
  if(process.env.PI_WEB_TEST_AG_REPLAY_OUTPUT)await writeFile(process.env.PI_WEB_TEST_AG_REPLAY_OUTPUT,JSON.stringify(evidence,null,2));
 }finally{await rpc?.dispose();await new Promise<void>(resolve=>loopback.close(()=>resolve()));await rm(root,{recursive:true,force:true});}
},45000);
