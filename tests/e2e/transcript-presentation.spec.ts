import { expect, test } from "@playwright/test";
import { build } from "esbuild";

test("passive markdown uses basic sanitized markup with zero media, enhancement, actions or listeners", async ({ page }) => {
  const bundle = await build({ stdin: { contents: 'export { renderStandaloneMarkdown } from "./src/markdown/render.ts";', resolveDir: process.cwd() }, bundle: true, write: false, format: "esm", platform: "browser", external: ["mermaid", "katex"] });
  await page.route("**/__presentation-harness.js", route => route.fulfill({ contentType: "text/javascript", body: bundle.outputFiles[0].text }));
  await page.goto("/");
  const requests: string[] = [];
  page.on("request", request => { if (request.url().includes("passive.invalid")) requests.push(request.url()); });
  const result = await page.evaluate(async () => {
    const url = "/__presentation-harness.js";
    const { renderStandaloneMarkdown } = await import(url);
    const element = document.createElement("div"); document.body.append(element);
    let listeners = 0;
    const original = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (...args: Parameters<EventTarget["addEventListener"]>) { listeners++; return original.apply(this, args); };
    try {
      renderStandaloneMarkdown(element, '**bold**\n\n![private image](https://passive.invalid/image.png)\n\n<img src="https://passive.invalid/raw.png"><svg><image href="https://passive.invalid/svg.png"/></svg>\n\n[artifact](/api/artifacts/private.html) [session](?sessionId=other)\n\n```html-preview\n<img src="https://passive.invalid/embed.png">\n```\n\n```mermaid\ngraph TD; A-->B\n```', { mode: "passive", sessionId: "explicit-owner" });
      return { listeners, owner: element.dataset.ownerSessionId, text: element.textContent, active: element.querySelectorAll("a,button,details,iframe,img,svg,video,audio,object,embed,[src],[href],[onclick],[tabindex]").length, bold: element.querySelector("strong")?.textContent };
    } finally { EventTarget.prototype.addEventListener = original; element.remove(); }
  });
  expect(result).toMatchObject({ listeners: 0, owner: "explicit-owner", active: 0, bold: "bold" });
  expect(result.text).toContain("[Image: private image]");
  expect(requests).toEqual([]);
});

// Both full controllers and read-only previews use the same presentation factories.
test("shared presentation preserves full transcript thinking, tools, markdown, draft and actions", async ({ page }) => {
  await page.request.post("/api/mock/reset");
  await page.route("**/api/settings", route => route.request().method() === "GET" ? route.fulfill({ json: { settings: { appearance: { density: "comfortable" } } } }) : route.continue());
  await page.route("**/api/messages?*", route => route.fulfill({ json: { messages: [
    { role: "user", entryId: "u", text: "Inspect this request\nKeep the draft untouched", timestamp: "2026-01-01T12:00:00Z" },
    { role: "assistant", entryId: "a", raw: { role: "assistant", content: [{ type: "thinking", thinking: "**Inspecting request**\n\nChecking the file safely." }, { type: "text", text: "Here is **bold** markdown.\n\n- one\n- two\n\n```ts\nconst answer = 42;\n```" }] } },
    { role: "toolResult", toolName: "read", toolCallId: "read-1", text: "first line\nsecond line", toolArgs: { path: "example.ts" } },
    { role: "toolResult", toolName: "bash", toolCallId: "bash-1", text: "Permission denied", isError: true },
  ] } }));
  await page.goto("/"); await expect(page.locator("#connectionStatus")).toBeHidden();
  await expect(page.locator(".toolCard--thinking")).toContainText("Checking the file safely.");
  await expect(page.locator(".message.assistant strong")).toHaveText("bold");
  await expect(page.locator(".toolCard--error:not(.runtimeErrorCard)")).toBeVisible();
  await expect(page.locator(".toolCard--success")).toContainText("first line");
  await page.locator("#prompt").fill("preserved presentation draft");
  await page.locator("#messages").evaluate((element) => { element.scrollTop = 0; });
  await page.screenshot({ animations: "disabled", path: `.pi/web/artifacts/transcript-parity-${process.env.PI_PRESENTATION_CAPTURE || "after"}-${page.viewportSize()!.width}.png` });
  const thinking = page.locator(".toolCard--thinking");
  await thinking.locator(".toolCardExpandToggle").evaluate((button: HTMLButtonElement) => button.click());
  await expect(thinking.locator(".toolCardExpandToggle")).toHaveAttribute("aria-expanded", "true");
  await page.locator(".message.user").hover();
  await expect(page.locator("#prompt")).toHaveValue("preserved presentation draft");
});
