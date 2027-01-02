import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { seedOverviewHistory } from "./helpers/overviewHistory.js";
import { openAllLaneOverview } from "./helpers/sessionOverview.js";
const since="2026-01-01T00:00:00.000Z";
for(const filter of ["read","search","bucket"] as const)test(`keyboard reorder uses visible ${filter} neighbours and retains hidden entries`,async({page})=>{
 await page.request.post("/api/mock/reset");
 await seedSessionUiState(page,{lanes:["mock-current","hidden-entry","mock-older"].map(sessionId=>({sessionId,lane:"pinned",since})),sessionUnreadStates:[{sessionId:"mock-older",unreadAt:since}],sessionMarkers:["mock-current","mock-older"].map(sessionId=>({sessionId,color:"blue",updatedAt:since}))});
 await page.goto("/");await openAllLaneOverview(page);
 if(filter==="read")await page.getByRole("button",{name:"Show read",exact:true}).click();
 if(filter==="search")await page.getByRole("searchbox").fill("mock session");
 if(filter==="bucket"){await page.locator(".sessionOverviewBuckets summary").click();await page.getByRole("button",{name:"Show Blue bucket",exact:true}).click();}
 await expect(page.locator('.sessionLaneDrawerCard[data-session-id="hidden-entry"]')).toBeHidden();
 const handle=page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDragHandle');await expect(handle).toBeEnabled();await handle.focus();await page.keyboard.press("ArrowDown");
 await expect.poll(async()=> (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.lanes.map((entry:{sessionId:string})=>entry.sessionId)).toEqual(["hidden-entry","mock-older","mock-current"]);
 await expect(handle).toBeFocused();await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
});
for(const delayedCatalog of [false,true])for(const superseded of [false,true])test(`rejected empty-overview creation ${superseded?"cannot overwrite newer navigation":"restores overview and shows an owned error"}${delayedCatalog?" with pending harness catalog":""}`,async({page})=>{
 let releaseCatalog=()=>{};
 if(delayedCatalog){const catalogGate=new Promise<void>(resolve=>{releaseCatalog=resolve;});await page.route("**/api/harnesses",async route=>{await catalogGate;await route.continue();});}
 await page.request.post("/api/mock/reset");await seedSessionUiState(page,{lanes:[{sessionId:"mock-current",lane:"pinned",since}]});
 await seedOverviewHistory(page,{lane:"pinned",layout:"list",showRead:true},"");
 await page.route(/\/api\/sessions(?:\?|$)/,route=>route.fulfill({json:{ok:true,sessions:[]}}));
 let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;}),held=new Promise<void>(resolve=>{entered=resolve;});
 await page.route(/\/api\/state(?:\?|$)/,async route=>{if(route.request().url().includes("mock-current"))return route.continue();entered();await gate;await route.fulfill({status:500,body:"owned create hydration failure"});});
 const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
 try {
  await page.goto("/");await expect(page.locator(".sessionLaneDrawer")).toBeVisible();await page.getByRole("button",{name:"Close session overview",exact:true}).click();releaseCatalog();await held;
  if(superseded){await page.locator('.sessionBarTab[data-session-id="mock-current"] .sessionBarTabOpen').click();await expect(page.locator("#statusTitle")).toHaveText("Current mock session");}
  release();
  if(superseded){await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);await expect(page.locator("#statusTitle")).toHaveText("Current mock session");}
  else {await expect(page.locator(".sessionLaneDrawer")).toBeVisible();await expect(page.getByRole("alert")).toContainText("owned create hydration failure");expect(await page.evaluate(()=>history.state.piWebMainView.kind)).toBe("overview");await expect(page.locator(".sessionBarTab.active")).toHaveCount(0);}
  expect(errors).toEqual([]);
 } finally {releaseCatalog();release();}
});
test("session unassignment is immediate and non-destructive without native confirmation",async({page})=>{
 await page.request.post("/api/mock/reset");await seedSessionUiState(page,{lanes:[{sessionId:"mock-current",lane:"pinned",since}]});await page.goto("/");await openAllLaneOverview(page);
 const dialogs:string[]=[];page.on("dialog",async dialog=>{dialogs.push(dialog.message());await dialog.dismiss();});
 await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerActions').click();await page.locator(".sessionInspector").getByRole("button",{name:"Remove",exact:true}).click();
 await expect.poll(async()=> (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.lanes).toEqual([]);expect(dialogs).toEqual([]);
 expect((await (await page.request.get("/api/sessions")).json()).sessions.some((entry:{id:string})=>entry.id==="mock-current")).toBe(true);
});
