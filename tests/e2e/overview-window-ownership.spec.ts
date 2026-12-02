import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { seedOverviewHistory } from "./helpers/overviewHistory.js";
import { openAllLaneOverview } from "./helpers/sessionOverview.js";
test.beforeEach(async ({page}) => {
 await page.request.post("/api/mock/reset");
 await seedSessionUiState(page,{lanes:["mock-current","mock-older"].map(sessionId=>({sessionId,lane:"pinned",since:"2026-01-01T00:00:00.000Z"}))});
});
test("readiness-only patch enables Create window",async({page})=>{
 await seedOverviewHistory(page,{lane:"pinned",layout:"list",showRead:true});
 let release!:()=>void; const gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route("**/api/session-ui-state",async route=>{if(route.request().method()!=="GET")return route.continue();const response=await route.fetch();await gate;await route.fulfill({response});});
 try { await page.goto("/");const create=page.getByRole("button",{name:"Create window",exact:true});await expect(create).toBeDisabled();release();await expect(create).toBeEnabled(); } finally {release();}
});
test("keyboard reorder retains its handle; cancellation cannot swallow fresh keyboard activation",async({page})=>{
 await page.goto("/");await openAllLaneOverview(page);
 const card=page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]');const handle=card.locator(".sessionLaneDragHandle");
 await handle.focus();await page.keyboard.press("ArrowDown");await expect(handle).toBeFocused();
 await expect.poll(async()=> (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.lanes.map((entry:{sessionId:string})=>entry.sessionId)).toEqual(["mock-older","mock-current"]);
 await handle.dispatchEvent("pointerdown",{pointerId:37,pointerType:"mouse",button:0,clientX:20,clientY:300});
 await page.evaluate(()=>window.dispatchEvent(new PointerEvent("pointermove",{pointerId:37,pointerType:"mouse",clientX:40,clientY:330})));
 await expect(card).toHaveClass(/dragging/);
 await page.evaluate(()=>window.dispatchEvent(new PointerEvent("pointercancel",{pointerId:37})));
 await expect(card).not.toHaveClass(/dragging|reorder-pressed/);
 await card.locator(".sessionLaneDrawerItem").focus();await page.keyboard.press("Enter");await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
});
for (const input of ["mouse", "touch"] as const) test(`native ${input} same-slot drop cannot dismiss overview or read; next input works`, async ({page,context})=>{
 await page.goto("/");await openAllLaneOverview(page);
 await page.request.post("/api/session-ui-state/unread",{data:{sessionId:"mock-current"}});
 const reads:string[]=[];page.on("request",request=>{if(request.url().endsWith("/api/session-ui-state/read"))reads.push(request.url());});
 const handle=page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDragHandle');const box=(await handle.boundingBox())!;
 const x=box.x+box.width/2,y=box.y+box.height/2;
 if(input==="touch") {
  const cdp=await context.newCDPSession(page);await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:2});
  await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y,id:1}]});await page.waitForTimeout(350);
  await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:x+10,y:y+10,id:1}]});await page.waitForTimeout(30);
  await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x,y,id:1}]});await page.waitForTimeout(30);
  await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});await cdp.detach();
 } else {await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+10,y+10);await page.waitForTimeout(30);await page.mouse.move(x,y);await page.mouse.up();}
 await expect(page.locator(".sessionLaneDrawer")).toBeVisible();expect(reads).toEqual([]);
 const state=(await (await page.request.get("/api/session-ui-state")).json()).sessionUiState;
 expect(state.sessionUnreadStates.some((entry:{sessionId:string})=>entry.sessionId==="mock-current")).toBe(true);
 await page.getByRole("tab",{name:"Parked",exact:true}).click();await expect(page.getByRole("tab",{name:"Parked",exact:true})).toHaveAttribute("aria-selected","true");
 await page.getByRole("tab",{name:"Pinned",exact:true}).evaluate(node=>(node as HTMLButtonElement).click());await expect(page.getByRole("tab",{name:"Pinned",exact:true})).toHaveAttribute("aria-selected","true");
});
