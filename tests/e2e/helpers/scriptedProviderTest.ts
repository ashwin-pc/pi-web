import { expect, test as base } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { reportReceiveBeforeClose } from "./scriptedProviderPage.js";
import { plans, type Binding } from "../../fixtures/scriptedProviderControl.js";
import type { SdkBudgetProfile } from "../../fixtures/scriptedProviderQuietElapsed.js";
import type { SdkRuntimePreset } from "../../fixtures/scriptedProviderRetry.js";
import { rows, ScriptedProviderHostApp } from "../../fixtures/scriptedProviderHostApp.js";

export { expect };

// Additive replacements awaiting review/runtime evidence: legacy tests remain intact.
// Inherit all maintained projects, devices, retries, service-worker policy and 30s body deadline.
export const test = base.extend<{ sdkApp: ScriptedProviderHostApp; sdkRuntimePreset: SdkRuntimePreset; sdkBudgetProfile: SdkBudgetProfile }>({
  sdkRuntimePreset: ["standard", { option: true }],
  sdkBudgetProfile: ["standard", { option: true }],
  sdkApp: async ({ page, sdkRuntimePreset, sdkBudgetProfile }, use, testInfo) => {
    const app = await ScriptedProviderHostApp.start(undefined, sdkRuntimePreset, sdkBudgetProfile);
    const errors: unknown[] = [];
    try { await use(app); app.remainingWork(); } catch (cause) { errors.push(cause); }
    // Snapshot synchronously BEFORE our close, even after a passing body: close
    // itself may fail. No ledger/attachment allocation for other SDK families.
    let receiveSnapshot: ReturnType<typeof reportReceiveBeforeClose> = undefined;
    try { receiveSnapshot = reportReceiveBeforeClose(page); } catch (cause) { errors.push(cause); }
    // Browser helper registers its sticky close promise before touching the browser.
    // Canonical host teardown closes browser clients before SDK drain/SIGTERM/retirement.
    try { await app.close(); } catch (cause) { errors.push(cause); }
    if (errors.length || testInfo.status !== testInfo.expectedStatus) {
      if (receiveSnapshot) {
        try {
          const path = testInfo.outputPath("sdk-report-receive-before-close.json");
          await writeFile(path, JSON.stringify(receiveSnapshot), { flag: "wx", mode: 0o600 });
          await testInfo.attach("sdk-report-receive-before-close", { path, contentType: "application/json" });
        } catch (cause) { errors.push(cause); } // Secondary, never preempt app.close or replace body failure.
      }
      console.error(app.failureDiagnostics());
    }
    if (errors.length) throw new AggregateError(errors, "Browser binding behavior/cleanup failures", { cause: errors[0] });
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
