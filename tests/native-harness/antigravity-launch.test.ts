import {mkdtemp,mkdir,rm,realpath,symlink,stat,chmod,writeFile,readFile,readdir,unlink} from 'node:fs/promises';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {it,expect,vi} from 'vitest';
import {captureLaunch} from '../../examples/pi-web-harnesses/antigravity/launch.js';
it('regression: unclaimed existing profile root is refused without changing mode or sentinel',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'ag-unclaimed-')));
  const unrelated=join(root,'unrelated-owned-directory');const cwd=join(root,'workspace');
  await mkdir(unrelated);await chmod(unrelated,0o755);await mkdir(cwd);
  const sentinel=join(unrelated,'sentinel.txt');await writeFile(sentinel,'synthetic untouched sentinel');
  try {
    let refused=false;
    try {captureLaunch({command:process.execPath,geminiDir:unrelated}).prepare(cwd);}catch {refused=true;}
    expect({refused,mode:(await stat(unrelated)).mode&0o777,sentinel:await readFile(sentinel,'utf8')}).toEqual({refused:true,mode:0o755,sentinel:'synthetic untouched sentinel'});
  }finally {await rm(root,{recursive:true,force:true});}
});
it('reuses only a private claimed root and never repairs incorrect ownership modes',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'ag-claimed-')));const cwd=join(root,'workspace');const profile=join(root,'profile');await mkdir(cwd);
  try {
    const launch=captureLaunch({command:process.execPath,geminiDir:profile});launch.prepare(cwd);launch.prepare(cwd);
    const claim=join(profile,'.pi-web-antigravity-owner');expect(await readFile(claim,'utf8')).toBe('pi-web-antigravity-profile-v1\n');expect((await stat(claim)).mode&0o777).toBe(0o600);
    await chmod(profile,0o755);expect(()=>launch.prepare(cwd)).toThrow(/private directory/);expect((await stat(profile)).mode&0o777).toBe(0o755);
    await chmod(profile,0o700);const app=join(profile,'pi-web');await chmod(app,0o755);expect(()=>launch.prepare(cwd)).toThrow(/private directory/);expect((await stat(app)).mode&0o777).toBe(0o755);await chmod(app,0o700);
    const before=await readdir(join(app,'cli'));await writeFile(claim,'invalid owner marker');expect(()=>launch.prepare(cwd)).toThrow(/claim|marker/);expect(await readdir(join(app,'cli'))).toEqual(before);
    await unlink(claim);const sentinel=join(root,'sentinel');await writeFile(sentinel,'untouched');await symlink(sentinel,claim);expect(()=>launch.prepare(cwd)).toThrow(/claim/);expect(await readFile(sentinel,'utf8')).toBe('untouched');
  }finally{await rm(root,{recursive:true,force:true});}
});
it('rejects synthetic home and its ancestors before profile mutation',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'ag-fake-home-')));const home=join(root,'home');await mkdir(home);
  vi.stubEnv('HOME',home);
  try {expect(()=>captureLaunch({geminiDir:home})).toThrow(/home/);expect(()=>captureLaunch({geminiDir:root})).toThrow(/ancestor/);expect(await readdir(home)).toEqual([]);}
  finally{vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});}
});
it('rejects conflicting managed flags and unsafe relative paths without spawning',()=>{for(const args of [['acp','--gemini-dir=/escape'],['--disable-telemetry=false'],['--log-file','x']])expect(()=>captureLaunch({args})).toThrow();for(const appDataDir of ['..','a/b','/absolute','a\\b',''])expect(()=>captureLaunch({appDataDir})).toThrow();});
it('prepares owned profile roots once, rejects symlinks, separates host token and creates private unique logs',async()=>{const root=await realpath(await mkdtemp(join(tmpdir(),'ag-launch-')));try{const cwd=join(root,'workspace');await mkdir(cwd);const launch=captureLaunch({command:process.execPath,geminiDir:join(root,'profile')});const first=launch.prepare(cwd);const second=launch.prepare(cwd);expect(first.args).toContain('--include-default-customizations=false');expect(first.args).toContain('--disable-telemetry=true');expect(Object.keys(first.env).some(k=>k.toUpperCase()==='PI_WEB_TOKEN')).toBe(false);const log=first.args.find(a=>a.startsWith('--log-file='))!.slice(11);expect((await stat(log)).mode&0o777).toBe(0o600);expect(second.args.find(a=>a.startsWith('--log-file='))).not.toBe(`--log-file=${log}`);await symlink(join(root,'profile'),join(root,'linked'));expect(()=>captureLaunch({geminiDir:join(root,'linked')}).prepare(cwd)).toThrow(/symlink/);}finally{await rm(root,{recursive:true,force:true});}});
