import { test as base,expect } from "@playwright/test";
import { plans,type Binding } from "../../fixtures/scriptedProviderControl.js";
import { rows,ScriptedProviderHostApp } from "../../fixtures/scriptedProviderHostApp.js";
import type { SdkRuntimePreset } from "../../fixtures/scriptedProviderRuntime.js";

export { expect };

// Real SDK integration coverage inherits the maintained devices, retries and body deadline.
export const test = base.extend<{ sdkApp: ScriptedProviderHostApp; sdkRuntimePreset: SdkRuntimePreset }>({
  sdkRuntimePreset: ["standard", { option: true }],
  sdkApp: async ({ page, sdkRuntimePreset }, use, testInfo) => {
    const app = await ScriptedProviderHostApp.start(undefined, sdkRuntimePreset);
    const errors: unknown[] = [];
    try { await use(app); app.remainingWork(); } catch (cause) { errors.push(cause); }
    // Close browser clients before SDK drain, SIGTERM and owned-resource retirement.
    try { await app.close(); } catch (cause) { errors.push(cause); }
    if (errors.length || testInfo.status !== testInfo.expectedStatus) console.error(app.failureDiagnostics());
    if (errors.length) {
      throw new AggregateError(errors, "Browser integration behavior/cleanup failures", { cause: errors[0] });
    }
    void page; // Keep the inherited page alive until canonical host cleanup completes.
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
