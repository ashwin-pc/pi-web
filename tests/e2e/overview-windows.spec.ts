import { expect, test } from "@playwright/test";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { openAllLaneOverview, showOverviewOptions } from "./helpers/sessionOverview.js";
const since = "2026-01-01T00:00:00.000Z";
test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: ["mock-current", "mock-older", "window-third", "window-fourth"].map(sessionId => ({ sessionId, lane: "pinned", since })) });
  await page.goto("/"); await openAllLaneOverview(page);
});
test("windows never activate conversations; lifecycle retains sessions", async ({ page }) => {
  const opens: string[] = []; page.on("request", request => { if (/\/api\/sessions\/open$|\/session-ui-state\/read$/.test(request.url())) opens.push(request.url()); });
  await expect(page.getByRole("tab", { name: "All lanes", exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: "Parked", exact: true }).click();
  await expect(page.locator('.sessionLaneDrawerSection[data-lane="pinned"]')).toBeHidden();
  await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); expect(opens).toEqual([]);
  // One click makes the window and brings it in front; nothing is asked.
  await page.getByRole("button", { name: "New window", exact: true }).click();
  await expect(page.locator(".sessionNoteEditorBackdrop")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Window 1", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".sessionOverviewButton")).toHaveAttribute("aria-label", "Session overview — Window 1");
  await page.screenshot({ path: `.pi/web/artifacts/overview-complete/windows-${page.viewportSize()!.width}.png` });
  const id = await page.getByRole("tab", { name: "Window 1", exact: true }).getAttribute("data-lane");
  await page.getByRole("button", { name: "Rename window: Window 1", exact: true }).click(); await page.getByRole("textbox", { name: "Rename window" }).fill("Reading"); await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Reading", exact: true })).toHaveAttribute("data-lane", id!);
  page.once("dialog", dialog => dialog.accept()); await page.getByRole("button", { name: "Delete window: Reading", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Reading", exact: true })).toHaveCount(0); await expect(page.getByRole("tab", { name: "Pinned", exact: true })).toHaveAttribute("aria-selected", "true"); expect(opens).toEqual([]);
});
test("snapping preview sizes persist and keep list metadata compact", async ({ page }) => {
  await page.getByRole("button", { name: "Cards", exact: true }).click();
  const slider = page.getByRole("slider", { name: "Preview size" }); await expect(slider).toHaveValue("1");
  await expect(page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionPreviewTranscript')).toBeVisible();
  await page.screenshot({ path: `.pi/web/artifacts/overview-complete/comfortable-${page.viewportSize()!.width}.png` });
  await slider.fill("3"); await expect(slider).toHaveAttribute("aria-valuetext", "Extra large");
  await page.screenshot({ path: `.pi/web/artifacts/overview-complete/extra-large-${page.viewportSize()!.width}.png` });
  await page.reload(); await showOverviewOptions(page); await expect(slider).toHaveValue("3");
  await page.getByRole("button", { name: "List", exact: true }).click(); await expect(slider).toBeHidden();
});
for (const layout of ["Cards", "List"] as const) for (const input of ["mouse", "touch"] as const) test(`${input} ${layout} reorder and cross-window drop`, async ({ page, context }) => {
  await page.getByRole("button", { name: layout, exact: true }).click();
  const card = (id: string) => page.locator(`.sessionLaneDrawerCard[data-session-id="${id}"]`);
  const options = page.getByRole("button", { name: "Options", exact: true });
  if (await options.isVisible()) await options.click();
  const from = await card("mock-current").locator(".sessionLaneDragHandle").boundingBox();
  const target = await card("mock-older").boundingBox(); expect(from).toBeTruthy(); expect(target).toBeTruthy();
  const start = { x: from!.x + from!.width / 2, y: from!.y + from!.height / 2 };
  const end = { x: target!.x + target!.width - 5, y: target!.y + target!.height - 5 };
  const cdp = input === "touch" ? await context.newCDPSession(page) : undefined;
  async function drag(a: {x:number;y:number}, b: {x:number;y:number}) {
    if (cdp) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...a, id: 1 }] }); await page.waitForTimeout(350);
      for (let step = 1; step <= 10; step++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: a.x + (b.x-a.x)*step/10, y: a.y + (b.y-a.y)*step/10, id: 1 }] }); await page.waitForTimeout(20); }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else { await page.mouse.move(a.x,a.y); await page.mouse.down(); await page.mouse.move(b.x,b.y,{steps:10}); await page.mouse.up(); }
  }
  await drag(start,end);
  const entries = async () => (await (await page.request.get("/api/session-ui-state")).json()).sessionUiState.lanes as {sessionId:string;lane:string}[];
  await expect.poll(async () => (await entries()).filter(value => value.lane === "pinned").map(value=>value.sessionId).slice(0,2)).toEqual(["mock-older","mock-current"]);
  const handle = await card("mock-current").locator(".sessionLaneDragHandle").boundingBox(); const tab = await page.getByRole("tab", {name:"Bookmarks",exact:true}).boundingBox();
  await drag({x:handle!.x+15,y:handle!.y+15},{x:tab!.x+tab!.width/2,y:tab!.y+tab!.height/2});
  await expect.poll(async () => (await entries()).find(value=>value.sessionId==="mock-current")?.lane).toBe("bookmarks");
  await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await page.getByRole("tab",{name:"Bookmarks",exact:true}).click(); await expect(card("mock-current")).toBeVisible();
  await page.screenshot({ path: `.pi/web/artifacts/overview-complete/${input}-${layout.toLowerCase()}-moved-${page.viewportSize()!.width}.png` });
  await cdp?.detach();
});
