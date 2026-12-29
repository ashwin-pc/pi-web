import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createAntigravityAdapter } from '../../examples/pi-web-harnesses/antigravity/index.js';

const enabled=process.env.PI_WEB_TEST_REAL_ANTIGRAVITY_MODELS==='1';
it.skipIf(!enabled)('real agy 1.5.14 advertises and acknowledges ACP model config without inference or existing accounts',async()=>{
 const command=process.env.PI_WEB_REAL_ANTIGRAVITY_COMMAND??join(homedir(),'.local/share/pi-antigravity-cli-test/bin/agy');
 expect(process.platform).toBe('darwin');expect(existsSync('/usr/bin/sandbox-exec')).toBe(true);
 const root=await realpath(await mkdtemp(join(tmpdir(),'real-ag-models-')));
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
 await writeFile(wrapper,`#!/bin/sh\nexec /usr/bin/env -i PATH=/usr/bin:/bin HOME=${quote(paths.home!)} AGY_CLI_DISABLE_AUTO_UPDATE=true TMPDIR=${quote(paths.tmp!)} XDG_CONFIG_HOME=${quote(paths.config!)} XDG_DATA_HOME=${quote(paths.data!)} XDG_CACHE_HOME=${quote(paths.cache!)} XDG_STATE_HOME=${quote(paths.state!)} GEMINI_API_KEY=synthetic-loopback-not-a-credential /usr/bin/sandbox-exec -f ${quote(policy)} ${quote(command)} "$@"\n`);await chmod(wrapper,0o700);
 const adapter=createAntigravityAdapter({command:wrapper,args:['acp','--stdio'],profileMode:'existing',geminiDir:paths.profile!,appDataDir:'probe-app',cliDirName:'probe-cli',logDir:paths.logs!,requestTimeoutMs:10000});
 let handle:Awaited<ReturnType<typeof adapter.create>>|undefined;
 try{
  expect(execFileSync(wrapper,['--version'],{encoding:'utf8',env:{PATH:'/usr/bin:/bin'}}).trim()).toBe('1.5.14');
  handle=await adapter.create({cwd:paths.workspace!});
  const before=handle.state();
  expect(before.approvalMode?.current).toBe('default');
  expect(before.approvalMode?.choices.map(c=>c.id)).toEqual(['default','accept-edits','plan']);
  for(const mode of ['accept-edits','plan','default']){
    await handle.setApprovalMode!(mode);
    expect(handle.state().approvalMode?.current).toBe(mode);
    expect(handle.state().model).toEqual(before.model);
    expect(handle.state().thinkingLevel).toBe(before.thinkingLevel);
  }
  await expect(handle.setApprovalMode!('not-advertised')).rejects.toThrow(/advertised/);
  const catalog=await handle.modelOperations!.list();
  if(process.env.PI_WEB_TEST_AG_METADATA_OUTPUT) await writeFile(process.env.PI_WEB_TEST_AG_METADATA_OUTPUT,JSON.stringify(catalog,null,2));
  expect(handle.state().capabilities.models).toBe(true);expect(catalog.models.length).toBeGreaterThan(1);
  const target=catalog.models.find(model=>model.id!==catalog.current?.id)!;
  const selected=await handle.modelOperations!.select({kind:'native',model:target.id});
  expect(selected.model?.id).toBe(target.id);expect(handle.modelOperations!.mutationState()).toBe('idle');
  const refreshed=await handle.modelOperations!.list();
  if(process.env.PI_WEB_TEST_AG_METADATA_OUTPUT) await writeFile(process.env.PI_WEB_TEST_AG_METADATA_OUTPUT,JSON.stringify({initial:catalog,afterModel:refreshed},null,2));
  const level=refreshed.thinkingLevels.find(level=>level!==refreshed.thinkingLevel);
  if(level){
    const thoughtSelected=await handle.modelOperations!.select({kind:'native',model:target.id,thinkingLevel:level});
    expect(thoughtSelected.thinkingLevel).toBe(level);
  }
  await expect(handle.modelOperations!.select({kind:'native',model:'synthetic-not-advertised'})).rejects.toThrow(/advertised/);
  expect(handle.state().model?.id).toBe(target.id);expect(await handle.messages()).toEqual([]);
  expect(requests).toEqual([]);expect(JSON.parse(await readFile(settingsPath,'utf8'))).toEqual(settings);
 }finally{await handle?.dispose();await new Promise<void>(resolve=>loopback.close(()=>resolve()));await rm(root,{recursive:true,force:true});}
},30000);
