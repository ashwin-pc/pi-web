import { expect, test } from "@playwright/test";
import { assistantPreview } from "../../server/shared/responsePreview.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { seedOverviewHistory } from "./helpers/overviewHistory.js";

const sources = {
  "preview-text": [{ role: "user", content: "Summarize the launch decision" }, { role: "assistant", content: "## Launch direction\n\nKeep **handoffs fast** and decisions grounded in customer evidence.\n\n- Preserve familiar controls\n- Show recent activity" }],
  "preview-tools": [{ role: "assistant", content: [{ type: "thinking", thinking: "**Inspect the evidence**\nCheck the release notes before deciding." }, { type: "toolCall", id: "call_visual|item_visual", name: "read", arguments: { path: "release.md" } }] }, { role: "toolResult", toolCallId: "call_visual|item_visual", toolName: "read", content: [{ type: "text", text: "Release notes inspected." }], isError: false }, { role: "assistant", content: "The evidence supports a small, focused release." }],
  "preview-report": [{ role: "custom", display: true, customType: "orchestrator", content: "Scout completed the inspection. No blocking issues remain.", details: { presentation: { kind: "expandable-report", label: "Orchestrator", preview: "Scout finished the inspection", tone: "accent" }, workers: [{ sessionId: "worker-scout", name: "Scout", status: "completed" }] } }],
};
for (const width of [320, 390, 1280]) test(`shared minimal preview Cards visual ${width}`, async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Explicit viewport cases cover narrow phones and desktop once");
  await page.setViewportSize({ width, height: 844 }); await page.request.post("/api/mock/reset");
  await seedSessionUiState(page, { lanes: Object.keys(sources).map(sessionId => ({ sessionId, lane: "pinned", since: "2026-01-01T00:00:00.000Z" })) });
  await seedOverviewHistory(page, { lane: "all", layout: "cards", showRead: true });
  await page.route("**/api/sessions/response-previews/subscription", route => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/sessions/response-previews?*", route => {
    const ids = new URL(route.request().url()).searchParams.getAll("id");
    return route.fulfill({ json: { ok: true, previews: Object.fromEntries(ids.map(id => [id, assistantPreview(sources[id as keyof typeof sources])])) } });
  });
  await page.goto("/"); const drawer = page.locator(".sessionLaneDrawer");
  await expect(drawer.locator(".sessionPreviewTranscript")).toHaveCount(3);
  await expect(drawer.locator(".customMessageReport")).toHaveCount(1);
  await expect(drawer.locator(".activitySummary")).toHaveCount(1);
  for (const element of await drawer.locator(".sessionPreviewTranscript").all()) await expect(element).toHaveCSS("transform", "matrix(0.5, 0, 0, 0.5, 0, 0)");
  await expect(drawer).toHaveScreenshot(`overview-preview-${width}.png`, { animations: "disabled" });
});
