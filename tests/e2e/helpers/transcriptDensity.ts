import type { Page } from "@playwright/test";

// Mock reset clears conversations, not the settings shared by tests on a shard.
// Override only this page's density, leaving all other settings and pages alone.
export async function useTranscriptDensity(page: Page, density: "comfortable" | "compact" | "minimal") {
  await page.route("**/api/settings", async route => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const json = await response.json();
    json.settings.appearance.density = density;
    await route.fulfill({ response, json });
  });
}
