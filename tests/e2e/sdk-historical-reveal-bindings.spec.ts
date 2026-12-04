import { expect, test, exactAttempt, sentOnce } from "./helpers/scriptedProviderTest.js";
import { API, MODEL, PROVIDER, TOOLS, plans } from "../fixtures/scriptedProviderControl.js";
import { record, rows } from "../fixtures/scriptedProviderHostApp.js";
import { ScriptedProviderPage } from "./helpers/scriptedProviderPage.js";

test("base-55a632d59040 streaming-reveal:468-479 historical assistant Markdown never receives streaming reveal spans", async ({ sdkApp: app, page }) => {
  const owner = await ScriptedProviderPage.open(app, page, "markdown", "reset-only");
  await page.locator("#prompt").fill("please return markdown");
  await page.locator("#primaryButton").click();
  await expect(page.locator("#stopButton")).toBeHidden({ timeout: 5_000 });

  const historical = page.locator(".message.assistant", { hasText: "Here is bold markdown" }).last();
  await expect(historical.locator("strong")).toHaveText("bold");
  await expect(historical.locator(".streamingWordReveal")).toHaveCount(0);

  // Supplemental real SDK attribution only AFTER every uninterrupted original oracle.
  const { binding } = owner;
  await app.control.waitMarker(binding.sessionId, 1, "done");
  const state = await app.idle(binding.sessionId, true);
  expect(state.sessionId).toBe(binding.sessionId);
  expect(state.sessionName).toBe(binding.name);
  expect(record(state.model)).toMatchObject({ provider: PROVIDER, id: MODEL });
  expect(record(state.queue)).toEqual({ steering: [], followUp: [] });
  exactAttempt(app, binding, "done");
  for (const marker of ["loaded", "input", "context", "done"] as const) expect(app.control.has(binding.sessionId, 1, marker)).toBe(true);
  for (const marker of ["error", "aborted", "refused"] as const) expect(app.control.has(binding.sessionId, 1, marker)).toBe(false);
  expect(app.control.has(binding.sessionId, 2, "input")).toBe(false);

  const loaded = app.control.loaded(binding.sessionId);
  expect(loaded).toMatchObject({ nonce: binding.nonce, sessionId: binding.sessionId, provider: PROVIDER, model: MODEL, api: API, extensionPath: app.extensionPath });
  const context = await app.get(`/api/session/context?sessionId=${binding.sessionId}`);
  expect(context.sessionId).toBe(binding.sessionId);
  expect(record(context.tools).activeNames).toHaveLength(TOOLS.length);
  expect(record(context.tools).activeNames).toEqual(expect.arrayContaining([...TOOLS]));
  expect(record(context.resources).diagnostics).toEqual([]);
  const source = rows(record(context.resources).extensions).find(extension => extension.path === app.extensionPath);
  expect(source).toBeDefined();
  expect(source?.resolvedPath).toBe(app.extensionPath);
  expect(record(source?.sourceInfo)).toMatchObject({ path: app.extensionPath, source: "local", scope: "user", origin: "top-level" });

  const messages = (await sentOnce(app, binding)).filter(message => message.role !== "system");
  expect(messages.map(message => message.role)).toEqual(["user", "assistant"]);
  const user = messages[0]!; const assistant = messages[1]!;
  expect(user.entryId).toEqual(expect.stringMatching(/^[a-zA-Z0-9-]{1,128}$/));
  expect(assistant.entryId).toEqual(expect.stringMatching(/^[a-zA-Z0-9-]{1,128}$/));
  expect(assistant.entryId).not.toBe(user.entryId);
  expect(assistant.parentEntryId).toBe(user.entryId);
  expect(record(user.raw)).toMatchObject({ role: "user", content: [{ type: "text", text: "please return markdown" }] });
  expect(record(user.raw).content).toEqual([{ type: "text", text: "please return markdown" }]);
  expect(assistant.text).toBe(plans.markdown.final);
  const raw = record(assistant.raw);
  expect(raw).toMatchObject({ role: "assistant", provider: PROVIDER, model: MODEL, api: API, stopReason: "stop" });
  expect(raw.content).toEqual([{ type: "text", text: plans.markdown.final }]);
});
