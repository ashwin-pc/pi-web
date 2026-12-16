import { existsSync } from "node:fs";
import { QueueInputReceipt, isQueueScenario, object, queuePlans } from "./scriptedProviderPlans.js";

import type { ScriptedControl } from "./scriptedProviderControl.js";
export class ScriptedControlQueue {
  constructor(private readonly control: ScriptedControl) {}
  queueInputs(sessionId: string): readonly QueueInputReceipt[] {
    const binding = this.control.binding(sessionId);
    if (!isQueueScenario(binding.scenario)) throw new Error("Not a finite queue plan");
    const plan = queuePlans[binding.scenario];
    const result: QueueInputReceipt[] = [];
    for (let sequence = 1; sequence <= plan.inputs.length; sequence++) {
      const key = `${sessionId}.queue-input-${sequence}.json`;
      if (!existsSync(this.control.path(key))) break;
      const value = this.control.read(key);
      if (
        !object(value) ||
        value.version !== 1 ||
        value.nonce !== this.control.nonce ||
        value.sessionId !== sessionId ||
        value.sequence !== sequence ||
        value.mode !== plan.mode ||
        value.text !== plan.inputs[sequence - 1]
      )
        throw new Error("Invalid queued input admission");
      result.push(
        Object.freeze({
          version: 1,
          nonce: this.control.nonce,
          sessionId,
          sequence,
          mode: plan.mode,
          text: plan.inputs[sequence - 1]!,
        }),
      );
    }
    return Object.freeze(result);
  }
  admitQueueInput(sessionId: string, text: string, mode: unknown): void {
    const binding = this.control.binding(sessionId);
    if (!isQueueScenario(binding.scenario)) throw new Error("Not a finite queue plan");
    const plan = queuePlans[binding.scenario];
    const sequence = this.queueInputs(sessionId).length + 1;
    if (
      mode !== plan.mode ||
      sequence > plan.inputs.length ||
      text !== plan.inputs[sequence - 1] ||
      !this.control.busy(sessionId) ||
      this.control.next.get(sessionId) !== 2 ||
      !this.control.has(sessionId, 1, "input") ||
      !this.control.has(sessionId, 1, "held") ||
      this.control.has(sessionId, 1, "done") ||
      this.control.has(sessionId, 1, "error") ||
      this.control.has(sessionId, 1, "aborted") ||
      existsSync(this.control.path(`${sessionId}.1.model.release.json`))
    )
      throw new Error("Queue input outside finite held admission");
    this.control.write(`${sessionId}.queue-input-${sequence}.json`, {
      version: 1,
      nonce: this.control.nonce,
      sessionId,
      sequence,
      mode: plan.mode,
      text,
    });
  }
}
