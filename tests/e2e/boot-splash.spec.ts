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

function countDocumentLoads(page: Page) {
  const counter = { loads: 0 };
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) counter.loads += 1;
  });
  return counter;
}

const blockAppStylesheets = (page: Page) => page.route("**/assets/*.css", (route) => route.abort());

test("hides the unstyled shell behind the boot splash and retries once when the app stylesheet fails", async ({ page }) => {
  const counter = countDocumentLoads(page);
  await blockAppStylesheets(page);

  await page.goto("/", { waitUntil: "commit" });

  // One automatic reload, then no more: a persistent failure must not loop.
  await expect.poll(() => counter.loads).toBe(2);
  await page.waitForLoadState("domcontentloaded");
  await page.waitForTimeout(1500);
  expect(counter.loads).toBe(2);

  await expect.poll(() => shellState(page)).toEqual({ background: "rgb(26, 26, 26)", app: "hidden", splash: "block" });
  await expect(page.locator("#prompt")).toBeHidden();
});

test("does not reload when the retry marker cannot be stored", async ({ page }) => {
  const counter = countDocumentLoads(page);
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => { throw new DOMException("blocked", "QuotaExceededError"); };
  });
  await blockAppStylesheets(page);

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);

  expect(counter.loads).toBe(1);
  expect((await shellState(page)).app).toBe("hidden");
});

test("keeps the dev server's error overlay readable while the shell is hidden", async ({ page }) => {
  await blockAppStylesheets(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });

  // Vite appends this element to <body> when a module fails to compile.
  const overlay = await page.evaluate(() => {
    const element = document.body.appendChild(document.createElement("vite-error-overlay"));
    return getComputedStyle(element).visibility;
  });

  expect(overlay).toBe("visible");
  expect((await shellState(page)).app).toBe("hidden");
});

test("reveals the app and removes the splash once the app stylesheet applies", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#prompt")).toBeVisible();
  // The splash's root background is gone, so body's background fills the canvas.
  expect(await shellState(page)).toEqual({ background: "rgba(0, 0, 0, 0)", app: "visible", splash: "none" });
});

test("a stylesheet that fails after boot does not reload the session", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#prompt")).toBeVisible();
  const counter = countDocumentLoads(page);

  const failed = await page.evaluate(() => new Promise<boolean>((resolve) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/assets/missing-late-chunk.css";
    link.addEventListener("error", () => resolve(true));
    link.addEventListener("load", () => resolve(false));
    document.head.append(link);
  }));
  expect(failed).toBe(true);
  await page.waitForTimeout(1500);

  expect(counter.loads).toBe(0);
});

test("caches hashed assets as immutable and revalidates everything else", async ({ page }) => {
  for (const path of ["/", "/sw.js", "/new-chat-animation.css", "/avatars/current-pi/still.png"]) {
    const response = await page.request.get(path);
    expect(response.ok(), path).toBe(true);
    expect(response.headers()["cache-control"], path).toBe("no-cache");
  }

  await page.goto("/");
  const stylesheet = await page.locator('link[rel="stylesheet"][href^="/assets/"]').first().getAttribute("href");
  const asset = await page.request.get(stylesheet!);
  expect(asset.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
});
