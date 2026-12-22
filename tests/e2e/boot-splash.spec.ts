import { expect, test, type Page } from "@playwright/test";

// The static shell in index.html must never paint as unstyled native widgets.
// Without the app stylesheet (a dev server before Vite injects CSS, or a stale
// page whose hashed CSS no longer exists) only the inline boot splash shows.

async function shellState(page: Page) {
  return page.evaluate(() => ({
    background: getComputedStyle(document.documentElement).backgroundColor,
    app: getComputedStyle(document.querySelector("main.app")!).visibility,
    splash: getComputedStyle(document.getElementById("bootSplash")!).display,
  }));
}

test("hides the unstyled shell behind the boot splash and retries once when the app stylesheet fails", async ({ page }) => {
  let documentLoads = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentLoads += 1;
  });
  await page.route("**/assets/*.css", (route) => route.abort());

  await page.goto("/", { waitUntil: "commit" });

  // One automatic reload, then no more: a persistent failure must not loop.
  await expect.poll(() => documentLoads).toBe(2);
  await page.waitForLoadState("domcontentloaded");
  await page.waitForTimeout(1500);
  expect(documentLoads).toBe(2);

  await expect.poll(() => shellState(page)).toEqual({ background: "rgb(26, 26, 26)", app: "hidden", splash: "block" });
  await expect(page.locator("#prompt")).toBeHidden();
});

test("reveals the app and removes the splash once the app stylesheet applies", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#prompt")).toBeVisible();
  const state = await shellState(page);
  expect(state.app).toBe("visible");
  expect(state.splash).toBe("none");
});

test("revalidates HTML and caches hashed assets as immutable", async ({ page }) => {
  const html = await page.request.get("/");
  expect(html.headers()["cache-control"]).toBe("no-cache");

  await page.goto("/");
  const stylesheet = await page.locator('link[rel="stylesheet"][href^="/assets/"]').first().getAttribute("href");
  const asset = await page.request.get(stylesheet!);
  expect(asset.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
});
