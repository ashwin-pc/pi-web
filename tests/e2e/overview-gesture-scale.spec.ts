import { expect,test,type Page,type CDPSession } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
async function metrics(page:Page){return page.evaluate(()=>({scale:visualViewport!.scale,dpr:devicePixelRatio,width:innerWidth}));}
async function pinch(page:Page,cdp:CDPSession,selector:string,from:number,to:number){
 const box=(await page.locator(selector).boundingBox())!;const viewport=await page.evaluate(()=>({width:visualViewport!.width,height:visualViewport!.height}));
 const x=Math.min(box.x+box.width/2,viewport.width/2),y=Math.min(box.y+Math.min(100,box.height/2),viewport.height-30);const points=(spread:number)=>[{x:x-spread/2,y,id:1},{x:x+spread/2,y,id:2}];
 await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:points(from)});
 for(let step=1;step<=6;step++){await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:points(from+(to-from)*step/6)});await page.waitForTimeout(20);}
 await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
}
async function wheel(page:Page,cdp:CDPSession,selector:string,delta:number,count=1){const dpr=await page.evaluate(()=>devicePixelRatio);const box=(await page.locator(selector).boundingBox())!;for(let index=0;index<count;index++)await cdp.send("Input.dispatchMouseEvent",{type:"mouseWheel",x:box.x+Math.min(100,box.width/2),y:box.y+Math.min(80,box.height/2),deltaX:0,deltaY:delta*dpr,modifiers:2});}
test.beforeEach(async({page})=>{
 await page.request.post("/api/mock/reset");await seedSessionUiState(page,{lanes:["mock-current","mock-older"].map(sessionId=>({sessionId,lane:"pinned",since:"2026-01-01T00:00:00.000Z"}))});
 await page.goto("/?sessionId=mock-current");await expect(page.locator("#connectionStatus")).toBeHidden();await page.waitForLoadState("networkidle");
 await page.evaluate(()=>{const samples:{kind:string;prevented:boolean;scale:number;deltaY?:number;cancelable:boolean;target?:string}[]=[];(window as unknown as {gestureSamples:typeof samples}).gestureSamples=samples;for(const kind of ["touchmove","wheel"])document.addEventListener(kind,event=>samples.push({kind,prevented:event.defaultPrevented,scale:visualViewport!.scale,deltaY:(event as WheelEvent).deltaY,cancelable:event.cancelable,target:(event.target as Element)?.className}));});
});
test("original baseline bidirectional app pinch owns first movement and never starts native zoom",async({page,context})=>{
 const cdp=await context.newCDPSession(page);await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:2});const before=await metrics(page);
 await pinch(page,cdp,"#messages",140,50);await expect(page.locator(".sessionLaneDrawer")).toBeVisible();expect(await metrics(page)).toEqual(before);
 await pinch(page,cdp,".sessionLaneDrawerBody",50,150);await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);expect(await metrics(page)).toEqual(before);
 const samples=await page.evaluate(()=>(window as unknown as {gestureSamples:{prevented:boolean;scale:number}[]}).gestureSamples);expect(samples.length).toBeGreaterThan(2);expect(samples.every(sample=>sample.prevented&&Math.abs(sample.scale-1)<.01)).toBe(true);await cdp.detach();
});
for(const overview of [false,true])test(`already zoomed ${overview?"overview":"transcript"} unzoom stays native even at baseline`,async({page,context})=>{
 if(overview){await page.getByRole("button",{name:/^Session overview — /}).click();await expect(page.locator(".sessionLaneDrawer")).toBeVisible();}
 const cdp=await context.newCDPSession(page);await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:2});await cdp.send("Emulation.setPageScaleFactor",{pageScaleFactor:2});await expect.poll(async()=>(await metrics(page)).scale).toBeCloseTo(2,1);
 await pinch(page,cdp,overview?".sessionLaneDrawerBody":"#messages",140,50);
 await expect.poll(async()=>(await metrics(page)).scale).toBeCloseTo(1,2);
 await expect(page.locator(".sessionLaneDrawer")).toHaveCount(overview?1:0);
 const samples=await page.evaluate(()=>(window as unknown as {gestureSamples:{prevented:boolean}[]}).gestureSamples);expect(samples.length).toBeGreaterThan(0);expect(samples.every(sample=>!sample.prevented)).toBe(true);await cdp.detach();
});
for(const count of [1,3])test(`real 2→${count}→2 contact replacement cannot satisfy the old threshold; next gesture works`,async({page,context})=>{
 const cdp=await context.newCDPSession(page);await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:3});const before=await metrics(page);const box=(await page.locator("#messages").boundingBox())!;const x=box.x+box.width/2,y=box.y+100;
 const pair=(spread:number,first=1)=>[{x:x-spread/2,y,id:first},{x:x+spread/2,y,id:2}];
 await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:pair(100)});await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:pair(98)});await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
 if(count===1){await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[pair(98)[1]]});await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:pair(40,3)});}else {await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[...pair(98),{x:x+100,y,id:3}]});await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:pair(40)});}
 await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:pair(39,count===1?3:1)});await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);expect(await metrics(page)).toEqual(before);
 await pinch(page,cdp,"#messages",140,50);await expect(page.locator(".sessionLaneDrawer")).toBeVisible();expect(await metrics(page)).toEqual(before);await cdp.detach();
});
for(const ambiguousPrefix of [false,true])test(`native opposite touch ${ambiguousPrefix?"after ambiguous prefix ":""}never late-adopts after reversal and unzoom`,async({page,context})=>{
 const cdp=await context.newCDPSession(page);await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:2});
 const box=(await page.locator("#messages").boundingBox())!;const x=box.x+box.width/2,y=box.y+100;const points=(spread:number)=>[{x:x-spread/2,y,id:1},{x:x+spread/2,y,id:2}];
 await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:points(140)});
 if(ambiguousPrefix){await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:points(140).map(point=>({...point,y:point.y+25}))});await page.waitForTimeout(30);}
 for(const spread of [160,180]){await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:points(spread)});await page.waitForTimeout(20);}await expect.poll(async()=>(await metrics(page)).scale).toBeGreaterThan(1);
 for(let step=1;step<=6;step++){await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:points(180-130*step/6)});await page.waitForTimeout(20);}await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
 await expect.poll(async()=>(await metrics(page)).scale).toBeCloseTo(1,2);await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);const samples=await page.evaluate(()=>(window as unknown as {gestureSamples:{prevented:boolean}[]}).gestureSamples);expect(samples.filter(sample=>!sample.prevented).length).toBeGreaterThan(0);if(!ambiguousPrefix)expect(samples.every(sample=>!sample.prevented)).toBe(true);else expect(samples.some(sample=>sample.prevented)).toBe(true);await cdp.detach();
});
test("opposite-first fractional wheel stays native through matching-direction reversal",async({page,context})=>{
 const cdp=await context.newCDPSession(page);await wheel(page,cdp,"#messages",-2.5,8);await wheel(page,cdp,"#messages",2.5,40);await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
 // Raw CDP mouseWheel delivers DOM wheel but does not synthesize compositor
 // pinch zoom. Use a genuine mouse-source pinch gesture to verify native zoom.
 await page.waitForTimeout(260);const box=(await page.locator("#messages").boundingBox())!;
 await cdp.send("Input.synthesizePinchGesture",{x:box.x+box.width/2,y:box.y+100,scaleFactor:1.4,relativeSpeed:100,gestureSourceType:"mouse"});await expect.poll(async()=>(await metrics(page)).scale).toBeGreaterThan(1);await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
 const samples=await page.evaluate(()=>(window as unknown as {gestureSamples:{prevented:boolean}[]}).gestureSamples);expect(samples.length).toBeGreaterThan(1);expect(samples.every(sample=>!sample.prevented)).toBe(true);await cdp.detach();
});
test("real fractional wheel is owned from first event through one-action surface handoff",async({page,context})=>{
 const cdp=await context.newCDPSession(page);const before=await metrics(page);
 // Keep the logical burst clock deterministic while retaining trusted CDP
 // wheel events. Slow protocol round trips must not invent a quiet gap.
 await page.evaluate(()=>{const clock={now:performance.now()};(window as unknown as {wheelClock:typeof clock}).wheelClock=clock;performance.now=()=>clock.now;});
 await wheel(page,cdp,"#messages",2.5);expect(await metrics(page)).toEqual(before);
 expect(await page.evaluate(()=>(window as unknown as {gestureSamples:{prevented:boolean}[]}).gestureSamples[0].prevented)).toBe(true);
 await wheel(page,cdp,"#messages",2.5,31);await expect(page.locator(".sessionLaneDrawer")).toBeVisible();expect(await metrics(page)).toEqual(before);
 await wheel(page,cdp,".sessionLaneDrawerBody",-2.5,32);await expect(page.locator(".sessionLaneDrawer")).toBeVisible();expect(await metrics(page)).toEqual(before);
 await page.evaluate(()=>{(window as unknown as {wheelClock:{now:number}}).wheelClock.now+=260;});await wheel(page,cdp,".sessionLaneDrawerBody",-2.5,32);await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);expect(await metrics(page)).toEqual(before);await cdp.detach();
});
test("outside/excluded first wheel cannot be adopted after moving into an app surface",async({page,context})=>{
 const cdp=await context.newCDPSession(page);await wheel(page,cdp,".sessionOverviewButton",2.5);await wheel(page,cdp,"#messages",2.5,40);await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
 const samples=await page.evaluate(()=>(window as unknown as {gestureSamples:{prevented:boolean}[]}).gestureSamples);expect(samples.length).toBeGreaterThan(1);expect(samples.every(sample=>!sample.prevented)).toBe(true);await cdp.detach();
});
for(const dual of [false,true])test(`${dual?"remaining right Control after left release":"observed physical Control"} keeps fractional wheel native across keyup in the same burst`,async({page,context})=>{
 const cdp=await context.newCDPSession(page);
 if(dual){
  await page.evaluate(()=>{(window as unknown as {controlUps:unknown[]}).controlUps=[];document.addEventListener("keyup",event=>(window as unknown as {controlUps:unknown[]}).controlUps.push({code:event.code,ctrlKey:event.ctrlKey,trusted:event.isTrusted}));});
  // Playwright's keyboard modifier bookkeeping collapses two Control keys.
  // CDP preserves the real post-event modifier state on left-key release.
  for(const code of ["ControlLeft","ControlRight"])await cdp.send("Input.dispatchKeyEvent",{type:"keyDown",key:"Control",code,windowsVirtualKeyCode:17,modifiers:2});
  await cdp.send("Input.dispatchKeyEvent",{type:"keyUp",key:"Control",code:"ControlLeft",windowsVirtualKeyCode:17,modifiers:2});
  expect(await page.evaluate(()=>(window as unknown as {controlUps:unknown[]}).controlUps)).toEqual([{code:"ControlLeft",ctrlKey:true,trusted:true}]);
 }else await page.keyboard.down("ControlLeft");
 await wheel(page,cdp,"#messages",2.5);
 if(dual)await cdp.send("Input.dispatchKeyEvent",{type:"keyUp",key:"Control",code:"ControlRight",windowsVirtualKeyCode:17,modifiers:0});else await page.keyboard.up("ControlLeft");
 await wheel(page,cdp,"#messages",2.5,40);await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
 const samples=await page.evaluate(()=>(window as unknown as {gestureSamples:{prevented:boolean}[]}).gestureSamples);expect(samples.length).toBeGreaterThan(1);expect(samples.every(sample=>!sample.prevented)).toBe(true);await cdp.detach();
});

test("staggered contacts and translated first move still pinch both ways after cancellation",async({page,context})=>{
 const cdp=await context.newCDPSession(page);await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:2});const before=await metrics(page);
 const sequence=async(selector:string,from:number,to:number,cancel=false)=>{
  const box=(await page.locator(selector).boundingBox())!;const x=box.x+box.width/2,y=Math.min(box.y+100,(await page.evaluate(()=>innerHeight))-70);
  const points=(spread:number,shift=0)=>[{x:x-spread/2,y:y+shift,id:1},{x:x+spread/2,y:y+shift,id:2}];
  await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[points(from)[0]]});
  await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:points(from)});
  // Real hardware commonly reports centroid movement before distance changes.
  // Translation exceeds Chrome's event-delivery slop without pinch intent.
  await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:points(from,25)});
  await page.waitForTimeout(30);
  if(cancel){await cdp.send("Input.dispatchTouchEvent",{type:"touchCancel",touchPoints:[]});return;}
  for(let step=1;step<=6;step++){await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:points(from+(to-from)*step/6,25)});await page.waitForTimeout(20);}
  await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
 };
 await sequence("#messages",140,50,true);await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
 await sequence("#messages",140,50);await expect(page.locator(".sessionLaneDrawer")).toBeVisible();expect(await metrics(page)).toEqual(before);
 await sequence(".sessionLaneDrawerBody",50,150);await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);expect(await metrics(page)).toEqual(before);
 const samples=await page.evaluate(()=>(window as unknown as {gestureSamples:{prevented:boolean;scale:number}[]}).gestureSamples);expect(samples.length).toBeGreaterThan(2);expect(samples.every(sample=>sample.prevented&&Math.abs(sample.scale-1)<.01)).toBe(true);await cdp.detach();
});
