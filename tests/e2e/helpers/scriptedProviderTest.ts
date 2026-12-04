import { expect, test as base } from "@playwright/test";
import { plans, type Binding } from "../../fixtures/scriptedProviderControl.js";
import { rows, ScriptedProviderHostApp } from "../../fixtures/scriptedProviderHostApp.js";

export { expect };

// Additive replacements awaiting review/runtime evidence: legacy tests remain intact.
// Inherit all maintained projects, devices, retries, service-worker policy and 30s body deadline.
export const test = base.extend<{ sdkApp: ScriptedProviderHostApp }>({
  sdkApp: async ({ page }, use, testInfo) => {
    const app = await ScriptedProviderHostApp.start();
    const errors: unknown[] = [];
    try { await use(app); app.remainingWork(); } catch (cause) { errors.push(cause); }
    // Browser helper registers its sticky close promise before touching the browser.
    // Canonical host teardown closes browser clients before SDK drain/SIGTERM/retirement.
    try { await app.close(); } catch (cause) { errors.push(cause); }
    if (errors.length || testInfo.status !== testInfo.expectedStatus) console.error(app.failureDiagnostics());
    if (errors.length) throw new AggregateError(errors, "Browser binding behavior/cleanup failures");
    void page; // dependency keeps the inherited page alive until canonical host cleanup completes
  },
});

export function exactAttempt(app: ScriptedProviderHostApp, binding: Binding, outcome: "done" | "aborted"): void {
  expect(app.control.attempts().map(item => ({ sessionId: item.sessionId, admitted: item.admitted, outcome: item.outcome })))
    .toEqual([{ sessionId: binding.sessionId, admitted: 1, outcome }]);
}
export async function sentOnce(app: ScriptedProviderHostApp, binding: Binding): Promise<Record<string, unknown>[]> {
  const messages = rows((await app.messages(binding.sessionId)).messages);
  expect(messages.filter(message => message.role === "user").map(message => message.text)).toEqual([plans[binding.scenario].input]);
  return messages;
}
