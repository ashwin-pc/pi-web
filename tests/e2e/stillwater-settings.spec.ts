import { expect, test, type Page } from "@playwright/test";
import { openLauncherAction } from "./helpers/actionLauncher.js";

const storageKey = "pi-web.stillwater.v1";
const panel = (page: Page) => page.locator("#backgroundAppearance");
const control = (page: Page, id: string) => panel(page).locator(`#${id}`);

async function openAppearance(page: Page) {
  await page.locator("#sessionBackground").click();
  await expect(control(page, "sheet")).toBeVisible();
}

async function openNewSession(page: Page) {
  await openLauncherAction(page, "New session");
  await expect(page.locator("#emptyCwdChooser")).toBeVisible();
}

async function storage(page: Page) {
  return page.evaluate((key) => localStorage.getItem(key), storageKey);
}

async function setDim(page: Page, value: number) {
  await control(page, "dim").fill(String(value));
  await expect(control(page, "level")).toHaveText(`${value}%`);
}

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.goto("/");
  await expect(page.locator("#prompt")).toBeVisible();
  await openNewSession(page);
});

test("Background opens a real accessible native modal and Escape cancels with focus restored", async ({
  page,
}, testInfo) => {
  await openAppearance(page);
  const sheet = control(page, "sheet");
  await expect(sheet).toHaveAttribute("aria-labelledby", "title");
  expect(
    await sheet.evaluate(
      (element) => element instanceof HTMLDialogElement && element.open && element.matches(":modal"),
    ),
  ).toBe(true);
  await expect(control(page, "title")).toHaveText("Background");
  await expect(control(page, "close")).toBeFocused();
  await expect(control(page, "lake")).toHaveAttribute("aria-pressed", "true");
  await testInfo.attach("stillwater-background-panel", { body: await sheet.screenshot(), contentType: "image/png" });
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page.locator(testInfo.project.use.hasTouch ? "#sessionBackground" : "#prompt")).toBeFocused();
  expect(await storage(page)).toBeNull();
});

test("Cancel rolls back previews while Done saves browser-local settings across reload", async ({ page }) => {
  await openAppearance(page);
  await setDim(page, 73);
  await control(page, "plain").click();
  await expect(control(page, "plain")).toHaveAttribute("aria-pressed", "true");
  await control(page, "close").click();
  expect(await storage(page)).toBeNull();
  await openAppearance(page);
  await expect(control(page, "dim")).toHaveValue("5");
  await expect(control(page, "lake")).toHaveAttribute("aria-pressed", "true");
  await setDim(page, 61);
  await control(page, "plain").click();
  await control(page, "apply").click();
  expect(JSON.parse((await storage(page))!)).toMatchObject({
    version: 1,
    mode: "plain",
    style: { version: 1, dim: 61 },
  });
  await page.reload();
  await expect(page.locator("#prompt")).toBeVisible();
  if (!(await page.locator("#emptyCwdChooser").isVisible())) await openNewSession(page);
  await openAppearance(page);
  await expect(control(page, "dim")).toHaveValue("61");
  await expect(control(page, "plain")).toHaveAttribute("aria-pressed", "true");
});

test("JSON editing isolates global shortcuts from the prompt and session navigation", async ({ page }, testInfo) => {
  const prompt = page.locator("#prompt");
  await prompt.fill("Do not send or replace this draft.");
  const beforeURL = page.url();
  const beforeTitle = await page.locator("#statusTitle").textContent();
  const beforeTabs = await page
    .locator(".sessionBarTab")
    .evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("data-session-id")));
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      /\/api\/(prompt|sessions\/(new|open|switch))$/.test(new URL(request.url()).pathname)
    )
      mutations.push(request.url());
  });
  await openAppearance(page);
  await control(page, "custom").click();
  const json = control(page, "json");
  await json.fill('{"version":1,"dim":42}');
  await json.focus();
  for (const shortcut of [
    "Control+b",
    "Control+/",
    "Control+k",
    "Control+Enter",
    "Alt+ArrowLeft",
    "Alt+ArrowRight",
    "F2",
  ]) {
    await page.keyboard.press(shortcut);
    await expect(json).toBeFocused();
    await expect(control(page, "sheet")).toBeVisible();
  }
  expect(page.url()).toBe(beforeURL);
  await expect(prompt).toHaveValue("Do not send or replace this draft.");
  await expect(page.locator("#statusTitle")).toHaveText(beforeTitle ?? "");
  expect(
    await page.locator(".sessionBarTab").evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("data-session-id"))),
  ).toEqual(beforeTabs);
  await expect(page.locator("#sessionDrawer")).toBeHidden();
  await expect(page.locator(".shortcutHelp")).toBeHidden();
  expect(mutations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(control(page, "sheet")).toBeHidden();
  await expect(testInfo.project.use.hasTouch ? page.locator("#sessionBackground") : prompt).toBeFocused();
  await expect(prompt).toHaveValue("Do not send or replace this draft.");
});

test("Avatar off hides original identity media without collapsing its geometry and Cancel restores it", async ({
  page,
}) => {
  const media = page.locator("#identityNewSessionMedia");
  await expect(media).toBeVisible();
  const bounds = await media.boundingBox();
  expect(bounds?.width).toBeGreaterThan(0);
  expect(bounds?.height).toBeGreaterThan(0);
  await openAppearance(page);
  await control(page, "mascot").click();
  await expect(control(page, "mascot")).toHaveAttribute("aria-checked", "false");
  await expect(media).toHaveCSS("visibility", "hidden");
  expect(await media.evaluate((element) => getComputedStyle(element).display)).not.toBe("none");
  expect(await media.boundingBox()).toEqual(bounds);
  await control(page, "close").click();
  await expect(media).toHaveCSS("visibility", "visible");
  await expect(media).toBeVisible();
  expect(await storage(page)).toBeNull();
});

test("valid pasted and imported settings preview safely; invalid recipes show errors without changing the scene", async ({
  page,
}) => {
  await openAppearance(page);
  await control(page, "custom").click();
  await control(page, "json").fill('{"version":1,"night":"#19334a","dim":32,"mascot":false}');
  await control(page, "apply").click();
  await expect(control(page, "title")).toHaveText("Background");
  await expect(control(page, "dim")).toHaveValue("32");
  await expect(control(page, "mascot")).toHaveAttribute("aria-checked", "false");
  expect(await storage(page)).toBeNull();
  await control(page, "custom").click();
  await control(page, "recipe").setInputFiles({
    name: "scene.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"version":1,"dim":48,"mascot":true}'),
  });
  await expect(control(page, "title")).toHaveText("Background");
  await expect(control(page, "dim")).toHaveValue("48");
  await control(page, "custom").click();
  for (const text of ['{"version":1,"dim":101}', '{"version":1,"__proto__":{}}', "<script>alert(1)</script>"]) {
    await control(page, "json").fill(text);
    await control(page, "apply").click();
    await expect(control(page, "notice")).toHaveClass(/error/);
    await expect(control(page, "title")).toHaveText("Customize Stillwater");
  }
  await control(page, "recipe").setInputFiles({
    name: "oversize.json",
    mimeType: "application/json",
    buffer: Buffer.alloc(4097, 32),
  });
  await expect(control(page, "notice")).toHaveText("Use a settings file up to 4 KB.");
  await control(page, "recipe").setInputFiles({
    name: "scene.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"version":1,"dim":-1}'),
  });
  await expect(control(page, "notice")).toHaveText("dim must be a whole number from 0 to 100.");
  await control(page, "back").click();
  await expect(control(page, "dim")).toHaveValue("48");
  await control(page, "apply").click();
  expect(JSON.parse((await storage(page))!).style).toMatchObject({ night: "#19334a", dim: 48, mascot: true });
});

test("clipboard denial preserves a selectable settings-only manual brief without sending anything", async ({
  page,
}) => {
  await page.locator("#prompt").fill("Private draft stays here.");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("denied")) },
    });
    document.execCommand = () => false;
  });
  await openAppearance(page);
  await control(page, "custom").click();
  await control(page, "copy").click();
  const manual = control(page, "manual");
  await expect(manual).toBeVisible();
  await expect(manual).toBeFocused();
  const instructions = await manual.inputValue();
  expect(instructions).toContain("Current settings:");
  expect(instructions).not.toContain("Private draft stays here.");
  expect(JSON.parse(instructions.split("Current settings:\n")[1])).toMatchObject({ version: 1, dim: 5 });
  expect(
    await manual.evaluate(
      (element: HTMLTextAreaElement) => element.selectionStart === 0 && element.selectionEnd === element.value.length,
    ),
  ).toBe(true);
  await expect(control(page, "notice")).toHaveText("Select and copy the instructions above.");
  await expect(page.locator("#prompt")).toHaveValue("Private draft stays here.");
});

test("Photo previews are memory-only, reject invalid images, and reload falls back to Stillwater", async ({ page }) => {
  const image = Buffer.from(
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 4;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#345678";
      context.fillRect(0, 0, 4, 4);
      return canvas.toDataURL("image/png").split(",")[1];
    }),
    "base64",
  );
  await openAppearance(page);
  await control(page, "file").setInputFiles({
    name: "photo.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
  });
  await expect(control(page, "notice")).toHaveText("Choose a JPG, PNG or WebP under 24 MB.");
  await expect(control(page, "lake")).toHaveAttribute("aria-pressed", "true");
  await control(page, "file").setInputFiles({
    name: "broken.png",
    mimeType: "image/png",
    buffer: Buffer.from("not an image"),
  });
  await expect(control(page, "notice")).toHaveText("This image could not be opened.");
  await control(page, "file").setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: image });
  await expect(control(page, "photo")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#sessionScene")).toHaveAttribute("data-mode", "photo");
  await expect(control(page, "notice")).toContainText("Photos stay in memory only");
  await expect(page.locator('#sessionScene img[src^="data:image/"]')).toHaveCount(1);
  await control(page, "apply").click();
  const saved = (await storage(page))!;
  expect(JSON.parse(saved).mode).toBe("lake");
  expect(saved).not.toContain("data:image");
  await openAppearance(page);
  await expect(control(page, "photo")).toHaveAttribute("aria-pressed", "true");
  await control(page, "close").click();
  await page.reload();
  await expect(page.locator("#prompt")).toBeVisible();
  if (!(await page.locator("#emptyCwdChooser").isVisible())) await openNewSession(page);
  await openAppearance(page);
  await expect(control(page, "lake")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('#sessionScene img[src^="data:image/"]')).toHaveCount(0);
});
