import { showOverviewOptions } from "./helpers/sessionOverview.js";
import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { simplifyMessage } from "../../server/session/projection.js";
import { assistantPreview } from "../../server/shared/responsePreview.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
const report = { role: "custom", entryId: "report", customType: "orchestrator", text: "Scout completed the inspection", details: { private: "PRIVATE_DETAIL", presentation: { kind: "expandable-report", label: "Orchestrator", preview: "Scout finished", tone: "accent" }, workers: [{ sessionId: "worker-scout", name: "Scout", status: "completed" }] } };
const opaqueFailure = JSON.stringify({ signature: "PRIVATE_SIGNATURE", technical: { token: "PRIVATE_TOKEN" } });
const checkpoint = SessionManager.inMemory();
checkpoint.appendMessage({ role: "system", content: "CHECKPOINT SYSTEM", timestamp: 1 } as any);
checkpoint.appendCompaction("SDK COMPACTION SUMMARY", null, 4200);
const fixtures = [
  { name: "raw-branch-summary", messages: [{ role: "branchSummary", summary: "LATEST BRANCH SUMMARY", fromId: "branch-origin", timestamp: 1 }], selector: ".message.system", compare: [".body"] },
  { name: "sdk-compaction-checkpoint", messages: checkpoint.buildSessionContext().messages, selector: ".message", compare: [".body"] },
  { name: "orchestrator", messages: [report], selector: ".customMessageReport", compare: [".customMessageReportLabel", ".customMessageReportPreview"] },
  { name: "worker-error-refs-only", messages: [{ ...report, text: "", details: { workers: [{ sessionId: "worker-scout", name: "Scout", status: "error" }] } }], selector: ".customMessageReport", compare: [".customMessageReportLabel", ".customMessageReportPreview"] },
  { name: "aborted-canonical-projection", messages: [simplifyMessage({ role: "assistant", content: [{ type: "text", text: "Partial response" }], stopReason: "aborted" })!], selector: ".runtimeErrorCard", compare: [".toolCardName", ".toolCardSubtitle"] },
  { name: "opaque-assistant-error", messages: [{ role: "assistant", isError: true, text: opaqueFailure, raw: { role: "assistant", errorMessage: opaqueFailure, stopReason: "error" } }], selector: ".runtimeErrorCard", compare: [".toolCardName"] },
  ...(["user", "system", "unknown"] as const).flatMap(role => [undefined, "", opaqueFailure].map((text, index) => ({ name: `opaque-${role}-fallback-${index}`, messages: [{ role, isError: true, text, raw: { role, content: [{ type: "text", text: "Explicit visible content" }], errorMessage: opaqueFailure } }], selector: `.message.${role === "user" ? "user" : "system"}.error`, compare: [] as string[] }))),
  { name: "opaque-custom-metadata", messages: [{ role: "custom", display: true, customType: "orchestrator", text: "", isError: true, details: { workers: [{ sessionId: "safe-worker", name: "Scout" }] }, raw: { role: "custom", content: [], errorMessage: opaqueFailure } }], selector: ".customMessageReport", compare: [".customMessageReportLabel", ".customMessageReportPreview"] },
  { name: "opaque-assistant-derived-suffix", messages: [{ role: "assistant", isError: false, text: "", raw: { role: "assistant", content: [{ type: "text", text: '{"signature":' }], errorMessage: opaqueFailure } }], selector: ".message.assistant", compare: [] as string[] },
  { name: "assistant-error", messages: [{ role: "assistant", isError: true, text: "Throttling error (429)", raw: { role: "assistant", errorMessage: "429 Rate limited", stopReason: "error" } }], selector: ".runtimeErrorCard", compare: [".toolCardName", ".toolCardSubtitle"] },
  { name: "tool-worker-refs", messages: [{ role: "toolResult", toolName: "sessions_spawn", toolCallId: "worker-call", text: "Spawned Scout", isError: false, raw: { role: "toolResult", content: [{ type: "text", text: "Spawned Scout" }], details: { workers: [{ sessionId: "worker-scout", name: "Scout", status: "running" }] } } }], selector: ".activitySummary", compare: [".activitySummaryToggle", ".activitySessionRefs > .activitySessionLink"] },
  { name: "structured-tool-error", messages: [{ role: "toolResult", toolName: "read", toolCallId: "read-call", text: "Read failed", isError: true, details: { error: { type: "PermissionError", message: "Could not read file", suggestion: "Check permissions", technical: "PRIVATE_TECH" } }, raw: { role: "toolResult", content: [{ type: "text", text: "Read failed" }] } }], selector: ".toolCard--error:not(.runtimeErrorCard)", compare: [".toolCardName", ".toolCardSubtitle", ".toolCardErrorSummary"] },
  { name: "system-error", messages: [{ role: "system", text: "System failure", isError: true }], selector: ".message.system.error", compare: [".body"] },
  { name: "user-error", messages: [{ role: "user", text: "Request failure", isError: true }], selector: ".message.user.error", compare: [".body"] },
  { name: "unknown", messages: [{ role: "unknown", originalRole: "adapter-note", text: "Future adapter message" }], selector: ".message.system", compare: [".body"] },
  { name: "compaction", messages: [{ role: "compactionSummary", text: "Context compacted from 4,200 tokens.\n\nPrior context", raw: { role: "compactionSummary", tokensBefore: 4200, summary: "Prior context" } }], selector: ".message.compaction", compare: [".body"] },
  { name: "terminal-retry", messages: [1, 2, 3].map(() => ({ role: "assistant", isError: true, text: "Throttling error (429)", raw: { role: "assistant", errorMessage: "429 Rate limited", stopReason: "error" } })), selector: ".runtimeErrorCard", compare: [".toolCardName", ".toolCardSubtitle"] },
  { name: "aborted-hidden-custom", messages: [{ role: "assistant", isError: false, text: "Partial\n\nResponse was aborted.", raw: { role: "assistant", content: [{ type: "text", text: "Partial" }], stopReason: "aborted" } }, { role: "custom", display: false, text: "PRIVATE_BOOKKEEPING", customType: "internal" }], selector: ".runtimeErrorCard", compare: [".toolCardName", ".toolCardSubtitle"] },
  { name: "terminal-hidden-custom", messages: [...[1, 2, 3].map(() => ({ role: "assistant", isError: true, text: "Throttling error (429)", raw: { role: "assistant", errorMessage: "429 Rate limited", stopReason: "error" } })), { role: "custom", display: false, text: "PRIVATE_BOOKKEEPING", customType: "internal" }], selector: ".runtimeErrorCard", compare: [".toolCardName", ".toolCardSubtitle"] },
  { name: "aborted", messages: [{ role: "assistant", isError: false, text: "Partial\n\nResponse was aborted.", raw: { role: "assistant", content: [{ type: "text", text: "Partial" }], stopReason: "aborted" } }], selector: ".runtimeErrorCard", compare: [".toolCardName", ".toolCardSubtitle"] },
];
for (const fixture of fixtures) test(`canonical saved minimal session versus passive preview: ${fixture.name}`, async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.route("**/api/settings", route => route.request().method() === "GET" ? route.fulfill({ json: { settings: { appearance: { density: "minimal" } } } }) : route.continue());
  await page.route("**/api/messages?*", route => route.fulfill({ json: { messages: fixture.messages.filter(message => !(message.role === "custom" && "display" in message && message.display === false)) } }));
  const preview = assistantPreview(fixture.messages);
  const publication = preview;
  await page.route("**/api/sessions/response-previews?*", async route => { const response = await route.fetch(); const body = await response.json(); body.previews["mock-current"] = publication; await route.fulfill({ response, json: body }); });
  await page.goto("/"); await expect(page.locator("#connectionStatus")).toBeHidden();
  const count = ["aborted-canonical-projection", "opaque-assistant-derived-suffix", "sdk-compaction-checkpoint"].includes(fixture.name) ? 2 : 1;
  const main = page.locator(`#messages ${fixture.selector}`); await expect(main).toHaveCount(count);
  const baseline = await Promise.all(fixture.compare.map(selector => main.locator(selector).allTextContents()));
  await seedSessionUiState(page, { lanes: [{ sessionId: "mock-current", lane: "pinned", since: new Date().toISOString() }] });
  const fullText = await main.allTextContents();
  const fullRefsStatus = fixture.name === "tool-worker-refs" ? await main.locator(".activitySessionRefs > .activitySessionLink").first().getAttribute("data-status") : null;
  const fullRefs = await main.first().getAttribute("data-session-refs");
  const fullClass = await main.first().getAttribute("class");
  await page.getByRole("button", { name: /^Session overview — / }).click(); await showOverviewOptions(page); await page.getByRole("button", { name: "Show read", exact: true }).click();
  const card = page.locator('.sessionLaneDrawerCard[data-session-id="mock-current"] .sessionLaneDrawerPreview');
  const passive = card.locator(fixture.selector); await expect(passive).toHaveCount(count);
  for (let index = 0; index < fixture.compare.length; index++) await expect(passive.locator(fixture.compare[index])).toHaveText(baseline[index]);
  if (fixture.name === "structured-tool-error") {
    expect(baseline[0]).toEqual(["read"]);
    await expect(passive.locator(".toolCardName")).toHaveText("read");
    // No arguments were supplied: neither surface should invent an invocation.
    expect(baseline[1]).toEqual([]);
    await expect(passive.locator(".toolCardSubtitle")).toHaveCount(0);
    await expect(passive.locator(".toolCardErrorSummary")).toHaveText("Could not read file · Check permissions");
    await expect(passive.locator(".toolCardErrorSummary")).toHaveAttribute("title", "Could not read file · Check permissions");
    // Overview uniformly scales the transcript to 50%; its layout row stays 30px.
    await expect(passive).toHaveCSS("height", "30px");
    await expect(passive.locator(".toolCardErrorSummary")).toHaveCSS("font-size", "11px");
    const widths = await passive.evaluate((card) => ({
      label: card.querySelector(".toolCardLabel")!.getBoundingClientRect().width,
      name: card.querySelector(".toolCardName")!.getBoundingClientRect().width,
      error: card.querySelector(".toolCardErrorSummary")!.getBoundingClientRect().width,
    }));
    expect(widths.label).toBeLessThanOrEqual(widths.name + 1);
    expect(widths.error).toBeGreaterThan(widths.label * 2);
  }
  if (fixture.name === "opaque-assistant-error") { expect(fullText.join(" ")).toContain("PRIVATE_SIGNATURE"); await expect(passive.locator(".toolCardSubtitle")).toHaveText("Assistant error (details omitted)"); }
  if (["opaque-user-fallback-", "opaque-system-fallback-", "opaque-unknown-fallback-"].some(prefix => fixture.name.startsWith(prefix))) { expect(fullText.join(" ")).toContain("PRIVATE_SIGNATURE"); await expect(passive.locator(".body")).toHaveText("Assistant error (details omitted)"); }
  if (fixture.name === "opaque-assistant-derived-suffix") { expect(fullText.join(" ")).toContain("PRIVATE_SIGNATURE"); await expect(passive.nth(0).locator(".body")).toContainText('{"signature":'); await expect(passive.nth(1).locator(".body")).toHaveText("Assistant error (details omitted)"); }
  if (fixture.name === "tool-worker-refs") expect(await passive.locator(".activitySessionLink").getAttribute("data-status")).toBe(fullRefsStatus);
  if (fixture.name.startsWith("worker") || fixture.name === "orchestrator") {
    expect(await passive.getAttribute("data-session-refs")).toBe(fullRefs);
    expect((await passive.getAttribute("class"))?.includes(" error")).toBe(fullClass?.includes(" error"));
  }
  expect(await card.locator("a,button,details,img,iframe,video,audio,[src],[href],[onclick],[tabindex]").count()).toBe(0);
  expect(await card.textContent()).not.toMatch(/PRIVATE_DETAIL|PRIVATE_TECH|PRIVATE_SIGNATURE|PRIVATE_TOKEN/);
  if (fixture.name === "orchestrator") await page.screenshot({ animations: "disabled", path: `.pi/web/artifacts/orchestrator-parity-${test.info().project.name}.png` });
});
test("live report uses the same stateless report renderer before/after completion and next-message boundary", async ({ page }) => {
  const bundle = await build({ stdin: { contents: 'export { renderTranscriptPreview } from "./src/sessions/transcriptPreview.ts"; export { renderCustomMessageReport } from "./src/messages/customMessageReports.ts"; export { renderStandaloneMarkdown } from "./src/markdown/render.ts"; export { applyPreviewEvent } from "./server/shared/previewFold.ts";', resolveDir: process.cwd() }, bundle: true, write: false, format: "esm", platform: "browser", external: ["mermaid", "katex"] });
  await page.route("**/__semantic-harness.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text })); await page.goto("/");
  const result = await page.evaluate(async report => {
    const url = "/__semantic-harness.js"; const api = await import(url);
    const root = document.createElement("div"); document.body.append(root);
    const main = api.renderCustomMessageReport(report, { markdown: { renderAssistantMarkdown: (el: HTMLElement, text: string) => api.renderStandaloneMarkdown(el, text, { mode: "passive", sessionId: "owner" }) } }); root.append(main);
    const passive = document.createElement("div"); root.append(passive); let preview = api.applyPreviewEvent(undefined, { type: "agent_start" });
    const stages = [];
    for (const event of [{ type: "message_start", message: { ...report, content: report.text } }, { type: "message_end", message: { ...report, content: report.text } }, { type: "agent_settled" }, { type: "message_start", message: { role: "user", content: "Next request" } }]) {
      preview = api.applyPreviewEvent(preview, event) ?? preview; api.renderTranscriptPreview(passive, preview, "owner");
      const card = passive.querySelector(".customMessageReport"); stages.push({ count: passive.querySelectorAll(".customMessageReport").length, label: card?.querySelector(".customMessageReportLabel")?.textContent, summary: card?.querySelector(".customMessageReportPreview")?.textContent, refs: card?.getAttribute("data-session-refs") });
    }
    const baseline = { label: main.querySelector(".customMessageReportLabel")?.textContent, summary: main.querySelector(".customMessageReportPreview")?.textContent, refs: main.getAttribute("data-session-refs") }; root.remove(); return { stages, baseline };
  }, report);
  for (const stage of result.stages) expect(stage).toEqual({ count: 1, ...result.baseline });
});
