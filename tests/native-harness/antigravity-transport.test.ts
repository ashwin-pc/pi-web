import {mkdtemp,rm,realpath,readFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {afterEach,it,expect,vi} from 'vitest';
import { AcpError } from '../../examples/pi-web-harnesses/antigravity/protocol.js';
import {AcpTransport} from '../../examples/pi-web-harnesses/antigravity/transport.js';
import {nativeChildEnvironment} from '../../server/session/native/adapters/nativeEnvironment.js';
const cleanups:Array<()=>Promise<void>>=[];afterEach(async()=>{for(const c of cleanups.splice(0).reverse())await c();});
async function owned(script:string,onMessage:(v:unknown)=>void=()=>{},onClosed:()=>void=()=>{}){
 const root=await realpath(await mkdtemp(join(tmpdir(),'ag-transport-')));let close!:(e:Error)=>void;const closed=new Promise<Error>(resolve=>{close=resolve;});
 const transport=new AcpTransport({command:process.execPath,args:['-e',script],cwd:root,env:nativeChildEnvironment(process.env)},{message:onMessage,closed:error=>{close(error);onClosed();}},1000);
 cleanups.push(async()=>{await transport.dispose();await rm(root,{recursive:true,force:true});});return {transport,closed,root};
}
it('regression: throwing closed callback cannot escape fail or skip owned cleanup',async()=>{
  const {transport}=await owned('process.stdin.resume();',()=>{},()=>{throw new Error('synthetic closed callback failure');});
  const cleanup=vi.spyOn(transport,'dispose');
  try {expect(()=>transport.fail(new AcpError('synthetic failure'))).not.toThrow();expect(cleanup).toHaveBeenCalled();await transport.dispose();expect(transport.reaped).toBe(true);}
  finally {cleanup.mockRestore();await transport.dispose();}
});
it('throwing message callback tears down its owned process as a positive control',async()=>{
  const {transport,closed}=await owned(`process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'synthetic/update',params:{}})+'\\n');process.stdin.resume();`,()=>{throw new Error('synthetic message callback failure');});
  expect(await closed).toBeInstanceOf(Error);await transport.dispose();expect(transport.reaped).toBe(true);
});
it('decodes fragmented UTF8 and multiple NDJSON frames without conflating incoming id with pending outbound id',async()=>{
 const seen:unknown[]=[];const {transport}=await owned(`let b='';process.stdin.on('data',c=>{b+=c;const i=b.indexOf('\\n');if(i<0)return;const req=JSON.parse(b.slice(0,i));b='';if(req.method==='initialize'){const bytes=Buffer.from(JSON.stringify({jsonrpc:'2.0',id:req.id,method:'synthetic/request',params:{text:'雪'}})+'\\n'+JSON.stringify({jsonrpc:'2.0',id:req.id,result:{text:'雪'}})+'\\n');const split=bytes.indexOf(Buffer.from('雪'))+1;process.stdout.write(bytes.subarray(0,split));setTimeout(()=>process.stdout.write(bytes.subarray(split)),5);}});`,v=>seen.push(v));
 const pending=transport.request('initialize',{});await pending.sent;expect(await pending.result).toEqual({text:'雪'});expect(seen).toEqual([expect.objectContaining({method:'synthetic/request',id:1,params:{text:'雪'}})]);await transport.respond(1,{ok:true});await transport.dispose();expect(transport.reaped).toBe(true);
});
it.each([
 ['stdout noise',`process.stdout.write('native log\\n')`],
 ['batch',`process.stdout.write('[]\\n')`],
 ['malformed UTF8',`process.stdout.write(Buffer.from([0xff,10]))`],
 ['oversized unterminated buffer',`process.stdout.write('x'.repeat(262145))`],
 ['truncated EOF',`process.stdout.end('{"jsonrpc":"2.0"')`],
 ['exit',`process.exit(0)`],
])('fails closed on %s and reaps its guardian',async(_name,script)=>{const {transport,closed}=await owned(script);const pending=transport.request('initialize',{});void pending.sent.catch(()=>{});await expect(pending.result).rejects.toThrow();expect(await closed).toBeInstanceOf(Error);await transport.dispose();expect(transport.reaped).toBe(true);});
it('redacts native error messages entirely and never retries a rejected request',async()=>{
 const {transport}=await owned(`let b='',count=0;process.stdin.on('data',c=>{b+=c;for(;;){const i=b.indexOf('\\n');if(i<0)break;const r=JSON.parse(b.slice(0,i));b=b.slice(i+1);const response=r.method==='test/count'?{result:{initializeCount:count}}:{error:{code:-32000,message:'Bearer synthetic-private-secret stack private/path',data:{stack:'private'}}};if(r.method==='initialize')count++;process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,...response})+'\\n');}});`);
 const pending=transport.request('initialize',{});await pending.sent;await expect(pending.result).rejects.toThrow('authentication required');
 const barrier=transport.request('test/count',{});await barrier.sent;expect(await barrier.result).toEqual({initializeCount:1});
});
it('deadline is failure rather than fabricated terminal or resend',async()=>{
 let markReady=()=>{};const ready=new Promise<void>(resolve=>{markReady=resolve;});
 const {transport,closed,root}=await owned(`const fs=require('node:fs');let b='',requests=[];process.stdin.on('data',c=>{b+=c;for(;;){const i=b.indexOf('\\n');if(i<0)break;requests.push(JSON.parse(b.slice(0,i)).method);b=b.slice(i+1);fs.writeFileSync('requests.json',JSON.stringify(requests));}});process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'synthetic/ready',params:{}})+'\\n');`,()=>markReady());
 await ready;const pending=transport.request('session/prompt',{},30);await pending.sent;await expect(pending.result).rejects.toThrow(/deadline/);expect((await closed).message).toContain('deadline');await transport.dispose();expect(transport.reaped).toBe(true);
 expect(JSON.parse(await readFile(join(root,'requests.json'),'utf8'))).toEqual(['session/prompt']);
});
