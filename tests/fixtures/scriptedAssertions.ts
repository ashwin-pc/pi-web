import assert from "node:assert/strict";
import { record, type ScriptedHost } from "./scriptedHost.js";

/** Assert the public WS mapping, not a provider-side transport receipt. */
export async function expectPrefix(
  wire: Awaited<ReturnType<ScriptedHost["wire"]>>,
  sessionId: string,
) {
  const deltas = () =>
    wire.events
      .filter(
        (row) =>
          row.type === "agent_event" &&
          row.sessionId === sessionId &&
          record(row.event).type === "message_update",
      )
      .map((row) => record(record(row.event).assistantMessageEvent))
      .filter((row) => row.type === "text_delta");
  await wire.wait(() => deltas().length > 0);
  assert.equal(deltas().length, 1);
  assert.equal(
    deltas()
      .map((row) => row.delta)
      .join(""),
    "Prefix — ",
  );
  for (const delta of deltas())
    assert.equal(Object.hasOwn(delta, "partial"), false);
}
