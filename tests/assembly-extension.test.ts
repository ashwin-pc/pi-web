import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, truncate, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { findArtifactFile } from "../server/shared/artifacts.js";
import { deriveAssembly, parseAssembly } from "../examples/pi-web-extensions/3d-modeling/assembly.js";
import { stlContribution } from "../examples/pi-web-extensions/3d-modeling/stl.js";
const manifest = () => ({ format: "pi-assembly", version: 1, units: "mm", upAxis: "z", parts: [{id:"base",name:"Base",src:"parts/base.stl",color:"#abc123",explode:[0,0,20]}] });
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d,{recursive:true,force:true}))); });
async function fixture() {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(),"assembly-test-"))); dirs.push(cwd);
  const folder = path.join(cwd,".pi/web/artifacts/model"); await mkdir(path.join(folder,"parts"),{recursive:true});
  const source = path.join(folder,"jig.assembly.json"), destination = path.join(cwd,"payload");
  const stl = Buffer.alloc(134); stl.writeUInt32LE(1,80); [0,0,0,1,0,0,0,1,0].forEach((n,i)=>stl.writeFloatLE(n,96+i*4));
  await writeFile(path.join(folder,"parts/base.stl"),stl); await writeFile(source,JSON.stringify(manifest()));
  return {cwd,folder,source,destination,stl};
}
describe("assembly preview information", () => {
  it("uses manifest-aware help without changing ordinary STL guidance", async () => {
    const event = { context: { path: "model", name: "Synthetic model" } };
    const assembly = (await stlContribution(() => "", true).render(event)).html;
    const stl = (await stlContribution(() => "").render(event)).html;
    expect(assembly).toContain("Units and up axis come from the assembly manifest.");
    expect(assembly).toContain("The initial up axis is declared by the assembly manifest.");
    expect(assembly).not.toContain("STL has no encoded units.");
    expect(assembly).not.toContain("STL has no up-axis metadata.");
    expect(assembly).not.toContain("Generation can use up to 1.5 GiB temporary disk");
    expect(stl).toContain("STL has no encoded units.");
    expect(stl).toContain("STL has no up-axis metadata.");
    expect(stl).toContain("Generation can use up to 1.5 GiB temporary disk");
  });
});
describe("assembly schema and source authority",()=>{
  it("accepts core-selected workspace/root aliases with canonical containment", async () => {
    const f = await fixture();
    const alias = path.join(f.cwd, "workspace-alias");
    await symlink(f.cwd, alias, "dir");
    const source = findArtifactFile([alias], "model/jig.assembly.json")!;
    expect(source).toBe(path.resolve(alias, ".pi/web/artifacts/model/jig.assembly.json"));
    expect(source).not.toBe(await realpath(source));
    await deriveAssembly(alias, source, f.destination, new AbortController().signal);
    expect((await readFile(f.destination)).length).toBeGreaterThan(f.stl.length);
    await rm(f.destination);
    const rootAlias = path.join(f.cwd, "artifact-root-alias");
    await mkdir(path.join(rootAlias, ".pi/web"), { recursive: true });
    await symlink(path.join(f.cwd, ".pi/web/artifacts"), path.join(rootAlias, ".pi/web/artifacts"), "dir");
    const rootSource = findArtifactFile([rootAlias], "model/jig.assembly.json")!;
    await deriveAssembly(rootAlias, rootSource, f.destination, new AbortController().signal);
    const outside = await fixture();
    await expect(deriveAssembly(alias, outside.source, path.join(f.cwd, "escape"), new AbortController().signal)).rejects.toThrow("outside");
    const escaped = path.join(f.folder, "escaped.assembly.json");
    await symlink(outside.source, escaped);
    expect(findArtifactFile([alias], "model/escaped.assembly.json")).toBeUndefined();
    await expect(deriveAssembly(alias, escaped, path.join(f.cwd, "escape"), new AbortController().signal)).rejects.toThrow("outside");
    await rm(path.join(f.folder, "parts/base.stl"));
    await symlink(path.join(outside.folder, "parts/base.stl"), path.join(f.folder, "parts/base.stl"));
    await expect(deriveAssembly(alias, source, path.join(f.cwd, "escape"), new AbortController().signal)).rejects.toThrow("Symlink assembly part");
  });
  it("surfaces safe validation hints but hides unexpected filesystem paths", async () => {
    const f = await fixture();
    const deriveError = async () => {
      await rm(f.destination, { force: true });
      await stlContribution(() => f.cwd, true).derive({ path: "ignored" }, { source: f.source, destination: f.destination, signal: new AbortController().signal });
      const bytes = await readFile(f.destination);
      const error = JSON.parse(bytes.subarray(4).toString()).error as string;
      expect(error).not.toContain(f.cwd);
      return error;
    };
    for (const [part, hint] of [
      [{ color: "red" }, "Part color must be #rrggbb"],
      [{ interval: [1, 0] }, "Invalid explosion stage"],
      [{ group: "missing" }, "Missing explosion group"],
    ] as const) {
      await writeFile(f.source, JSON.stringify({ ...manifest(), parts: [{ ...manifest().parts[0], ...part }] }));
      expect(await deriveError()).toContain(hint);
    }
    await writeFile(f.source, '{"private-host-path": "' + f.cwd);
    expect(await deriveError()).toBe("Invalid assembly JSON. Check JSON syntax (quoted keys, commas and brackets).");
    await writeFile(f.source, JSON.stringify(manifest()));
    const part = path.join(f.folder, "parts/base.stl");
    await truncate(part, 128 * 1048576 + 1);
    expect(await deriveError()).toContain("Invalid or oversized assembly part: base");
    await rm(part); await symlink(f.source, part);
    expect(await deriveError()).toContain("Symlink assembly part is not allowed: base");
    await rm(f.source);
    expect(await deriveError()).toContain("Assembly validation failed.");
    expect(await deriveError()).not.toContain("ENOENT");
  });
  it("validates defaults, unit quaternion and strict explicit part list",()=>{
    expect(parseAssembly(manifest()).parts[0].assembled).toEqual({translation:[0,0,0],rotation:[0,0,0,1]});
    for (const change of [{version:2},{units:"feet"},{parts:[]},{resources:[]},{parts:Array(65).fill(manifest().parts[0])}]) expect(()=>parseAssembly({...manifest(),...change})).toThrow();
    for (const part of [{...manifest().parts[0],assembled:{rotation:[0,0,0,2]}},{...manifest().parts[0],explode:[0,Infinity,0]},{...manifest().parts[0],color:"red"}]) expect(()=>parseAssembly({...manifest(),parts:[part]})).toThrow();
  });
  it.each(["../secret.stl","a/../../secret.stl","/api/artifacts/a.stl","/api/session-artifacts/other/a.stl","https://example.org/a.stl","file:///a.stl","a\\b.stl","%2e%2e/a.stl","%252e%252e/a.stl","a//b.stl","a/./b.stl","a.stl?x=1"])("rejects path attack %s",src=>{
    expect(()=>parseAssembly({...manifest(),parts:[{...manifest().parts[0],src}]})).toThrow();
  });
  it("packages only listed local STLs and binds source to invoking cwd",async()=>{
    const f=await fixture(), other=await fixture();
    await expect(deriveAssembly(other.cwd,f.source,f.destination,new AbortController().signal)).rejects.toThrow("session");
    await deriveAssembly(f.cwd,f.source,f.destination,new AbortController().signal);
    const payload=await readFile(f.destination), length=payload.readUInt32LE();
    const metadata=JSON.parse(payload.subarray(4,4+length).toString());
    expect(metadata.parts[0].size).toBe(f.stl.length);expect(payload.subarray(4+length)).toEqual(f.stl);
  });
  it("rejects symlinks, missing parts, aggregate resource excess and cancellation",async()=>{
    const f=await fixture(), file=path.join(f.folder,"parts/base.stl");
    await rm(file); await symlink(f.source,file);
    await expect(deriveAssembly(f.cwd,f.source,f.destination,new AbortController().signal)).rejects.toThrow("Symlink");
    await rm(file);
    await expect(deriveAssembly(f.cwd,f.source,f.destination,new AbortController().signal)).rejects.toThrow("Missing assembly part: base");
    await writeFile(file,""); await truncate(file,128*1048576);
    await expect(deriveAssembly(f.cwd,f.source,f.destination,new AbortController().signal)).rejects.toThrow("aggregate");
    const controller=new AbortController();controller.abort();
    await expect(deriveAssembly(f.cwd,f.source,f.destination,controller.signal)).rejects.toThrow();
  });
  it.skipIf(process.platform === "win32")("rejects a FIFO before open and cancellation settles without any writer",async()=>{
    const f=await fixture(), file=path.join(f.folder,"parts/base.stl");
    await rm(file); await promisify(execFile)("mkfifo",[file]);
    const controller=new AbortController();
    const work=deriveAssembly(f.cwd,f.source,f.destination,controller.signal);
    // No FIFO writer is ever opened: the existing 1s test budget bounds a hung
    // open. Do not race the expected preflight error with a 25ms cancellation;
    // ordinary filesystem work can lose that race under full-suite contention.
    await expect(work).rejects.toThrow("regular file");
    controller.abort();
    await expect(deriveAssembly(f.cwd,f.source,f.destination,controller.signal)).rejects.toThrow();
  },1000);
  it("rejects a non-directory intermediate resource component",async()=>{
    const f=await fixture();
    await writeFile(f.source,JSON.stringify({...manifest(),parts:[{...manifest().parts[0],src:"parts/base.stl/nested.stl"}]}));
    await expect(deriveAssembly(f.cwd,f.source,f.destination,new AbortController().signal)).rejects.toThrow("ordinary directories");
  });
  it("reports missing part without leaking host paths through derived transport",async()=>{
    const f=await fixture();await rm(path.join(f.folder,"parts/base.stl"));
    await stlContribution(()=>f.cwd,true).derive({path:"/ignored"},{source:f.source,destination:f.destination,signal:new AbortController().signal});
    const bytes=await readFile(f.destination), text=bytes.subarray(4).toString();
    expect(text).toContain("Missing assembly part: base");expect(text).not.toContain(f.cwd);
  });
});
describe("hierarchical staged explosion", () => {
  const hierarchy = () => ({ ...manifest(), groups: [
    { id: "root", name: "Root", explode: [100,0,0], interval: [0,.5] },
    { id: "child", name: "Child", parent: "root", explode: [-100,40,0], interval: [.5,1] },
  ], parts: [{ ...manifest().parts[0], group: "child", interval: [.25,.75] }] });
  it("rejects cycles, missing references, duplicate IDs, invalid intervals and budgets", () => {
    const h = hierarchy();
    for (const groups of [
      [{...h.groups[0], parent:"child"},h.groups[1]],
      [{...h.groups[0], parent:"missing"}],
      [h.groups[0],h.groups[0]],
      [{...h.groups[0],id:"base"}],
      Array.from({length:65},(_,i)=>({...h.groups[0],id:`g${i}`})),
      Array.from({length:17},(_,i)=>({...h.groups[0],id:`g${i}`,...(i?{parent:`g${i-1}`}:{})})),
      [{...h.groups[0],explode:[Infinity,0,0]}],
      [{...h.groups[0],explode:[1000001,0,0]}],
    ]) expect(()=>parseAssembly({...h,groups})).toThrow();
    for (const interval of [[0,0],[.8,.2],[-1,.5],[0,1.1],[0,NaN]]) {
      expect(()=>parseAssembly({...h,groups:[{...h.groups[0],interval}],parts:[{...h.parts[0],group:"root"}]})).toThrow(/stage|transform/);
      expect(()=>parseAssembly({...h,parts:[{...h.parts[0],interval}]})).toThrow(/stage|transform/);
    }
    expect(()=>parseAssembly({...h,parts:[{...h.parts[0],group:"missing"}]})).toThrow("Missing");
    for (const field of ["name", "explode", "interval"]) for (const invalid of [undefined, null]) {
      expect(()=>parseAssembly({...h,groups:[{...h.groups[0],[field]:invalid}],parts:[{...h.parts[0],group:"root"}]})).toThrow();
    }
  });
  it("overlaps child and parent intervals without serial gating, including reverse scrub and bounds", async () => {
    const scope:any={}; vm.createContext(scope);
    vm.runInContext(await readFile(new URL("../examples/pi-web-extensions/3d-modeling/assembly-runtime.js",import.meta.url),"utf8"),scope);
    const h = hierarchy();
    h.groups[0].interval = [0,.65];
    h.groups[1].interval = [.35,1];
    const motion = scope.compileAssemblyMotion(parseAssembly(h)).get("base");
    // At 50%, both groups are moving: parent 10/13, child 3/13.
    const overlap = scope.assemblyOffset(motion.motion,.5);
    [700/13,120/13,10].forEach((value,k)=>expect(overlap[k]).toBeCloseTo(value));
    // Opposing equal-speed x contributions produce a plateau during the overlap.
    expect(motion.min).toEqual([0,0,0]);
    [700/13,40,20].forEach((value,k)=>expect(motion.max[k]).toBeCloseTo(value));
    const times = Array.from({length:101},(_,i)=>i/100);
    const forward = times.map(t=>scope.assemblyOffset(motion.motion,t));
    for (const i of [...times.keys()].reverse()) {
      const offset = scope.assemblyOffset(motion.motion,times[i]);
      expect(offset).toEqual(forward[i]);
      offset.forEach((value:number,k:number)=>{
        expect(value).toBeGreaterThanOrEqual(motion.min[k]-1e-10);
        expect(value).toBeLessThanOrEqual(motion.max[k]+1e-10);
      });
    }
    expect(forward[0]).toEqual([0,0,0]);
    expect(forward[100]).toEqual([0,40,20]);
  });
  it("shares deterministic cumulative world-axis evaluation and exact reversing-motion bounds", async () => {
    const scope:any={}; vm.createContext(scope);
    vm.runInContext(await readFile(new URL("../examples/pi-web-extensions/3d-modeling/assembly-runtime.js",import.meta.url),"utf8"),scope);
    const motion=scope.compileAssemblyMotion(parseAssembly(hierarchy())).get("base");
    expect(scope.assemblyOffset(motion.motion,0)).toEqual([0,0,0]);
    expect(scope.assemblyOffset(motion.motion,.25)).toEqual([50,0,0]);
    expect(scope.assemblyOffset(motion.motion,.5)).toEqual([100,0,10]);
    expect(scope.assemblyOffset(motion.motion,.75)).toEqual([50,20,20]);
    expect(scope.assemblyOffset(motion.motion,1)).toEqual([0,40,20]);
    expect(motion.min).toEqual([0,0,0]); expect(motion.max).toEqual([100,40,20]);
    for (const t of [1,.75,.5,.25,0]) for(let k=0;k<3;k++) {
      const v=scope.assemblyOffset(motion.motion,t)[k]; expect(v).toBeGreaterThanOrEqual(motion.min[k]); expect(v).toBeLessThanOrEqual(motion.max[k]);
    }
    const legacy=scope.compileAssemblyMotion(parseAssembly(manifest())).get("base");
    expect(scope.assemblyOffset(legacy.motion,.5)).toEqual([0,0,10]);
    expect(legacy.max).toEqual([0,0,20]);
  });
});
describe("assembly presentation controls", () => {
  it("keeps extracted playback, scrub, reverse and endpoints deterministic", () => {
    const nodes = new Map<string, any>();
    const node = (selector: string) => {
      if (!nodes.has(selector)) nodes.set(selector, { value: "0", closest: () => ({}) });
      return nodes.get(selector);
    };
    const frames = new Map<number, Function>(); let next = 0, ready = false, failed = false, renders = 0;
    const listeners = new Map<string, Function>();
    const scope: any = { document: { querySelector: node }, requestAnimationFrame: (fn: Function) => { frames.set(++next, fn); return next; }, cancelAnimationFrame: (id: number) => frames.delete(id), window: { addEventListener: (type: string, fn: Function) => listeners.set(type, fn) } };
    vm.runInNewContext(readFileSync(new URL("../examples/pi-web-extensions/3d-modeling/assembly-runtime.js", import.meta.url), "utf8"), scope);
    const controls = scope.bindAssemblyControls({ render: () => renders++, isReady: () => ready, isFailed: () => failed });
    const tick = (time: number) => { const [id, fn] = [...frames][0]; frames.delete(id); fn(time); };
    expect(frames.size).toBe(0);
    node("#assembly-play").onclick(); expect(frames.size).toBe(0);
    ready = true; node("#assembly-play").onclick(); tick(100); tick(200);
    expect(controls.progress).toBeCloseTo(.04);
    node("#assembly-reverse").onclick(); tick(300);
    expect(controls.progress).toBe(0); expect(frames.size).toBe(0);
    node("#assembly-progress").value = ".5"; node("#assembly-progress").oninput();
    expect(controls.progress).toBe(.5); expect(frames.size).toBe(0);
    node("#assembly-end").onclick(); expect(controls.progress).toBe(1);
    node("#assembly-reset").onclick(); expect(controls.progress).toBe(0);
    node("#assembly-play").onclick(); failed = true; tick(400); expect(frames.size).toBe(0);
    expect(renders).toBeGreaterThan(0); listeners.get("pagehide")!();
  });
});
describe("assembly streaming and transforms",()=>{
  it("completes selected manifest before requesting derived bytes and cancels on disposal",async()=>{
    const parent={}, messages:any[]=[], listeners=new Map<string,Function>(), callbacks:Function[]=[], initialized:any[]=[];
    const original:any={postMessage:(m:any)=>messages.push(m),close(){messages.push({type:'closed'});}};
    const ui:any={setSize(size:number){this.size=size;},error(){}};
    const scope:any={parent,Uint8Array,ArrayBuffer,setTimeout:(fn:Function)=>callbacks.push(fn),document:{querySelector:()=>({})},window:{addEventListener:(name:string,fn:Function)=>listeners.set(name,fn),removeEventListener:(name:string)=>listeners.delete(name)},initializeStlRenderer:(event:any,passedUI:any)=>initialized.push({event,ui:passedUI})};
    vm.createContext(scope);
    for(const file of ['stl-port-protocol.js','assembly-runtime.js'])vm.runInContext(await readFile(new URL(`../examples/pi-web-extensions/3d-modeling/${file}`,import.meta.url),'utf8'),scope);
    scope.loadAssemblySource({data:{size:2,streamVersion:2},ports:[original]},ui);
    expect(messages).toEqual([{type:'ready',streamVersion:2}]);
    original.onmessage({data:{type:'chunk',id:0,bytes:Uint8Array.of(123,125).buffer}});
    original.onmessage({data:{type:'end'}});
    expect(messages.at(-1).type).toBe('complete');expect(messages.some(m=>m.type==='derive')).toBe(false);
    callbacks[0]();expect(messages.at(-1).type).toBe('derive');
    const derived={close(){throw Error('valid derived stream must be accepted');}};
    listeners.get('message')!({source:parent,data:{type:'pi-artifact-derived',size:100,streamVersion:2},ports:[derived]});
    expect(initialized).toHaveLength(1);expect(initialized[0].event.data.assembly).toBe(true);expect(ui.size).toBe(100);
    listeners.get('pagehide')!();expect(messages.slice(-3).map(m=>m.type)).toEqual(['derive-cancel','release','closed']);
  });
  it("decodes arbitrary boundaries without losing part identity; rigid transforms use xyzw",async()=>{
    const f=await fixture(); await deriveAssembly(f.cwd,f.source,f.destination,new AbortController().signal);
    const payload=await readFile(f.destination);
    const scope:any={Uint8Array,Float32Array,DataView,TextDecoder,ArrayBuffer};vm.createContext(scope);
    for(const file of ["stl-decoder.js","assembly-runtime.js"])vm.runInContext(await readFile(new URL(`../examples/pi-web-extensions/3d-modeling/${file}`,import.meta.url),"utf8"),scope);
    const parts:any[]=[], triangles:any[]=[];
    const decoder=scope.createAssemblyDecoder({size:payload.length,onPart:(p:any)=>parts.push(p),onTriangle:(...v:any[])=>triangles.push(v),onProgress(){},onManifest(){}});
    for(const byte of payload)decoder.consume(Uint8Array.of(byte));decoder.finish();
    expect(parts.map(p=>p.id)).toEqual(["base"]);expect(decoder.count).toBe(1);expect(triangles[0]).toEqual([0,0,0,1,0,0,0,1,0]);
    const rotation=scope.assemblyRotation([0,0,Math.SQRT1_2,Math.SQRT1_2]);
    const point=scope.assemblyPoint({rotation,assembled:{translation:[10,20,30]}},1,0,0);
    expect(point[0]).toBeCloseTo(10);expect(point[1]).toBeCloseTo(21);expect(point[2]).toBeCloseTo(30);
    const truncated=scope.createAssemblyDecoder({size:payload.length,onPart(){},onTriangle(){},onProgress(){},onManifest(){}});truncated.consume(payload.subarray(0,-1));expect(()=>truncated.finish()).toThrow("Incomplete");
  });
});
