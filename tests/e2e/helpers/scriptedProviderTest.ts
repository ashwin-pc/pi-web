import { test as base, expect } from "@playwright/test";
import { ScriptedHost, rows } from "../../fixtures/scriptedHost.js";
import type { RetrySettings } from "@earendil-works/pi-coding-agent";
import { defaultRetrySettings } from "../../fixtures/scriptedServerProcess.js";
export { expect };
export const test = base.extend<{
  sdkApp: ScriptedHost;
  sdkRetry: RetrySettings;
}>({
  sdkRetry: [defaultRetrySettings, { option: true }],
  sdkApp: async ({ page, sdkRetry }, use, info) => {
    const host = await ScriptedHost.start(sdkRetry);
    host.registerClient(() => page.context().close());
    try {
      await use(host);
    } finally {
      if (info.status !== info.expectedStatus)
        console.error(host.diagnostics());
      await host.close();
    }
  },
});
export function exactAttempt(
  host: ScriptedHost,
  session: { sessionId: string },
  outcome: "done" | "aborted",
) {
  const id = session.sessionId;
  expect(host.requests(id)).toHaveLength(1);
  expect(host.log("response", id).map((row) => row.stopReason)).toEqual([
    outcome === "done" ? "stop" : "aborted",
  ]);
}
export async function sentOnce(
  host: ScriptedHost,
  session: { sessionId: string; input: string },
) {
  const { sessionId: id, input } = session;
  const messages = rows((await host.messages(id)).messages);
  expect(
    messages.filter((row) => row.role === "user").map((row) => row.text),
  ).toEqual([input]);
  return messages;
}
