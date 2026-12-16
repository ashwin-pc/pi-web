import { expect, type Page } from "@playwright/test";
import { ScriptedHost } from "../../fixtures/scriptedHost.js";
import type { Script } from "../../fixtures/scriptedModel.js";

const appearance = {
  density: "comfortable",
  accentColor: "#e2b15f",
  loadingAnimation: "fireworks",
};
const composer = { queueMode: "steer", expanded: false };
export const pageSettings = {
  stop: { composer: { queueMode: "steer" } },
  rich: { appearance, composer },
  markdown: {
    appearance,
    composer,
    defaults: { model: null, thinkingLevel: null },
  },
  sessionDefaults: {
    defaults: { pinNewSessions: false, model: null, thinkingLevel: null },
  },
};

export async function openScriptedPage(
  host: ScriptedHost,
  page: Page,
  script: Script,
  settings?: Record<string, unknown>,
  existingId?: string,
): Promise<{ sessionId: string; input: string }> {
  await page.context().setExtraHTTPHeaders({
    "x-scripted-fixture-user": "synthetic-owner",
    "x-pi-web-test-client-intent": "playwright-test",
  });
  if (settings) {
    const response = await page.request.patch(host.origin + "/api/settings", {
      headers: host.headers,
      data: settings,
    });
    expect(response.status()).toBe(200);
    await response.dispose();
  }
  const id = existingId ?? (await host.create(script));
  if (existingId) host.configure(existingId, script);
  await page.goto(`${host.origin}/?sessionId=${id}`);
  await expect(page.locator("#connectionStatus")).toBeHidden();
  expect(new URL(page.url()).searchParams.get("sessionId")).toBe(id);
  return { sessionId: id, input: script.input ?? "" };
}
