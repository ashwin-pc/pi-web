import type { Page } from "@playwright/test";
/** A genuine automatic-read origin, not a manual unread-state fixture. */
export async function settleForAutomaticRead(page: Page, sessionId = "mock-current") {
  const refreshed = page.waitForResponse(response => {
    const url = new URL(response.url()); return url.pathname === "/api/messages" && url.searchParams.get("sessionId") === sessionId;
  });
  await page.request.post("/api/mock/event", { data: { type: "agent_event", sessionId, event: { type: "agent_settled" } } });
  await refreshed;
}
