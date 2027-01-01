import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { openLauncherAction } from "./helpers/actionLauncher.js";
import { artifactRoot, isStacked, openFiles, routeFiles, workspaceRoot } from "./helpers/filesPanel.js";

const session = (page: Page, name: string) => page.locator(`#filesSession [data-artifact-path="${artifactRoot}/${name}"]`);
const row = (page: Page, path: string) => page.locator(`#filesTree [data-path="${path}"]`);
const title = (page: Page) => page.locator("#artifactBrowserPreviewTitle");
const body = (page: Page) => page.locator("#artifactBrowserPreviewBody");
async function toList(page: Page) { if (await isStacked(page) && await page.locator("#artifactBrowserPreviewBack").isVisible()) await page.locator("#artifactBrowserPreviewBack").click(); }

/** Drags one finger sideways over an element. */
async function swipe(page: Page, selector: string, distance: number) {
  const box = (await page.locator(selector).first().boundingBox())!;
  await swipeAt(page, distance < 0 ? box.x + box.width - 60 : box.x + 60, box.y + box.height / 2, distance);
}
async function swipeAt(page: Page, x: number, y: number, distance: number) {
  const client = await page.context().newCDPSession(page);
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let step = 1; step <= 8; step += 1) await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + distance * step / 8, y }] });
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test.beforeEach(async ({ page }) => { await page.request.post("/api/mock/reset"); });

test.describe("Session", () => {
  test("lists what the session linked under the request that led to it, newest first", async ({ page }) => {
    await routeFiles(page);
    await page.goto("/");
    await openLauncherAction(page, "Files");
    await expect(page.locator("#filesPanel")).toHaveAttribute("data-files-lens", "session");
    await expect(page.locator("#filesSessionLens")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#filesSessionLens .filesLensCount")).toHaveText("5");
    await expect(page.locator(".filesGroupTitle")).toHaveText(["Fix what the critic found", "Show me the first version"]);
    await expect(page.locator("#filesSession .filesName")).toHaveText(["latest.png", "report.md", "concept.html", "walkthrough.webm", "brief.pdf"]);

    // Files that no reply links are one tap away, not mixed in.
    const working = page.getByRole("button", { name: "1 working file" });
    await expect(working).toHaveAttribute("aria-expanded", "false");
    await working.click();
    await expect(session(page, "raw.json")).toBeVisible();
    await expect(working).toBeFocused();
  });

  test("next to the list, the newest file is already on screen; on a small screen the list comes first", async ({ page }) => {
    await routeFiles(page);
    await page.goto("/");
    await openFiles(page);
    await expect(session(page, "latest.png")).toBeVisible();
    if (await isStacked(page)) await expect(page.locator("#artifactBrowserPreview")).toBeHidden();
    else await expect(title(page)).toHaveText("latest.png");
  });

  test("a file leads back to the message it came from, and Back returns to the file", async ({ page }) => {
    await routeFiles(page);
    await page.route(/\/api\/messages(?:\?|$)/, (route) => route.fulfill({ json: { messages: [
      { role: "user", entryId: "u1", text: "Show me the first version" },
      ...Array.from({ length: 30 }, (_, index) => ({ role: "assistant", entryId: `f${index}`, text: `Filler ${index}\n\nwith a second line` })),
      { role: "assistant", entryId: "a2", text: "The findings are fixed." },
    ] } }));
    await page.goto("/?sessionId=mock-current");
    await openFiles(page);
    await session(page, "latest.png").click();
    const origin = page.locator(".filesOrigin");
    await expect(origin).toContainText("Fix what the critic found");
    await origin.click();
    const message = page.locator('.message[data-entry-id="a2"]');
    await expect(message).toBeInViewport();
    await expect(message).toBeFocused();
    if (page.viewportSize()!.width > 1024) { await expect(page.locator("#filesPanel")).toBeVisible(); return; }
    await expect(page.locator("#filesPanel")).toBeHidden();
    await page.goBack();
    await expect(page.locator("#filesPanel")).toBeVisible();
    await expect(title(page)).toHaveText("latest.png");
  });

  test("All sessions here groups by session and shows what none of them links", async ({ page }) => {
    await routeFiles(page);
    await page.goto("/");
    await openFiles(page);
    await page.getByRole("button", { name: "All sessions here" }).click();
    await expect(page.locator(".filesGroupTitle")).toHaveText(["Current mock session", "Older mock session", "Not linked from any session"]);
    await session(page, "older.png").click();
    await expect(page.locator("#artifactBrowserPreviewOpen")).toHaveAttribute("href", "/api/session-artifacts/mock-older/older.png");
  });

  test("thumbnails show the images themselves, and the choice is kept", async ({ page }) => {
    await routeFiles(page);
    await page.goto("/");
    await openFiles(page);
    await page.getByRole("button", { name: "Thumbnails" }).click();
    await expect(page.locator(".filesCard").filter({ hasText: "latest.png" }).locator("img")).toHaveAttribute("src", /latest\.png$/);
    await expect(page.locator(".filesCard").filter({ hasText: "report.md" }).locator("strong")).toHaveText("Artifact report");
    const thumbnail = page.locator(".filesCard").filter({ hasText: "concept.html" }).locator("iframe");
    await expect(thumbnail).toHaveAttribute("sandbox", "allow-scripts");
    await expect(thumbnail).toHaveAttribute("inert", "");
    await page.reload();
    await openFiles(page);
    await expect(page.locator(".filesCard").first()).toBeVisible();
  });

  test("a session without artifacts opens on Browse, and a chosen view is remembered for its session", async ({ page }) => {
    await routeFiles(page, { turns: [] });
    await page.goto("/");
    await openFiles(page);
    await expect(page.locator("#filesPanel")).toHaveAttribute("data-files-lens", "browse");
    await expect(row(page, `${workspaceRoot}/README.md`)).toBeVisible();
    await page.locator("#filesSessionLens").click();
    await expect(page.locator("#filesSession")).toContainText("No artifacts yet");
    await page.reload();
    await openFiles(page);
    await expect(page.locator("#filesSession")).toContainText("No artifacts yet");
    await expect(page.locator("#filesPanel")).toHaveAttribute("data-files-lens", "session");
  });

  test("shows pages, Markdown, video and PDF, and the source of what is text", async ({ page }) => {
    await routeFiles(page);
    await page.goto("/");
    await openFiles(page);
    await session(page, "concept.html").click();
    const frame = body(page).locator("iframe");
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    await frame.contentFrame().locator("#interactive").click();
    await expect(frame.contentFrame().locator("#interactive")).toHaveText("Clicked");

    await toList(page);
    await session(page, "report.md").click();
    await expect(body(page).locator("h1")).toHaveText("Artifact report");
    await page.getByRole("button", { name: "Source" }).click();
    await expect(page.locator(".cm-content")).toContainText("A **rendered** project artifact.");

    await toList(page);
    await session(page, "walkthrough.webm").click();
    await expect(body(page).locator("source")).toHaveAttribute("type", "video/webm");
    await expect(page.locator("#filesViewerModes")).toBeHidden();
    await toList(page);
    await session(page, "brief.pdf").click();
    await expect(body(page).locator("iframe")).toHaveAttribute("title", "Preview of brief.pdf");
    await page.locator("#filesViewerPrevious").click();
    await expect(title(page)).toHaveText("walkthrough.webm");
  });

  test("search narrows the session, and working files are included", async ({ page }) => {
    await routeFiles(page);
    await page.goto("/");
    await openFiles(page);
    await page.getByRole("button", { name: "Search", exact: true }).click();
    const search = page.locator(".filesSearch");
    await expect(search).toBeFocused();
    await search.fill("RAW");
    await expect(page.locator("#filesSession .filesName")).toHaveText(["raw.json"]);
    await search.fill("nothing");
    await expect(page.locator("#filesSession")).toContainText("No file with this name");
    await search.press("Escape");
    await expect(page.locator("#filesPanel")).toBeVisible();
    await expect(session(page, "latest.png")).toBeVisible();
  });

  test("fingers can go to the next file and to the message", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "Touch gestures");
    await routeFiles(page);
    await page.goto("/");
    await openFiles(page);
    await session(page, "report.md").click();
    await expect(body(page).locator("h1")).toBeVisible();
    await swipe(page, "#artifactBrowserPreviewBody", -160);
    await expect(title(page)).toHaveText("concept.html");
    await page.goBack();
    await expect(session(page, "latest.png")).toBeVisible();
    // Too short a swipe does nothing, and the row returns to its place.
    await swipe(page, "#filesSession .filesRowGroup", -30);
    await expect(page.locator("#filesPanel")).toBeVisible();
    await expect(page.locator("#filesSession .filesRowGroup").first()).toHaveCSS("transform", "none");
    await expect(page.locator(".filesHint")).toHaveCount(0); // The gesture was used in the viewer.
    await swipe(page, "#filesSession .filesRowGroup", -160);
    await expect(page.locator("#filesPanel")).toBeHidden();
  });

  test("the swipe is explained until it is used, and works on every kind of file", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "Touch gestures");
    await routeFiles(page);
    await page.goto("/");
    await openFiles(page);
    await expect(page.locator(".filesHint")).toContainText("Swipe a file to the left");
    await session(page, "latest.png").click();
    await expect(body(page).locator("img")).toBeVisible();
    // The empty area around a picture belongs to it.
    const image = (await body(page).locator("img").boundingBox())!;
    const area = (await body(page).boundingBox())!;
    expect(image.y - area.y).toBeGreaterThan(80);
    await swipeAt(page, area.x + area.width - 60, area.y + 40, -160);
    await expect(title(page)).toHaveText("report.md");
    await swipe(page, "#artifactBrowserPreviewBody", -160);
    await expect(title(page)).toHaveText("concept.html");
    // A page keeps the touches it gets, so the bar below it leads on.
    await swipe(page, "#filesViewerFoot", -120);
    await expect(title(page)).toHaveText("walkthrough.webm");
    await expect(page.locator("#filesPanel")).toBeVisible();

    // A zoomed picture moves; it does not leave.
    await swipe(page, "#filesViewerFoot", 120);
    await swipe(page, "#filesViewerFoot", 120);
    await swipe(page, "#artifactBrowserPreviewBody", 160);
    await expect(title(page)).toHaveText("latest.png");
    await page.getByRole("button", { name: "Zoom in" }).click();
    await swipe(page, "#artifactBrowserPreviewBody", -160);
    await expect(title(page)).toHaveText("latest.png");
  });

  test("the keyboard keeps its place: back at the row after a file, and at the launcher after the panel", async ({ page }) => {
    await routeFiles(page);
    await page.goto("/");
    await openLauncherAction(page, "Files");
    await session(page, "report.md").focus();
    await page.keyboard.press("Enter");
    await expect(title(page)).toHaveText("report.md");
    if (await isStacked(page)) {
      await page.keyboard.press("Escape");
      await expect(page.locator("#artifactBrowserPreview")).toBeHidden();
    }
    await expect(session(page, "report.md")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("#filesPanel")).toBeHidden();
    await expect(page.locator(".actionLauncherToggle")).toBeFocused();
  });

  test("another session brings its own files, and drops those of the last one", async ({ page }) => {
    await routeFiles(page);
    await page.goto("/?sessionId=mock-current");
    await openFiles(page);
    await expect(session(page, "latest.png")).toBeVisible();
    await page.route("**/api/files/artifacts?**", (route) => new URL(route.request().url()).searchParams.get("sessionId") === "mock-older"
      ? route.fulfill({ json: { ok: true, scope: "session", sessionId: "mock-older", cwd: workspaceRoot, turns: [{ ask: "An older request", askEntryId: "o1", at: "2026-01-01T00:00:00Z", working: [], linked: [{ name: "older.png", path: `${artifactRoot}/older.png`, url: "/api/session-artifacts/mock-older/older.png", size: 1, modified: "2026-01-01T00:00:00Z", entryId: "o2", at: "2026-01-01T00:00:00Z" }] }] } })
      : route.fallback());
    await page.getByRole("button", { name: "All sessions here" }).click();
    await session(page, "older.png").locator("..").locator(".filesRowJump").evaluate((button: HTMLButtonElement) => button.click());
    await expect(page.locator("#statusTitle")).toHaveText("Older mock session");
    await page.keyboard.press("Escape"); // The older message is not in this transcript, so it is shown in a dialog.
    if (!await page.locator("#filesPanel").isVisible()) await openFiles(page);
    await expect(page.locator(".filesGroupTitle")).toHaveText(["An older request"]);
    await expect(page.locator("#filesSessionLens .filesLensCount")).toHaveText("1");
    await expect(session(page, "latest.png")).toHaveCount(0);
  });
});

test.describe("Browse", () => {
  test.beforeEach(async ({ page }) => {
    await routeFiles(page, { turns: [] });
    await page.goto("/");
    await openFiles(page);
    await expect(row(page, `${workspaceRoot}/README.md`)).toBeVisible();
  });

  test("marks what git sees as changed or ignored", async ({ page }) => {
    await expect(row(page, `${workspaceRoot}/src`).locator(".filesChanged")).toBeVisible();
    await expect(row(page, `${workspaceRoot}/dist`)).toHaveClass(/ignored/);
    await expect(page.locator("#filesChangesLens .filesLensCount")).toHaveText("•");
    await row(page, `${workspaceRoot}/src`).click();
    const file = row(page, `${workspaceRoot}/src/app.ts`);
    await expect(file.locator(".gitLetter")).toHaveText("M");
    await page.route("**/api/git/diff?**", (route) => {
      expect(new URL(route.request().url()).searchParams.get("root")).toBe(workspaceRoot);
      return route.fulfill({ json: { ok: true, path: "src/app.ts", staged: false, diff: "diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-old\n+new" } });
    });
    await file.click();
    await expect(page.locator(".cm-content")).toContainText("answer = 42");
    await page.getByRole("button", { name: "Diff" }).click();
    await expect(page.locator(".gitPatchFile")).toBeVisible();
  });

  test("leaves the session's folder, and only shows what is outside it", async ({ page }) => {
    await page.getByRole("button", { name: "Up one folder" }).click();
    await expect(row(page, "/workspace").locator(".filesBranch")).toHaveText("main");
    await expect(page.getByRole("button", { name: "Up one folder" })).toBeDisabled();
    await row(page, "/etc").click();
    await row(page, "/etc/hosts").click();
    await expect(page.locator(".cm-content")).toContainText("localhost");
    await expect(page.locator(".filesViewerNote")).toHaveText("View only");
    await expect(page.locator("#fileSaveButton")).toBeHidden();
    await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
    await toList(page);
    await page.getByRole("button", { name: "Session’s folder" }).click();
    await expect(row(page, `${workspaceRoot}/README.md`)).toBeVisible();
  });

  test("columns show the way to a folder; a small screen shows one at a time", async ({ page }) => {
    await page.getByRole("button", { name: "Columns" }).click();
    const columns = page.locator(".filesColumn");
    await expect(columns).toHaveCount(2);
    await row(page, `${workspaceRoot}/src`).click();
    await expect(columns).toHaveCount(3);
    await expect(row(page, `${workspaceRoot}/src/app.ts`)).toBeVisible();
    await expect(page.locator(".filesCrumbs [aria-current]")).toHaveText("src");
    if (await isStacked(page)) await expect(columns.first()).toBeHidden();
    else await expect(row(page, `${workspaceRoot}/src`)).toHaveClass(/selected/);
    await page.locator(".filesCrumbs").getByRole("button", { name: "workspace" }).click();
    await expect(columns).toHaveCount(2);
  });

  test("the column of the open folder stays in view while folders and git answer late", async ({ page }) => {
    const deep = `${workspaceRoot}/a/b/c/d/e/f`;
    await page.route("**/api/files/tree?**", async (route) => {
      const path = new URL(route.request().url()).searchParams.get("path") || workspaceRoot;
      if (!path.startsWith(`${workspaceRoot}/a`)) return route.fallback();
      await new Promise((resolve) => setTimeout(resolve, 60));
      await route.fulfill({ json: { ok: true, path, entries: path === deep ? [{ name: "end.txt", path: `${path}/end.txt`, kind: "file" }] : [{ name: deep.slice(path.length + 1).split("/")[0], path: deep.slice(0, deep.indexOf("/", path.length + 1) < 0 ? undefined : deep.indexOf("/", path.length + 1)), kind: "directory" }] } });
    });
    let answered = 0;
    await page.route("**/api/files/git?**", async (route) => { await new Promise((resolve) => setTimeout(resolve, 150)); await route.fallback(); answered += 1; });
    await page.getByRole("button", { name: "Columns" }).click();
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.locator(".filesSearch").fill(deep);
    await page.locator(".filesSearch").press("Enter");
    await expect(row(page, `${deep}/end.txt`)).toBeVisible();
    await expect.poll(() => answered).toBe(7);
    await expect(row(page, `${deep}/end.txt`)).toBeInViewport();
    await expect(page.locator(".filesCrumbs [aria-current]")).toHaveText("f");

    // It also is there again after another view was open.
    await page.locator("#filesSessionLens").click();
    await page.locator("#filesBrowseLens").click();
    await expect(row(page, `${deep}/end.txt`)).toBeInViewport();
  });

  test("arrow keys move through the tree", async ({ page }) => {
    await row(page, `${workspaceRoot}/src`).focus();
    await page.keyboard.press("ArrowRight");
    await expect(row(page, `${workspaceRoot}/src/app.ts`)).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(row(page, `${workspaceRoot}/src/app.ts`)).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(row(page, `${workspaceRoot}/src`)).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(row(page, `${workspaceRoot}/src/app.ts`)).toHaveCount(0);
  });

  test("search finds a file below the folder, and a path goes there", async ({ page }) => {
    await page.getByRole("button", { name: "Search", exact: true }).click();
    const search = page.locator(".filesSearch");
    await search.fill("app");
    await expect(page.locator("#filesTree .filesName")).toHaveText(["app.ts"]);
    await expect(page.locator(".filesWhere")).toHaveText("src");
    await search.fill("/etc");
    await search.press("Enter");
    await expect(row(page, "/etc/hosts")).toBeVisible();
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await search.fill("/no/such/place");
    await search.press("Enter");
    await expect(body(page)).toContainText("File not found");
  });

  test("edits and saves a file, and keeps unsaved text when another file opens", async ({ page }) => {
    let saved: Record<string, unknown> | undefined;
    await page.route("**/api/files/write", async (route) => { saved = route.request().postDataJSON(); await route.fulfill({ json: { ok: true, path: saved?.path, size: 1, revision: "r2" } }); });
    await row(page, `${workspaceRoot}/README.md`).click();
    await expect(body(page).locator("h1")).toHaveText("Test workspace");
    await page.getByRole("button", { name: "Source" }).click();
    const save = page.locator("#fileSaveButton");
    await expect(save).toBeHidden();
    await page.locator(".cm-content").selectText();
    await page.keyboard.insertText("# Updated workspace\n");
    await expect(save).toBeVisible();
    // The preview shows the text as it is now, saved or not.
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(body(page).locator("h1")).toHaveText("Updated workspace");

    await toList(page);
    await row(page, `${workspaceRoot}/src`).click();
    await row(page, `${workspaceRoot}/src/app.ts`).click();
    await expect(page.locator(".fileTab")).toHaveText([/README\.md •/, /app\.ts/]);
    await page.locator(".fileTabLabel", { hasText: "README.md" }).click();
    await expect(page.locator(".cm-content:visible")).toContainText("# Updated workspace");
    await save.click();
    await expect.poll(() => saved).toMatchObject({ path: `${workspaceRoot}/README.md`, sessionId: "mock-current", expectedRevision: "r1", content: "# Updated workspace\n" });
    await expect(page.locator(".filesViewerNote")).toHaveText("Saved");
    await expect(page.locator("#fileTabs")).toBeHidden();
  });

  test("text size and line wrapping can be changed", async ({ page }) => {
    await row(page, `${workspaceRoot}/README.md`).click();
    await page.getByRole("button", { name: "Source" }).click();
    const editor = page.locator(".cm-editor");
    const before = await editor.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    await page.getByRole("button", { name: "Larger text" }).click();
    await expect(editor).toHaveCSS("font-size", `${before + 1}px`);
    const wrap = page.getByRole("button", { name: "Wrap long lines" });
    await wrap.click();
    await expect(wrap).toHaveAttribute("aria-pressed", "false");
  });

  test("opening a file does not bring up the keyboard of a touch screen", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "Mobile keyboard behavior");
    await row(page, `${workspaceRoot}/src`).click();
    await row(page, `${workspaceRoot}/src/app.ts`).click();
    await expect(page.locator(".cm-content")).toBeVisible();
    await expect(page.locator(".cm-content")).not.toBeFocused();
  });

  test("a file that cannot be shown says why, in its place", async ({ page }) => {
    await page.unroute("**/api/files/raw?**");
    await page.route("**/api/files/raw?**", (route) => route.fulfill({ status: 403, json: { ok: false } }));
    await row(page, `${workspaceRoot}/preview.png`).click();
    await expect(body(page)).toContainText("The image could not be loaded.");
    await expect(page.locator("#messages")).not.toContainText("could not be loaded");
  });

  test("a finger goes up a column", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "Touch gestures");
    await page.getByRole("button", { name: "Columns" }).click();
    await row(page, `${workspaceRoot}/src`).click();
    await expect(page.locator(".filesCrumbs [aria-current]")).toHaveText("src");
    await expect(row(page, `${workspaceRoot}/src/app.ts`)).toBeVisible();
    await swipe(page, ".filesColumn:last-child", 160);
    await expect(page.locator(".filesCrumbs [aria-current]")).toHaveText("workspace");
  });
});

test("Back leaves a file, then the panel, and Forward returns", async ({ page }) => {
  await routeFiles(page);
  await page.goto("/");
  await openFiles(page);
  const panel = page.locator("#filesPanel");
  await session(page, "concept.html").click();
  await expect(title(page)).toHaveText("concept.html");
  if (await isStacked(page)) {
    await page.goBack();
    await expect(panel).toHaveAttribute("data-files-view", "list");
    await page.goForward();
    await expect(title(page)).toHaveText("concept.html");
    await expect(page.locator("#artifactBrowserPreview")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveAttribute("data-files-view", "list");
  } else {
    // The list never left, so there is nothing to go back to but the conversation.
    await session(page, "report.md").click();
    await expect(title(page)).toHaveText("report.md");
  }
  await page.goBack();
  await expect(panel).toBeHidden();
});

test("a file leaves room for itself: the views belong to the list", async ({ page }) => {
  await routeFiles(page);
  await page.goto("/");
  await openFiles(page);
  await session(page, "report.md").click();
  // Everything that is not the file fits in one row beside a list, and in two on a small screen.
  const share = () => page.locator("#filesPanel").evaluate((panel) => panel.clientHeight - panel.querySelector("#artifactBrowserPreviewBody")!.clientHeight);
  await expect(body(page).locator("h1")).toBeVisible();
  expect(await share()).toBeLessThanOrEqual(await isStacked(page) ? 77 : 37);
  await toList(page);
  await page.locator("#filesBrowseLens").click();
  await expect(row(page, `${workspaceRoot}/README.md`)).toBeVisible();
  await page.locator("#filesSessionLens").click();
  await expect(session(page, "report.md")).toBeVisible();
});

test("the list can be resized and hidden", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Desktop split-pane behavior");
  await routeFiles(page);
  await page.goto("/");
  await openFiles(page);
  const explorer = page.locator(".filesExplorer");
  const before = (await explorer.boundingBox())!.width;
  const box = (await page.locator("#filesTreeResize").boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + 80);
  await page.mouse.down(); await page.mouse.move(box.x + 80, box.y + 80); await page.mouse.up();
  expect((await explorer.boundingBox())!.width).toBeGreaterThan(before + 40);
  await session(page, "report.md").click();
  await page.getByRole("button", { name: "Hide the list" }).click();
  await expect(explorer).toBeHidden();
  // The switches of the list go with it, and the file gets their room.
  await expect(page.locator(".filesLenses")).toBeHidden();
  const [panelBox, bodyBox] = [(await page.locator("#filesPanel").boundingBox())!, (await body(page).boundingBox())!];
  expect(panelBox.height - bodyBox.height).toBeLessThanOrEqual(37);
  expect(panelBox.width - bodyBox.width).toBeLessThanOrEqual(1);
  // It is remembered, but asking for a view shows the list again.
  await page.reload();
  await openFiles(page);
  await expect(explorer).toBeVisible();
  await session(page, "report.md").click();
  await page.getByRole("button", { name: "Hide the list" }).click();
  await page.locator("#messages").click();
  await page.keyboard.press("g");
  await expect(page.locator("#filesPanel")).toHaveAttribute("data-files-lens", "changes");
  await expect(explorer).toBeVisible();
  // Also when that view is the one behind the file.
  await page.getByRole("button", { name: "Hide the list" }).click();
  await page.locator("#artifactBrowserPreview").focus();
  await page.keyboard.press("g");
  await expect(explorer).toBeVisible();
  await page.keyboard.press("g");
  await expect(page.locator("#filesPanel")).toBeHidden();
});

test("a page from an extension does not stay in the way of other views", async ({ page }) => {
  await routeFiles(page);
  await page.request.post("/api/mock/state", { data: { webContributions: [{ version: 1, key: "github", slot: "git-tab", kind: "rendered", title: "GitHub", label: "GitHub" }] } });
  await page.route("**/api/web-contributions/invoke", (route) => route.fulfill({ json: { ok: true, html: "<p>From the extension</p>" } }));
  await page.goto("/");
  await openFiles(page);
  await page.locator("#filesChangesLens").click();
  await page.locator(".gitExtensionTab").click();
  await expect(page.getByText("From the extension")).toBeVisible();
  await expect(page.locator("#artifactBrowserPreview")).toBeHidden();
  await expect(page.locator("#filesCloseButton")).toBeInViewport();
  await page.locator("#filesSessionLens").click();
  await session(page, "report.md").click();
  await expect(body(page).locator("h1")).toBeVisible();
  if (await isStacked(page)) await expect(page.locator(".filesExplorer")).toBeHidden();
  else await expect(page.locator(".filesExplorer")).toBeVisible();
});

test("a file from the conversation leads back to it, and also to the list", async ({ page }) => {
  await routeFiles(page);
  await page.goto("/");
  await page.locator("#prompt").fill("show markdown artifact");
  await page.locator("#promptForm").evaluate((form: HTMLFormElement) => form.requestSubmit());
  await page.locator(".artifactPreview--markdown").getByRole("button", { name: "Open in Artifacts panel" }).click();
  await expect(body(page).locator("h1")).toBeVisible();
  if (!await isStacked(page)) return;
  await page.getByRole("button", { name: "Show the list" }).click();
  await expect(session(page, "latest.png")).toBeVisible();
  await expect(page.locator("#artifactBrowserPreview")).toBeHidden();
});

test("everything about a file can be seen and clicked, however narrow the viewer and long the name", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Sets its own sizes");
  const name = "a-very-long-name-that-says-everything-about-this-document.md";
  const change = { path: `.pi/web/artifacts/${name}`, indexStatus: " ", worktreeStatus: "M", label: "modified", staged: false };
  const { contents, folders } = await routeFiles(page, { turns: [{ ask: "Write it all down, and leave nothing out", askEntryId: "u1", linked: [{ name, entryId: "a1" }] }] });
  folders[workspaceRoot]!.unshift([".pi", "directory"]);
  Object.assign(folders, { [`${workspaceRoot}/.pi`]: [["web", "directory"]], [`${workspaceRoot}/.pi/web`]: [["artifacts", "directory"]], [artifactRoot]: [[name, "file"]] });
  contents[`${artifactRoot}/${name}`] = "# Long";
  await page.route("**/api/files/git?**", (route) => route.fulfill({ json: { ok: true, path: workspaceRoot, repo: { root: workspaceRoot, branch: "main", ahead: 0, behind: 0 }, files: [change], ignored: [], repositories: {} } }));

  /** Names what is missing, cut off, or under something else. */
  const problems = () => page.locator("#filesPanel").evaluate((panel) => {
    const items = [...panel.querySelectorAll<HTMLElement>(".filesViewerHeader button, .filesViewerTools button, .filesViewerActions > *, .filesOrigin, .filesClose")].filter((item) => item.getClientRects().length);
    const names = items.map((item) => item.title.split("\n")[0] || item.textContent!);
    const covered = items.filter((item) => {
      const box = item.getBoundingClientRect();
      const inset = 3;
      return [[box.left + inset, box.top + box.height / 2], [box.right - inset, box.top + box.height / 2]].some(([x, y]) => !item.contains(document.elementFromPoint(x!, y!)));
    }).map((item) => item.title || item.textContent!);
    const title = panel.querySelector("#artifactBrowserPreviewTitle")!.getBoundingClientRect();
    return [...["Preview", "Source", "Diff", "Save", "Show in conversation", "Open in a new tab", "Download", "Close files"].filter((name) => !names.includes(name)).map((name) => `no ${name}`),
      ...covered.map((name) => `covered: ${name}`), ...(title.width < 24 ? ["no room for the name"] : [])];
  });
  // The browser reports a new width before it paints the next frame, and the rows follow then. Nobody sees the moment before.
  const settled = async (where: string) => {
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    expect(await problems(), where).toEqual([]);
  };
  for (const [width, height] of [[772, 702], [702, 772], [640, 700], [393, 852], [360, 740], [852, 393], [1100, 800], [1440, 860]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await openFiles(page);
    await page.locator("#filesBrowseLens").click();
    for (const step of [".pi", ".pi/web", ".pi/web/artifacts", `.pi/web/artifacts/${name}`]) await row(page, `${workspaceRoot}/${step}`).click();
    await page.getByRole("button", { name: "Source" }).click();
    await page.locator(".cm-content").click();
    await page.keyboard.type("x");
    await expect(page.locator("#fileSaveButton")).toBeVisible();
    await settled(`${width}x${height}, tree`);
    if (await isStacked(page)) continue;

    await page.getByRole("button", { name: "Columns" }).click();
    await settled(`${width}x${height}, columns`);
    const divider = (await page.locator("#filesTreeResize").boundingBox())!;
    await page.mouse.move(divider.x + 2, height - 40);
    await page.mouse.down();
    await page.mouse.move(width - 20, height - 40, { steps: 4 });
    await page.mouse.up();
    await settled(`${width}x${height}, list as wide as it goes`);
    await page.getByRole("button", { name: "Hide the list" }).click();
    await settled(`${width}x${height}, no list`);
  }
});

test("viewport-fit=cover protects every edge of full-screen browser panels", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "Full-screen Chromium panels");
  const insets = { top: 32, right: 19, bottom: 14, left: 23 };
  const client = await page.context().newCDPSession(page);
  // Chromium's newer CDP override exercises real env() values, in addition to
  // the cross-browser custom-property emulation in ios-safe-area.spec.ts.
  await client.send("Emulation.setSafeAreaInsetsOverride" as never, { insets } as never);
  await routeFiles(page);
  await page.goto("/");
  await openFiles(page);
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/);
  for (const [edge, size] of Object.entries(insets)) {
    await expect(page.locator("#filesPanel")).toHaveCSS(`padding-${edge}`, `${size}px`);
  }
  const close = await page.locator("#filesCloseButton").boundingBox();
  expect(close!.x).toBeGreaterThanOrEqual(insets.left);
  expect(close!.y).toBeGreaterThanOrEqual(insets.top);
  expect(close!.x + close!.width).toBeLessThanOrEqual(page.viewportSize()!.width - insets.right);
  expect(close!.y + close!.height).toBeLessThanOrEqual(page.viewportSize()!.height - insets.bottom);
});

test("nothing is wider than the panel on the screens of a foldable", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Sets its own sizes");
  await routeFiles(page);
  for (const [width, height, layout] of [[393, 916, "stacked"], [916, 393, "split"], [840, 757, "split"], [757, 840, "split"]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await openFiles(page);
    await expect(page.locator("#filesPanel")).toHaveAttribute("data-files-layout", layout);
    for (const lens of ["#filesSessionLens", "#filesBrowseLens", "#filesChangesLens"]) {
      await page.locator(lens).click();
      const outside = await page.locator("#filesPanel").evaluate((panel) => [...panel.querySelectorAll<HTMLElement>("button, a")].filter((item) => {
        const box = item.getBoundingClientRect();
        return box.width > 0 && !item.closest(".filesCrumbs, .filesList--columns") && (box.right > innerWidth + 1 || box.left < -1 || box.bottom > innerHeight + 1 && !item.closest(".filesExplorer"));
      }).map((item) => item.id || item.textContent));
      expect(outside, `${width}x${height} ${lens}`).toEqual([]);
    }
  }
});

test("the server shows any file, runs none of them as pi-web, and writes only in the session's folder", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The server does not depend on the screen");
  const outside = await mkdtemp(join(tmpdir(), "pi-web-outside-"));
  try {
    const file = join(outside, "page.html");
    await writeFile(file, "<script>parent.location = '/'</script>");
    const query = (path: string) => `sessionId=mock-current&path=${encodeURIComponent(path)}`;
    const raw = await page.request.get(`/api/files/raw?${query(file)}`);
    expect(raw.status()).toBe(200);
    expect(raw.headers()["content-security-policy"]).toBe("sandbox allow-scripts");
    expect(raw.headers()["x-content-type-options"]).toBe("nosniff");
    expect(raw.headers()["cross-origin-resource-policy"]).toBe("same-origin");
    const part = await page.request.get(`/api/files/raw?${query(file)}`, { headers: { range: "bytes=0-7" } });
    expect([part.status(), await part.text()]).toEqual([206, "<script>"]);
    expect((await page.request.get(`/api/files/raw?${query(outside)}`)).status()).toBe(400);
    expect((await page.request.get(`/api/files/raw?${query(join(outside, "missing"))}`)).status()).toBe(404);
    const read = await (await page.request.get(`/api/files/read?${query(file)}`)).json();
    expect(read.readOnly).toBe(true);
    const write = await page.request.put("/api/files/write", { data: { sessionId: "mock-current", path: file, content: "changed", expectedRevision: read.revision } });
    expect(write.status()).toBe(403);
    expect(await (await page.request.get("/api/files/artifacts?sessionId=mock-current")).json()).toMatchObject({ ok: true, scope: "session" });
    expect((await page.request.get("/api/files/artifacts?sessionId=unknown")).status()).toBe(404);
  } finally { await rm(outside, { recursive: true, force: true }); }
});

test("an SVG is shown as a picture and never runs as pi-web, wherever it is", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The server does not depend on the screen");
  const outside = await mkdtemp(join(tmpdir(), "pi-web-svg-"));
  // The mock server works in this checkout, and git ignores its artifacts.
  const inside = join(".pi/web/artifacts", `svg-${process.pid}`);
  await mkdir(inside, { recursive: true });
  try {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="gold"/><script>
      document.documentElement.setAttribute("data-ran", "yes");
      try { localStorage.setItem("svg-was-here", "yes"); } catch {}
    </script></svg>`;
    for (const folder of [inside, outside]) await writeFile(join(folder, "picture.svg"), svg);
    await page.goto("/");
    for (const path of [join(inside, "picture.svg"), join(outside, "picture.svg")]) {
      const url = `/api/files/image?${new URLSearchParams({ sessionId: "mock-current", path })}`;
      const response = await page.request.get(url);
      expect(response.status(), path).toBe(200);
      expect(response.headers(), path).toMatchObject({
        "content-type": "image/svg+xml", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin", "content-security-policy": "sandbox",
      });
      // In the page it is still a picture.
      expect(await page.evaluate(async (source) => {
        const image = new Image();
        image.src = source;
        await image.decode();
        return [image.naturalWidth, image.naturalHeight];
      }, url), path).toEqual([20, 10]);
      // In a tab of its own, its script does not run and cannot reach what belongs to pi-web.
      const tab = await page.context().newPage();
      await tab.goto(url);
      expect(await tab.evaluate(() => [document.documentElement.getAttribute("data-ran"), self.origin]), path).toEqual([null, "null"]);
      await tab.close();
      expect(await page.evaluate(() => localStorage.getItem("svg-was-here")), path).toBeNull();
    }
  } finally {
    await rm(outside, { recursive: true, force: true });
    await rm(inside, { recursive: true, force: true });
  }
});

test("an artifact opened in a tab of its own works, but not as pi-web", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The server does not depend on the screen");
  // The mock server works in this checkout, and git ignores its artifacts.
  const folder = `own-tab-${process.pid}`;
  const directory = join(".pi/web/artifacts", folder);
  await mkdir(directory, { recursive: true });
  const attack = `
    let storage = "blocked", shell = "blocked";
    try { storage = localStorage.getItem("private") } catch {}
    const body = JSON.stringify({ command: "id" });
    // The second kind is sent without asking the server first, and its answer cannot be read. It must be refused all the same.
    const blind = fetch("/api/shell", { method: "POST", mode: "no-cors", body }).catch(() => {});
    fetch("/api/shell", { method: "POST", headers: { "content-type": "application/json", "x-pi-web-client-id": "artifact" }, body })
      .then((response) => response.text()).then((text) => { shell = text }, () => {})
      .then(() => blind).finally(() => document.documentElement.setAttribute("data-result", JSON.stringify([self.origin, storage, shell])));`;
  try {
    await writeFile(join(directory, "page.html"), `<!doctype html><title>Report</title><button onclick="this.textContent='Clicked'">Ready</button><a href="/?from=artifact" target="_blank">pi-web</a><script>${attack}</script>`);
    await writeFile(join(directory, "picture.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><script><![CDATA[${attack}]]></script></svg>`);
    await writeFile(join(directory, "paper.pdf"), "%PDF-1.4\n%%EOF");
    await page.goto("/");
    await page.evaluate(() => localStorage.setItem("private", "secret"));

    for (const root of ["/api/artifacts", "/api/session-artifacts/mock-current"]) {
      for (const name of ["page.html", "picture.svg"]) {
        const url = `${root}/${folder}/${name}`;
        const tab = await page.context().newPage();
        const ran: number[] = [];
        tab.on("response", (response) => { if (response.url().endsWith("/api/shell") && response.request().method() === "POST") ran.push(response.status()); });
        const response = (await tab.goto(url))!;
        expect(response.headers()["x-content-type-options"], url).toBe("nosniff");
        await expect(tab.locator(":root"), url).toHaveAttribute("data-result", JSON.stringify(["null", "blocked", "blocked"]));
        await expect.poll(() => ran, `${url} must not run a command`).toEqual([403]);
        if (name === "page.html") {
          await tab.getByRole("button").click();
          await expect(tab.getByRole("button")).toHaveText("Clicked");
          // Links to other pages still open, and those are not held back by the artifact's limits.
          const [popup] = await Promise.all([tab.waitForEvent("popup"), tab.getByRole("link").click()]);
          await expect(popup.locator("#prompt")).toBeVisible();
          await popup.close();
        }
        await tab.close();
      }
      // The browser's PDF viewer does not start in a sandbox.
      expect((await page.request.get(`${root}/${folder}/paper.pdf`)).headers()["content-security-policy"]).toBeUndefined();
      // A media player still gets the part it asks for.
      const part = await page.request.get(`${root}/${folder}/page.html`, { headers: { range: "bytes=0-14" } });
      expect([part.status(), await part.text()]).toEqual([206, "<!doctype html>"]);
    }

    // The panel shows it as before.
    await openFiles(page);
    await page.locator("#filesBrowseLens").click();
    for (const step of [".pi", ".pi/web", ".pi/web/artifacts", `.pi/web/artifacts/${folder}`, `.pi/web/artifacts/${folder}/page.html`]) await page.locator(`#filesTree [data-path$="/${step}"]`).click();
    await expect(body(page).locator("iframe").contentFrame().getByRole("button")).toHaveText("Ready");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("only the panel's own icons have the size of an icon; drawings keep theirs", async ({ page }) => {
  const { contents } = await routeFiles(page);
  contents[`${artifactRoot}/report.md`] = "# Plan\n\n```mermaid\nflowchart LR\n  A[Read the plan] --> B[Build it] --> C[Check it]\n```\n";
  await page.request.post("/api/mock/state", { data: { webContributions: [{ version: 1, key: "chart", slot: "git-tab", kind: "rendered", title: "Chart", label: "Chart" }] } });
  await page.route("**/api/web-contributions/invoke", (route) => route.fulfill({ json: { ok: true, html: '<svg id="chart" width="120" height="80"><rect width="120" height="80" fill="teal"/></svg>' } }));
  await page.goto("/");
  await openFiles(page);
  await session(page, "report.md").click();
  const diagram = body(page).locator(".mermaidDiagram > svg");
  await expect(diagram).toBeVisible({ timeout: 15_000 });
  expect((await diagram.boundingBox())!.width).toBeGreaterThan(150);
  const icons = await page.locator("#filesPanel").evaluate((panel) => [...panel.querySelectorAll("button svg, a svg")]
    .filter((icon) => icon.getClientRects().length && !icon.closest("#artifactBrowserPreviewBody"))
    .map((icon) => icon.getBoundingClientRect().width));
  expect(icons.length).toBeGreaterThan(4);
  expect(Math.max(...icons)).toBeLessThanOrEqual(15);

  await toList(page);
  await page.locator("#filesChangesLens").click();
  await page.locator(".gitExtensionTab").click();
  const chart = (await page.locator("#chart").boundingBox())!;
  expect([chart.width, chart.height]).toEqual([120, 80]);
});
