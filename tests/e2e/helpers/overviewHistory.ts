import type { Page } from "@playwright/test";
/** Fixture a restored main view, not legacy localStorage.open authority. Explicit links still win. */
export async function seedOverviewHistory(page: Page, preferences: Record<string, unknown>, returnSessionId = "mock-current") {
  await page.addInitScript(({ preferences, returnSessionId }) => {
    if (!history.state?.piWebMainView && !new URL(location.href).searchParams.has("sessionId")) {
      const url = new URL(location.href);
      if (returnSessionId) url.searchParams.set("sessionId", returnSessionId);
      history.replaceState({ ...history.state, piWebSessionId: returnSessionId, piWebMainView: { kind: "overview", returnSessionId } }, "", url);
    }
    localStorage.setItem("pi-web.session-overview.v1", JSON.stringify({ version: 1, ...preferences }));
  }, { preferences, returnSessionId });
}
