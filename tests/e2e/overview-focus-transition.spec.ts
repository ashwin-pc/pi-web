import { expect, test, type Page } from "@playwright/test";
import { showOverviewOptions } from "./helpers/sessionOverview.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";

async function observe(page: Page) {
  await page.evaluate(() => {
    const state = window as typeof window & { focusRecords: unknown[] };
    state.focusRecords = [];
    const native = document.startViewTransition.bind(document);
    document.startViewTransition = ((update: () => void) => {
      const record: Record<string, unknown> = { direction: document.documentElement.dataset.overviewDirection, started: performance.now() };
      state.focusRecords.push(record);
      const transition = native(update);
      void transition.ready.then(() => {
        record.ready = true;
        record.rootName = getComputedStyle(document.documentElement).viewTransitionName;
        record.chrome = [".composer", ".sessionBar", "header"].map(selector => {
          const node = document.querySelector(selector); return node ? getComputedStyle(node).viewTransitionName : "absent";
        });
        record.incomingName = getComputedStyle(document.querySelector(document.documentElement.dataset.overviewDirection === "overview" ? ".sessionLaneDrawerBackdrop" : "#messages")!).viewTransitionName;
        record.animations = document.getAnimations().filter(animation => animation.id === "overview-focus-incoming" || (animation.effect as KeyframeEffect)?.pseudoElement?.startsWith("::view-transition")).map(animation => ({
          pseudo: (animation.effect as KeyframeEffect).pseudoElement || animation.id,
          duration: animation.effect?.getTiming().duration,
          easing: [animation.effect?.getTiming().easing, ...(animation.effect as KeyframeEffect).getKeyframes().map(frame => frame.easing)],
          frames: (animation.effect as KeyframeEffect).getKeyframes().map(frame => ({ opacity: frame.opacity, transform: frame.transform })),
        }));
      }, () => { record.skipped = true; });
      void transition.finished.then(() => { record.finished = true; }, () => { record.finished = true; });
      return transition;
    }) as typeof document.startViewTransition;
  });
}
const records = (page: Page) => page.evaluate(() => (window as typeof window & { focusRecords: Array<Record<string, unknown>> }).focusRecords);
async function settled(page: Page, count: number) {
  await expect.poll(async () => (await records(page)).length).toBe(count);
  await expect.poll(async () => (await records(page))[count - 1].finished).toBe(true);
  await expect(page.locator("html")).not.toHaveClass(/overviewFocusTransition/);
}
async function open(page: Page) { await page.getByRole("button", { name: /^Session overview — / }).click(); await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); }
test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: ["mock-current", "mock-older"].map(sessionId => ({ sessionId, lane: "pinned", since: new Date().toISOString() })), sessionUnreadStates: [{ sessionId: "mock-older", unreadAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] });
  await page.goto("/"); await expect(page.locator("#connectionStatus")).toBeHidden();
  await page.emulateMedia({ reducedMotion: "no-preference" }); await observe(page);
});

test("native surfaces retain geometry, exclude chrome, and use exact Focus zoom timing in either direction", async ({ page }) => {
  await page.locator("#prompt").fill("draft survives overview");
  await open(page); await settled(page, 1);
  await page.getByRole("button", { name: "Close session overview" }).click(); await settled(page, 2);
  const trace = await records(page);
  for (const record of trace) {
    expect(record.ready).toBe(true); expect(record.rootName).toBe("none"); expect(record.incomingName).toBe("none"); expect(record.chrome).toEqual(["none", "none", "none"]);
    const animations = record.animations as Array<{ pseudo: string; duration: number; easing: string[]; frames: Array<{ opacity?: string; transform?: string }> }>;
    expect(animations).toHaveLength(2); expect(animations.every(item => item.duration === 230)).toBe(true);
    expect(animations.every(item => item.easing.includes("cubic-bezier(0.2, 0.75, 0.25, 1)"))).toBe(true);
    expect(animations.filter(item => item.pseudo.startsWith("::view-transition-old"))).toHaveLength(1);
    expect(animations.filter(item => item.pseudo === "overview-focus-incoming")).toHaveLength(1);
    expect(animations.some(item => item.pseudo.includes("root") || item.pseudo.startsWith("::view-transition-new"))).toBe(false);
    const transforms = animations.flatMap(item => item.frames.map(frame => frame.transform));
    expect(transforms).toContain(record.direction === "overview" ? "scale(0.955)" : "scale(1.045)");
    expect(animations.find(item => item.pseudo === "overview-focus-incoming")!.frames.every(frame => frame.transform === undefined)).toBe(true);
  }
  await expect(page.locator("#prompt")).toHaveValue("draft survives overview"); await expect(page.locator(".sessionOverviewButton")).toBeFocused();
  const ui = await (await page.request.get("/api/session-ui-state")).json();
  expect(ui.sessionUiState.sessionUnreadStates.some((item: { sessionId: string }) => item.sessionId === "mock-older")).toBe(true);
});

test("missing/filtered cards and list layout retain Focus zoom scale/dissolve without preview reads", async ({ page }) => {
  let count = 0;
  for (const mode of ["missing", "filtered", "list"]) {
    await open(page); await settled(page, ++count);
    if (mode === "missing") await page.getByRole("tab", { name: "Parked", exact: true }).click();
    if (mode === "filtered") await page.getByRole("searchbox", { name: "Search lanes" }).fill("no-session-matches");
    if (mode === "list") {
      await showOverviewOptions(page);
      await page.getByRole("searchbox", { name: "Search lanes" }).clear();
      await page.getByRole("button", { name: "List", exact: true }).click();
      let previewRequests = 0; page.on("request", request => { if (request.url().includes("/api/sessions/response-previews")) previewRequests++; });
      await expect(page.locator(".sessionLaneDrawerPreview:visible")).toHaveCount(0);
      await page.keyboard.press("Escape"); await settled(page, ++count); expect(previewRequests).toBe(0); continue;
    }
    await page.keyboard.press("Escape"); await settled(page, ++count);
  }
  const trace = await records(page); expect(trace.every(item => item.ready)).toBe(true);
  const sessionFrames = trace.filter(item => item.direction === "session").map(item => item.animations);
  expect(sessionFrames[1]).toEqual(sessionFrames[0]); expect(sessionFrames[2]).toEqual(sessionFrames[0]);
});

test("selection transition is ready and finished while session response is held; newer selection owns hydration", async ({ page }) => {
  await open(page); await settled(page, 1);
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/sessions/open", async route => { if (route.request().postDataJSON().sessionId === "mock-older") await held; await route.continue(); });
  try {
    await page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerItem').click();
    await settled(page, 2); expect((await records(page))[1].ready).toBe(true);
    await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
    await expect(page.locator("#messages .message")).toHaveCount(0);
    // A later real tab activation supersedes the held request; no animation owns selection state.
    await page.locator('.sessionBarTab[data-session-id="mock-current"] .sessionBarTabOpen').click();
    release(); await expect(page.locator("#statusTitle")).not.toHaveText("Older mock session");
  } finally { release(); await page.unrouteAll({ behavior: "wait" }); }
});

test("baseline outward message pinch zooms natively; ordinary Ctrl-wheel remains native", async ({ page,context }) => {
  await page.locator("#messages").evaluate(node=>{const events: {type:string;prevented:boolean;count:number}[]=[];(window as unknown as {nativeZoomEvents:typeof events}).nativeZoomEvents=events;for(const type of ["touchstart","touchmove"])document.addEventListener(type,event=>events.push({type,prevented:event.defaultPrevented,count:(event as TouchEvent).touches.length}));});
  const wheel=await page.locator("#messages").evaluate(node=>[90,-90,-2.5].map(deltaY=>{const event=new WheelEvent("wheel",{ctrlKey:true,deltaY,bubbles:true,cancelable:true});node.dispatchEvent(event);return event.defaultPrevented;}));expect(wheel).toEqual([false,false,false]);
  const cdp=await context.newCDPSession(page);await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:2});
  const box=(await page.locator("#messages").boundingBox())!;const x=box.x+box.width/2,y=box.y+Math.min(100,box.height/2);const points=(spread:number)=>[{x:x-spread/2,y,id:1},{x:x+spread/2,y,id:2}];
  await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:points(60)});for(let step=1;step<=6;step++)await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:points(60+step*15)});await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);const events=await page.evaluate(()=>(window as unknown as {nativeZoomEvents:{type:string;prevented:boolean}[]}).nativeZoomEvents);expect(events.some(event=>event.type==="touchmove")).toBe(true);expect(events.every(event=>!event.prevented)).toBe(true);await expect.poll(()=>page.evaluate(()=>visualViewport!.scale)).toBeGreaterThan(1);await cdp.detach();
});

test("pinch directions share the wrapper once, modal Escape is scoped, unsupported and reduced motion are instant", async ({ page }) => {
  await page.locator("#messages").evaluate(node => { for (let i = 0; i < 32; i++) node.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: 2.5, bubbles: true, cancelable: true })); });
  await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await settled(page, 1);
  await expect.poll(async () => page.evaluate(() => performance.now() - Number((window as typeof window & { focusRecords: Array<{ started: number }> }).focusRecords[0].started))).toBeGreaterThan(310);
  await page.locator(".sessionLaneDrawerBody").evaluate(node => { for (let i = 0; i < 32; i++) node.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: -2.5, bubbles: true, cancelable: true })); });
  await settled(page, 2); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  await open(page); await settled(page, 3);
  await showOverviewOptions(page);
  await page.getByRole("button", { name: "Show read", exact: true }).click();
  const actions = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"]').getByRole("button", { name: "Session actions", exact: true });
  await actions.click(); await expect(page.locator(".sessionInspectorBackdrop")).toBeVisible();
  await page.keyboard.press("Escape"); await expect(page.locator(".sessionInspectorBackdrop")).toHaveCount(0);
  await expect(page.locator(".sessionLaneDrawer")).toBeVisible(); await expect(actions).toBeFocused();
  expect(await records(page)).toHaveLength(3);
  await page.keyboard.press("Escape"); await settled(page, 4);
  await page.emulateMedia({ reducedMotion: "reduce" }); await open(page); await page.keyboard.press("Escape");
  expect(await records(page)).toHaveLength(4);
  await page.emulateMedia({ reducedMotion: "no-preference" }); await page.evaluate(() => { Object.defineProperty(document, "startViewTransition", { value: undefined }); });
  await open(page); await page.keyboard.press("Escape"); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0); expect(await records(page)).toHaveLength(4);
});


test("rapid close/open/close skips stale native callbacks without losing the final intent", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await open(page); await settled(page, 1);
  await page.getByRole("button", { name: "Close session overview" }).click();
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  await page.locator(".sessionOverviewButton").click();
  await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  await page.keyboard.press("Escape");
  await settled(page, 4); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  const trace = await records(page); expect(trace.map(item => item.direction)).toEqual(["overview", "session", "overview", "session"]);
  await expect(page.locator(".sessionOverviewButton")).toBeFocused(); expect(errors).toEqual([]);
});


test("initial drawer restoration cannot overwrite user scroll/focus before its first rendering frame", async ({ page }) => {
  await open(page); await settled(page, 1);
  await showOverviewOptions(page);
  await page.getByRole("button", { name: "Show read", exact: true }).click();
  const result = await page.evaluate(async () => {
    document.querySelector<HTMLButtonElement>('.sessionOverviewModes [aria-label="List"]')!.click();
    const body = document.querySelector<HTMLElement>(".sessionLaneDrawerBody")!;
    body.style.maxHeight = "40px"; body.scrollTop = 25; const before = body.scrollTop;
    const search = document.querySelector<HTMLInputElement>('[aria-label="Search lanes"]')!; search.focus({ preventScroll: true });
    await new Promise(requestAnimationFrame);
    return { before, after: body.scrollTop, focused: document.activeElement === search };
  });
  expect(result.before).toBeGreaterThan(0); expect(result.after).toBe(result.before); expect(result.focused).toBe(true);
});


test("immediate real reverse touch pinch interrupts snapshots, without replaying the initiating gesture", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  const pinch = async (selector: string, from: number, to: number) => {
    const target = selector === ".sessionLaneDrawerBody" ? page.locator(".sessionLaneDrawerCard:visible .sessionLaneDrawerItem").first() : page.locator(selector);
    await expect(target).toBeVisible();
    const box = (await target.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + Math.min(100, box.height / 2);
    const points = (spread: number) => [{ x: x - spread / 2, y, id: 1 }, { x: x + spread / 2, y, id: 2 }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(from) });
    for (let i = 1; i <= 6; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(from + (to - from) * i / 6) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await pinch("#messages", 140, 50); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
  await pinch(".sessionLaneDrawerBody", 50, 150); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  await settled(page, 2); expect(await records(page)).toHaveLength(2);
});

test("an immediate post-selection shortcut sees the synchronously activated session, not a stale modal", async ({ page }) => {
  await open(page); await settled(page, 1);
  await showOverviewOptions(page);
  await page.getByRole("button", { name: "Show read", exact: true }).click();
  await page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerItem').click();
  await page.keyboard.press("Control+Shift+ArrowRight");
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  await page.keyboard.press("Control+Shift+ArrowRight");
  await expect(page.locator("#statusTitle")).toHaveText("Current mock session");
});


test("the first real mouse click reaches geometrically stable incoming controls and session cards", async ({ page }) => {
  await page.evaluate(() => {
    const state = window as typeof window & { clickBounds: Array<{ x: number; y: number; width: number; height: number }> }; state.clickBounds = [];
    for (const kind of ["pointerdown", "pointerup"]) for (const capture of [true, false]) document.addEventListener(kind, () => {
      const button = document.querySelector(innerWidth <= 600 ? '.sessionOverviewOptionsToggle' : '[aria-label="Show read"]'); if (!button) return;
      const r = button.getBoundingClientRect(); state.clickBounds.push({ x: r.x, y: r.y, width: r.width, height: r.height });
    }, capture);
  });
  await open(page);
  const mobile = page.viewportSize()!.width <= 600;
  const read = page.getByRole("button", { name: mobile ? "Options" : "Show read", exact: true });
  const controlsBox = (await read.boundingBox())!;
  await expect(page.locator("html")).toHaveClass(/overviewFocusTransition/);
  await page.mouse.click(controlsBox.x + controlsBox.width / 2, controlsBox.y + controlsBox.height / 2);
  await expect(read).toHaveAttribute(mobile ? "aria-expanded" : "aria-pressed", "true");
  const clickBounds = await page.evaluate(() => (window as typeof window & { clickBounds: Array<{ x: number; y: number; width: number; height: number }> }).clickBounds);
  expect(clickBounds).toHaveLength(4); for (const bounds of clickBounds) expect(bounds).toEqual(controlsBox);
  if (mobile) await page.getByRole("button", { name: "Show read", exact: true }).click();
  await page.keyboard.press("Escape"); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
  await open(page);
  const card = page.locator('.sessionLaneDrawerCard[data-session-id="mock-older"] .sessionLaneDrawerItem');
  const cardBox = (await card.boundingBox())!;
  await expect(page.locator("html")).toHaveClass(/overviewFocusTransition/);
  await page.mouse.click(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
  await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
  await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
});


test("exclusive Focus releases outgoing artifact runtime and hydrates the entered conversation", async ({ page }) => {
  await page.route("**/api/messages?*", route => route.fulfill({ json: { messages: [{ role: "assistant", entryId: "focus-artifact-owner", text: "[Preview](/api/artifacts/focus.html)" }, ...Array.from({ length: 20 }, (_, i) => ({ role: "user", entryId: `focus-scroll-${i}`, text: `Scroll context ${i}` }))] } }));
  await page.route("**/api/session-artifacts/*/focus.html", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><button id="counter" onclick="this.textContent=Number(this.textContent)+1">0</button>' }));
  await page.reload(); await expect(page.locator("#connectionStatus")).toBeHidden(); await observe(page);
  const iframe = page.locator(".artifactPreview iframe"); await expect(iframe).toHaveCount(1);
  const retained = await iframe.elementHandle();
  await page.locator(".artifactPreviewShield").click(); await iframe.contentFrame().locator("#counter").click();
  await expect(iframe.contentFrame().locator("#counter")).toHaveText("1");
  await page.locator("#messages").evaluate(node => { node.scrollTop = 80; });
  const composer = await page.locator("#prompt").boundingBox();
  await open(page); await settled(page, 1);
  expect(await retained!.evaluate(node => node.isConnected)).toBe(false);
  await expect(page.locator("#messages")).toBeHidden(); await expect(iframe).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await records(page))[1]?.ready).toBe(true);
  expect(await page.locator("#prompt").boundingBox()).toEqual(composer);
  await settled(page, 2);
  expect(await retained!.evaluate(node => node.isConnected)).toBe(false);
  await expect(iframe).toHaveCount(1); await expect(iframe.contentFrame().locator("#counter")).toHaveText("0");
});


test("mixed persistent-surface and detached-child pinch ends cannot poison the next sequence", async ({page,context})=>{
 const cdp=await context.newCDPSession(page);await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:2});
 const box=(await page.locator("#messages").boundingBox())!;const x=box.x+box.width/2,y=box.y+Math.min(100,box.height/2);
 await page.locator("#messages").evaluate((surface,{x,y})=>{surface.replaceChildren();const child=document.createElement("span");child.textContent="detached contact";Object.assign(child.style,{position:"fixed",left:`${x+55}px`,top:`${y-15}px`,width:"30px",height:"30px",zIndex:"99"});surface.append(child);},{x,y});
 const points=(spread:number)=>[{x:x-spread/2,y,id:1},{x:x+spread/2,y,id:2}];
 await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:points(140)});
 for(let step=1;step<=6;step++)await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:points(140-90*step/6)});
 await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
 await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[points(50)[1]]});
 await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
 const panel=(await page.locator(".sessionLaneDrawerBody").boundingBox())!;const px=panel.x+panel.width/2,py=panel.y+Math.min(100,panel.height/2);
 const fresh=(spread:number)=>[{x:px-spread/2,y:py,id:1},{x:px+spread/2,y:py,id:2}];
 await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:fresh(50)});
 for(let step=1;step<=6;step++)await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:fresh(50+100*step/6)});
 await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);await cdp.detach();
});

for (const variant of ["native", "unsupported", "reduced"]) test(`${variant}: ten immediate real pinch roundtrips never leave a detached-target claim behind`, async ({ page }) => {
  if (variant === "unsupported") await page.evaluate(() => { Object.defineProperty(document, "startViewTransition", { value: undefined }); });
  if (variant === "reduced") await page.emulateMedia({ reducedMotion: "reduce" });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  const pinch = async (selector: string, from: number, to: number) => {
    // Target admitted content, not a lane-heading/control at an arbitrary body
    // coordinate; controls intentionally retain native gesture ownership.
    const target = selector === ".sessionLaneDrawerBody" ? page.locator(".sessionLaneDrawerCard:visible .sessionLaneDrawerItem").first() : page.locator(selector);
    await expect(target).toBeVisible();
    const box = (await target.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + Math.min(100, box.height / 2);
    const points = (spread: number) => [{ x: x - spread / 2, y, id: 1 }, { x: x + spread / 2, y, id: 2 }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(from) });
    for (let i = 1; i <= 6; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: points(from + (to - from) * i / 6) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  for (let round = 0; round < 10; round++) {
    await pinch("#messages", 140, 50); await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
    await pinch(".sessionLaneDrawerBody", 50, 150); await expect(page.locator(".sessionLaneDrawer")).toHaveCount(0);
    await expect(page.locator(".sessionInspectorBackdrop")).toHaveCount(0);
  }
  if (variant === "native") await settled(page, 20);
  expect(await records(page)).toHaveLength(variant === "native" ? 20 : 0);
});
