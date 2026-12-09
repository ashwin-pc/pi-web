import { afterEach, describe, expect, it, vi } from "vitest";
import { installOverviewGesture } from "../src/sessions/overviewGesture.js";
class Surface extends EventTarget { excluded=false; closest(){return this.excluded?this:null;} }
const cleanups:(()=>void)[]=[];
function setup(){
 const document=new EventTarget(),window=new EventTarget();vi.stubGlobal("document",document);vi.stubGlobal("Element",Surface);vi.stubGlobal("addEventListener",window.addEventListener.bind(window));
 const viewport={scale:1};vi.stubGlobal("visualViewport",viewport);let now=0;vi.spyOn(performance,"now").mockImplementation(()=>now);
 const install=(direction:"in"|"out"="in")=>{const surface=new Surface(),action=vi.fn();const cleanup=installOverviewGesture(surface as unknown as HTMLElement,action,direction);cleanups.push(cleanup);return{surface,action,cleanup};};
 return{document,window,viewport,install,quiet:()=>{now+=251;}};
}
function touch(target:EventTarget,kind:string,gap:number,options:{contact?:EventTarget;count?:number;fresh?:boolean;cancelable?:boolean;prevented?:boolean}={}){
 const event=new Event(kind,{cancelable:options.cancelable??true});const touches=Array.from({length:options.count??2},(_,i)=>({clientX:100+i*gap,clientY:100,target:options.contact??target,identifier:i+1}));
 Object.defineProperty(event,"touches",{value:touches});if(options.fresh)Object.defineProperty(event,"changedTouches",{value:touches});if(options.prevented)event.preventDefault();target.dispatchEvent(event);return event.defaultPrevented;
}
function wheel(target:EventTarget,deltaY:number,options:{mode?:number;cancelable?:boolean;prevented?:boolean}={}){
 const event=new Event("wheel",{cancelable:options.cancelable??true});Object.defineProperties(event,{ctrlKey:{value:true},deltaY:{value:deltaY},deltaX:{value:0},deltaMode:{value:options.mode??0}});if(options.prevented)event.preventDefault();target.dispatchEvent(event);return event.defaultPrevented;
}
function inward(surface:Surface,fresh=false){touch(surface,"touchstart",140,{fresh});touch(surface,"touchmove",50);}
afterEach(()=>{cleanups.splice(0).forEach(cleanup=>cleanup());vi.restoreAllMocks();vi.unstubAllGlobals();});
describe("overview early sequence ownership",()=>{
 it("keeps start pending and preempts native on FIRST matching move, before action threshold",()=>{
  const{install}=setup();const{surface,action}=install();expect(touch(surface,"touchstart",100)).toBe(false);expect(touch(surface,"touchmove",90)).toBe(true);expect(action).not.toHaveBeenCalled();expect(touch(surface,"touchmove",60)).toBe(true);touch(surface,"touchmove",30);expect(action).toHaveBeenCalledTimes(1);
 });
 it("clear opposite first movement stays native through reversal for the whole sequence",()=>{
  const{install}=setup();const{surface,action}=install();touch(surface,"touchstart",100,{fresh:true});expect(touch(surface,"touchmove",150)).toBe(false);expect(touch(surface,"touchmove",40)).toBe(false);expect(action).not.toHaveBeenCalled();
 });
 for(const direction of ["in","out"] as const)it(`${direction}: reserves stationary and subpixel jitter until clear pinch intent`,()=>{
  const{install}=setup();const{surface,action}=install(direction);touch(surface,"touchstart",100,{fresh:true});
  for(const gap of [100,100.5,99.5,101,99]){expect(touch(surface,"touchmove",gap)).toBe(true);expect(action).not.toHaveBeenCalled();}
  expect(touch(surface,"touchmove",direction==="in"?90:110)).toBe(true);expect(action).not.toHaveBeenCalled();
  expect(touch(surface,"touchmove",direction==="in"?60:140)).toBe(true);expect(action).toHaveBeenCalledTimes(1);
 });
 it("ambiguous prefix still permits clear opposite native intent, and cancellation permits retry",()=>{
  const{document,install}=setup();const{surface,action}=install();touch(surface,"touchstart",100,{fresh:true});expect(touch(surface,"touchmove",100)).toBe(true);expect(touch(surface,"touchmove",110)).toBe(false);expect(touch(surface,"touchmove",40)).toBe(false);expect(action).not.toHaveBeenCalled();
  touch(document,"touchcancel",0,{count:0});touch(surface,"touchstart",100,{fresh:true});expect(touch(surface,"touchmove",99.5)).toBe(true);touch(document,"touchcancel",0,{count:0});expect(touch(surface,"touchmove",40)).toBe(false);expect(action).not.toHaveBeenCalled();inward(surface,true);expect(action).toHaveBeenCalledTimes(1);
 });
 it("one-finger movement stays native and cannot become a late-adopted pinch",()=>{
  const{install}=setup();const{surface,action}=install();touch(surface,"touchstart",0,{count:1,fresh:true});expect(touch(surface,"touchmove",0,{count:1})).toBe(false);touch(surface,"touchstart",100);expect(touch(surface,"touchmove",40)).toBe(false);expect(action).not.toHaveBeenCalled();
 });
 for(const direction of ["in","out"] as const)for(const initial of [50,200])it(`${direction}: exact ${initial}px-start action boundary preserves jitter protection`,()=>{
  const{install}=setup();const{surface,action}=install(direction);const sign=direction==="out"?1:-1;
  const threshold=direction==="out"?Math.max(12,initial*.1):Math.max(24,initial*.2);
  touch(surface,"touchstart",initial,{fresh:true});
  for(const delta of [0,.5,-.5,2,threshold-.1]){expect(touch(surface,"touchmove",initial+sign*delta)).toBe(true);expect(action).not.toHaveBeenCalled();}
  expect(touch(surface,"touchmove",initial+sign*threshold)).toBe(true);expect(action).toHaveBeenCalledTimes(1);
  touch(surface,"touchmove",initial+sign*(threshold+1));expect(action).toHaveBeenCalledTimes(1);
 });
 it("retains fired ownership across surface handoff until a fresh native sequence",()=>{
  const{install}=setup();const owner=install(),bystander=install();inward(owner.surface);bystander.cleanup();const next=install();inward(next.surface);expect(next.action).not.toHaveBeenCalled();owner.cleanup();inward(next.surface);expect(next.action).not.toHaveBeenCalled();inward(next.surface,true);expect(next.action).toHaveBeenCalledTimes(1);
 });
 it("duplicate active installations fold each wheel event once at the original 80px threshold",()=>{
  const{install}=setup();const first=install();const second=vi.fn();cleanups.push(installOverviewGesture(first.surface as unknown as HTMLElement,second));for(let i=0;i<16;i++)wheel(first.surface,2.5);expect(first.action).not.toHaveBeenCalled();expect(second).not.toHaveBeenCalled();for(let i=0;i<16;i++)wheel(first.surface,2.5);expect(first.action).toHaveBeenCalledTimes(1);expect(second).not.toHaveBeenCalled();
 });
 it("duplicate installation disposal is not mistaken for final surface disposal",()=>{
  const{install}=setup();const first=install();const action=vi.fn();const cleanup=installOverviewGesture(first.surface as unknown as HTMLElement,action);cleanups.push(cleanup);first.cleanup();for(let i=0;i<32;i++)wheel(first.surface,2.5);expect(action).toHaveBeenCalledTimes(1);
 });
 it("prevent-only active contact tail survives presentation disposal and releases at terminal end",()=>{
  const{install}=setup();const old=install("out"),keeper=install();touch(old.surface,"touchstart",50);expect(touch(old.surface,"touchmove",60)).toBe(true);touch(old.surface,"touchmove",90);expect(old.action).toHaveBeenCalledTimes(1);old.cleanup();expect(touch(old.surface,"touchmove",150)).toBe(true);expect(old.action).toHaveBeenCalledTimes(1);touch(old.surface,"touchend",0,{count:0});expect(touch(old.surface,"touchmove",160)).toBe(false);inward(keeper.surface,true);expect(keeper.action).toHaveBeenCalledTimes(1);
 });
 it("active tail releases on cancel, fresh input, blur and final disposal without late action",()=>{
  const{window,install}=setup();const old=install("out"),keeper=install();touch(old.surface,"touchstart",50);touch(old.surface,"touchmove",60);old.cleanup();touch(old.surface,"touchcancel",0,{count:1});expect(touch(old.surface,"touchmove",90)).toBe(false);expect(old.action).not.toHaveBeenCalled();
  touch(keeper.surface,"touchstart",140,{fresh:true});touch(keeper.surface,"touchmove",130);window.dispatchEvent(new Event("blur"));expect(touch(keeper.surface,"touchmove",50)).toBe(false);expect(keeper.action).not.toHaveBeenCalled();
  touch(keeper.surface,"touchstart",140,{fresh:true});touch(keeper.surface,"touchmove",130);keeper.cleanup();expect(touch(keeper.surface,"touchmove",50)).toBe(false);
 });
 for(const count of [1,3])it(`contact membership 2→${count}→2 invalidates unfired action without re-admission`,()=>{
  const{install}=setup();const{surface,action}=install();touch(surface,"touchstart",100);touch(surface,"touchmove",98);expect(action).not.toHaveBeenCalled();
  if(count===1)touch(surface,"touchend",0,{count:1});else touch(surface,"touchstart",40,{count:3});
  if(count===1)touch(surface,"touchstart",40);else touch(surface,"touchend",40,{count:2});
  expect(touch(surface,"touchmove",39)).toBe(true);expect(action).not.toHaveBeenCalled();inward(surface,true);expect(action).toHaveBeenCalledTimes(1);
 });
 it("ended detached targets retire their sink while replacement contacts cannot restore action",()=>{
  const{install}=setup();const old=install("out"),keeper=install();touch(old.surface,"touchstart",50);touch(old.surface,"touchmove",60);old.cleanup();touch(old.surface,"touchend",0,{count:1,contact:keeper.surface});expect(touch(old.surface,"touchmove",100)).toBe(false);
  touch(keeper.surface,"touchstart",40);expect(touch(keeper.surface,"touchmove",39)).toBe(true);expect(keeper.action).not.toHaveBeenCalled();touch(keeper.surface,"touchend",0,{count:0});inward(keeper.surface,true);expect(keeper.action).toHaveBeenCalledTimes(1);
 });
 it("fresh all-new contacts release a detached claim with reused identifiers",()=>{
  const{install}=setup();const old=install(),next=install();inward(old.surface);inward(next.surface,true);expect(next.action).toHaveBeenCalledTimes(1);
 });
 it("native primary contact starts a fresh sequence but a secondary contact does not",()=>{
  const{document,install}=setup();const old=install(),next=install();inward(old.surface);
  for(const primary of [false,true]){const event=new Event("pointerdown");Object.defineProperties(event,{pointerType:{value:"touch"},isPrimary:{value:primary}});document.dispatchEvent(event);inward(next.surface);expect(next.action).toHaveBeenCalledTimes(primary?1:0);}
 });
 it("cancel with remaining contacts stays native until sequence end",()=>{
  const{document,install}=setup();const first=install(),next=install();inward(first.surface);touch(document,"touchcancel",0,{contact:first.surface,count:1});inward(next.surface);expect(next.action).not.toHaveBeenCalled();touch(document,"touchend",0,{count:0});inward(next.surface);expect(next.action).toHaveBeenCalledTimes(1);
 });
 it("media/default-prevented/noncancelable admission never late-adopts",()=>{
  const{install}=setup();const{surface,action}=install();const media=new Surface();media.excluded=true;
  for(const options of [{contact:media},{prevented:true},{cancelable:false}]){touch(surface,"touchstart",140,{...options,fresh:true});touch(surface,"touchmove",50);touch(surface,"touchstart",140);touch(surface,"touchmove",50);expect(action).not.toHaveBeenCalled();}
  inward(surface,true);expect(action).toHaveBeenCalledTimes(1);
 });
 it("already zoomed admission stays native even when unzoom reaches baseline",()=>{
  const{viewport,install}=setup();const{surface,action}=install();viewport.scale=2;expect(touch(surface,"touchstart",140)).toBe(false);viewport.scale=1;expect(touch(surface,"touchmove",50)).toBe(false);expect(action).not.toHaveBeenCalled();
 });
 it("scale drift or loss of cancelability cancels pending action without later adoption",()=>{
  const{viewport,install}=setup();const{surface,action}=install();touch(surface,"touchstart",140);viewport.scale=1.2;touch(surface,"touchmove",100);viewport.scale=1;touch(surface,"touchmove",50);expect(action).not.toHaveBeenCalled();touch(surface,"touchstart",140,{fresh:true});touch(surface,"touchmove",100,{cancelable:false});touch(surface,"touchmove",50);expect(action).not.toHaveBeenCalled();
 });
 it("claims first fractional wheel event and retains the fired latch through handoff and quiet",()=>{
  const{install,quiet}=setup();const owner=install(),next=install("out");for(let i=0;i<32;i++)expect(wheel(owner.surface,2.5)).toBe(true);expect(owner.action).toHaveBeenCalledTimes(1);for(let i=0;i<40;i++)expect(wheel(next.surface,-2.5)).toBe(true);expect(next.action).not.toHaveBeenCalled();quiet();for(let i=0;i<32;i++)wheel(next.surface,-2.5);expect(next.action).toHaveBeenCalledTimes(1);
 });
 it("native integer/line/outside/default-prevented first events cannot upgrade mid-burst",()=>{
  const{document,install,quiet}=setup();const{surface,action}=install();
  for(const first of [()=>wheel(surface,90),()=>wheel(surface,-2.5),()=>wheel(surface,2.5,{mode:1}),()=>wheel(document,2.5),()=>wheel(surface,2.5,{prevented:true})]){quiet();first();for(let i=0;i<40;i++)expect(wheel(surface,2.5)).toBe(false);expect(action).not.toHaveBeenCalled();}
 });
 it("all outside wheel events extend the shared quiet clock",()=>{
  const{document,install,quiet}=setup();const{surface,action}=install();wheel(document,90);for(let i=0;i<40;i++){wheel(document,2.5);wheel(surface,2.5);}expect(action).not.toHaveBeenCalled();quiet();for(let i=0;i<32;i++)wheel(surface,2.5);expect(action).toHaveBeenCalledTimes(1);
 });
 it("zoomed or noncancelable wheel admission and later ownership loss stay native until quiet",()=>{
  const{viewport,install,quiet}=setup();const{surface,action}=install();viewport.scale=2;expect(wheel(surface,2.5)).toBe(false);viewport.scale=1;for(let i=0;i<40;i++)expect(wheel(surface,2.5)).toBe(false);expect(action).not.toHaveBeenCalled();quiet();expect(wheel(surface,2.5)).toBe(true);wheel(surface,2.5,{cancelable:false});for(let i=0;i<40;i++)expect(wheel(surface,2.5)).toBe(false);expect(action).not.toHaveBeenCalled();quiet();wheel(surface,2.5);viewport.scale=1.2;wheel(surface,2.5);viewport.scale=1;for(let i=0;i<40;i++)expect(wheel(surface,2.5)).toBe(false);expect(action).not.toHaveBeenCalled();
 });
 it("reversal resets progress without releasing app ownership",()=>{
  const{install}=setup();const{surface,action}=install();expect(wheel(surface,2.5)).toBe(true);for(let i=0;i<32;i++){expect(wheel(surface,-2.5)).toBe(true);expect(wheel(surface,2.5)).toBe(true);}expect(action).not.toHaveBeenCalled();wheel(surface,-2.5);for(let i=0;i<32;i++)wheel(surface,2.5);expect(action).toHaveBeenCalledTimes(1);
 });
});
