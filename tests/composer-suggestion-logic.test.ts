import { test } from "vitest";
import assert from "node:assert/strict";
import { catchUpSuggestion, catchUpPrompt, composerAllowsSuggestions, messageTimestamp, newestEntryKey, orderedSuggestions } from "../src/composer/suggestionLogic.js";

test("catch-up uses newest message and accepts ISO, numeric and numeric-string milliseconds", () => {
  const now = Date.parse("2026-01-02T00:00:00Z"), old = now - 4 * 3_600_000;
  for (const timestamp of [old, String(old), new Date(old).toISOString()]) {
    assert.deepEqual(catchUpSuggestion([{ timestamp }], 4, now), [{ label: "Catch me up", prompt: catchUpPrompt }]);
  }
  for (const timestamp of [undefined, "bad", "", null, Infinity, now - 60_000]) assert.deepEqual(catchUpSuggestion([{ timestamp }], 4, now), []);
  assert.deepEqual(catchUpSuggestion([], 4, now), []);
  assert.deepEqual(catchUpSuggestion([{ timestamp: old }], 0, now), []);
  assert.deepEqual(catchUpSuggestion([{ timestamp: old }, { timestamp: now }], 4, now), []);
});
test("ordering only caps per source and total, without rewriting", () => {
  const chip = (label: string) => ({ label, prompt: label });
  assert.deepEqual(orderedSuggestions([chip("core")], [[chip("a"), chip("b"), chip("excluded")], [chip("c"), chip("d")], [chip("e"), chip("f")]]).map(item => item.label), ["core", "a", "b", "c", "d", "e"]);
});
test("entry keys use identity or message-count role timestamp fallback", () => {
  assert.equal(newestEntryKey([{ entryId: "leaf", role: "assistant", timestamp: 123 }]), "leaf");
  assert.equal(newestEntryKey([{ role: "assistant", timestamp: 123 }]), "1:assistant:123");
});
test("composer accepts whitespace or exact selected prompt only", () => {
  assert.equal(composerAllowsSuggestions(" \n"), true);
  assert.equal(composerAllowsSuggestions("yes", "yes"), true);
  assert.equal(composerAllowsSuggestions("yes ", "yes"), false);
  assert.equal(composerAllowsSuggestions("own text"), false);
  assert.equal(messageTimestamp("bad"), undefined);
  assert.equal(messageTimestamp("-1000"), -1000);
  assert.equal(messageTimestamp("0"), 0);
});
