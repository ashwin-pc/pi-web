import {createServer} from 'node:http';
import {chmod,mkdir,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';

export const firstText='SYNTHETIC_AG_HOST_FIRST retain the violet context.';
export const followupText='SYNTHETIC_AG_HOST_FOLLOWUP use the earlier violet context.';
export const assistantText='SYNTHETIC_AG_HOST_ASSISTANT_OK';
export interface LoopbackRequest {method:string;path:string;first:boolean;followup:boolean;assistant:boolean;firstCount:number;followupCount:number;assistantCount:number;roles:unknown[]}
/** Documented custom Gemini endpoint, not Google/provider impersonation. No real
 * credentials, external traffic, native profile inspection or ACP injection. */
export async function realAntigravityLoopback(command=join(homedir(),'.local/share/pi-antigravity-cli-test/bin/agy'),
 reply?:(request:Record<string,unknown>)=>Record<string,unknown>[]){
 if(process.platform!=='darwin')throw Error('Real Antigravity offline fixture requires macOS sandbox-exec');
 const root=await realpath(await mkdtemp(join(tmpdir(),'real-ag-host-')));
 const paths=Object.fromEntries(['home','workspace','profile','logs','config','data','cache','state','tmp'].map(n=>[n,join(root,n)]));
 try{for(const path of Object.values(paths))await mkdir(path,{mode:0o700});}
 catch(error){await rm(root,{recursive:true,force:true});throw error;}
 const requests:LoopbackRequest[]=[];
 const server=createServer(async(req,res)=>{
  const chunks:Buffer[]=[];let size=0;
  try{for await(const chunk of req){size+=chunk.length;if(size>2*1024*1024){res.writeHead(413);res.end();return;}chunks.push(chunk);}}
  catch{res.destroy();return;}
  const raw=Buffer.concat(chunks).toString('utf8');let body:Record<string,unknown>={};try{body=JSON.parse(raw);}catch{}
  requests.push({method:req.method??'',path:new URL(req.url??'/','http://127.0.0.1').pathname,first:raw.includes(firstText),followup:raw.includes(followupText),assistant:raw.includes(assistantText),firstCount:raw.split(firstText).length-1,followupCount:raw.split(followupText).length-1,assistantCount:raw.split(assistantText).length-1,roles:Array.isArray(body.contents)?body.contents.map(v=>v?.role):[]});
  if(req.method!=='POST'||!req.url?.includes(':streamGenerateContent')){res.writeHead(404);res.end();return;}
  const parts=reply?.(body)??[{text:assistantText}];
  const packet={candidates:[{index:0,content:{role:'model',parts},finishReason:'STOP'}],usageMetadata:{promptTokenCount:1,candidatesTokenCount:1,totalTokenCount:2},modelVersion:'synthetic-loopback'};
  const data=`data: ${JSON.stringify(packet)}\n\n`;res.writeHead(200,{'content-type':'text/event-stream','content-length':Buffer.byteLength(data)});res.end(data);
 });
 let disposed:Promise<void>|undefined;
 const dispose=(options:{retainRoot?:boolean}={})=>disposed??=(async()=>{if(server.listening)await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));if(!options.retainRoot)await rm(root,{recursive:true,force:true});})();
 try{
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const address=server.address();if(!address||typeof address==='string')throw Error('Missing loopback address');
 const cli=join(paths.profile!,'probe-app/probe-cli');await mkdir(cli,{recursive:true,mode:0o700});
 await writeFile(join(cli,'settings.json'),JSON.stringify({modelProvider:'gemini',model:'Gemini 3.1 Pro (Low)'}),{mode:0o600});
 const policy=join(root,'loopback.sb');await writeFile(policy,`(version 1)\n(allow default)\n(deny network*)\n(deny file-read* (subpath ${JSON.stringify(homedir())}))\n(allow file-read* (literal ${JSON.stringify(command)}))\n(allow network-outbound (remote ip "localhost:*"))\n(allow network-inbound (local ip "localhost:*"))\n`);
 const quote=(v:string)=>`'${v.replaceAll("'","'\\''")}'`;
 const wrapper=join(root,'isolated-agy');
 const env={PATH:'/usr/bin:/bin',HOME:paths.home!,TMPDIR:paths.tmp!,XDG_CONFIG_HOME:paths.config!,XDG_DATA_HOME:paths.data!,XDG_CACHE_HOME:paths.cache!,XDG_STATE_HOME:paths.state!,GEMINI_API_KEY:'synthetic-loopback-not-a-credential',GOOGLE_GEMINI_BASE_URL:`http://127.0.0.1:${address.port}`};
 await writeFile(wrapper,`#!/bin/sh\nexec /usr/bin/env -i ${Object.entries(env).map(([k,v])=>`${k}=${quote(v)}`).join(' ')} /usr/bin/sandbox-exec -f ${quote(policy)} ${quote(command)} "$@"\n`,{mode:0o700});await chmod(wrapper,0o700);
 return {root,requests,version:()=>execFileSync(wrapper,['--version'],{encoding:'utf8'}).trim(),env:{PI_WEB_HARNESSES:'["antigravity"]',PI_WEB_ANTIGRAVITY_COMMAND:wrapper,PI_WEB_ANTIGRAVITY_ARGS:'["acp","--stdio"]',PI_WEB_ANTIGRAVITY_PROFILE_MODE:'existing',PI_WEB_ANTIGRAVITY_GEMINI_DIR:paths.profile,PI_WEB_ANTIGRAVITY_APP_DATA_DIR:'probe-app',PI_WEB_ANTIGRAVITY_CLI_DIR_NAME:'probe-cli',PI_WEB_ANTIGRAVITY_LOG_DIR:paths.logs},
  dispose};
 }catch(error){await dispose();throw error;}
}
