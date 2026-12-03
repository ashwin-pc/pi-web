import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { seedOverviewHistory } from "./helpers/overviewHistory.js";
const custom = { id: "lane-11111111-1111-4111-8111-111111111111", name: "Research" };
const builtins = [{id:"pinned",name:"Pinned"},{id:"parked",name:"Parked"},{id:"bookmarks",name:"Bookmarks"}];
for (const deleted of [false,true]) test(`delayed authoritative preferences ${deleted ? "repair a deleted" : "retain a remembered custom"} window without activation`,async({page})=>{
 await page.request.post("/api/mock/reset");
 await seedSessionUiState(page,{laneSchemaVersion:4,laneDefinitions:deleted?builtins:[...builtins,custom],lanes:deleted?[]:[{sessionId:"mock-older",lane:custom.id,since:"2026-01-01T00:00:00.000Z"}]});
 await page.addInitScript(({custom})=>localStorage.setItem("pi-web-session-lane-focus",JSON.stringify({lane:custom.id,sessions:{[custom.id]:"mock-older"}})),{custom});
 await seedOverviewHistory(page,{lane:custom.id,layout:"list",showRead:true},"");
 let release!:()=>void;let gate:Promise<void>;
 const arm=()=>{gate=new Promise<void>(resolve=>{release=resolve;});};arm();
 await page.route("**/api/session-ui-state",async route=>{if(route.request().method()!=="GET")return route.continue();const response=await route.fetch();await gate;await route.fulfill({response});});
 const activations:string[]=[];page.on("request",request=>{if(/\/api\/(state|messages)(?:\?|$)|\/api\/sessions\/open$|\/api\/session-ui-state\/read$/.test(request.url()))activations.push(request.url());});
 const focus=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("pi-web-session-lane-focus")!));
 const preference=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("pi-web.session-overview.v1")!).lane);
 try {
  for(let round=0;round<2;round++) {
   if(round) {arm();await page.reload();} else await page.goto("/");
   await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
   expect((await focus()).lane).toBe(custom.id);expect((await focus()).sessions[custom.id]).toBe("mock-older");expect(await preference()).toBe(custom.id);
   release();
   await expect(page.getByRole("tab",{name:deleted?"Pinned":"Research",exact:true})).toHaveAttribute("aria-selected","true");
   expect((await focus()).lane).toBe(deleted?"pinned":custom.id);expect(await preference()).toBe(deleted?"pinned":custom.id);
   if(!deleted)await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"]')).toBeVisible();
   expect(activations).toEqual([]);
   if(deleted)break; // The repaired builtin candidate is intentionally persisted.
  }
 } finally {release();}
 if(!deleted) {
  await page.getByRole("button",{name:"Close session overview",exact:true}).click();
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
 }
});
