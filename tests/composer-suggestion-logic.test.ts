import { test } from "vitest";
import assert from "node:assert/strict";
import { composerAllowsSuggestions, newestEntryKey, orderedSuggestions } from "../src/composer/suggestionLogic.js";
import { createSuggestionLifecycle } from "../src/composer/suggestionLifecycle.js";
import { createSuggestionDismissals } from "../src/composer/suggestionDismissals.js";

test("ordering only caps per source and total, without rewriting", () => {
  const chip = (label: string) => ({ label, prompt: label });
  assert.deepEqual(orderedSuggestions([[chip("a"), chip("b"), chip("excluded")], [chip("c"), chip("d")], [chip("e"), chip("f")], [chip("excluded")]]).map(item => item.label), ["a", "b", "c", "d", "e", "f"]);
  assert.deepEqual(orderedSuggestions([]), []);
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
});
test("first displayed transcript pulls once and reopening conversation refreshes sources", () => {
  const state = createSuggestionLifecycle();
  state.show("session", false);
  assert.deepEqual(state.contributions(["a", "b"]).pull, []);
  assert.deepEqual(state.transcript("session", [{ entryId: "first" }]).pull, []);
  assert.deepEqual(state.show("session", true).pull, ["a", "b"]);
  assert.deepEqual(state.contributions(["a", "b"]).pull, []);
  assert.deepEqual(state.transcript("session", [{ entryId: "first" }]).pull, []);
  state.show("session", false);
  assert.deepEqual(state.show("session", true).pull, ["a", "b"]);
});
test("repeated observed turns only pull explicitly invalidated sources", () => {
  const state = createSuggestionLifecycle();
  state.show("session", true);
  state.contributions(["a", "b"]);
  state.transcript("session", [{ entryId: "initial" }]);
  for (const key of ["a", "b"]) {
    assert.equal(state.setRunning(true).clear, true);
    assert.deepEqual(state.update(key).pull, []);
    assert.deepEqual(state.setRunning(false).pull, [key]);
    assert.deepEqual(state.transcript("session", [{ entryId: key }], true).pull, []);
  }
  assert.deepEqual(state.transcript("session", [{ entryId: "external" }]).pull, ["a", "b"]);
});
test("removed sources cannot retain deferred updates and session switches reset scheduling", () => {
  const state = createSuggestionLifecycle();
  state.show("session", true);
  state.contributions(["a"]);
  state.transcript("session", []);
  state.setRunning(true);
  state.update("a");
  state.contributions([]);
  assert.deepEqual(state.setRunning(false).pull, []);
  assert.deepEqual(state.update("a").pull, []);
  assert.equal(state.show("other", true).sessionChanged, true);
  assert.equal(state.loaded, false);
  assert.deepEqual(state.transcript("session", [{ entryId: "ignored" }]).pull, []);
  assert.equal(state.loaded, false);
});
test("dismissals persist by session and entry, bounded to the newest 200", () => {
  let saved = "[]";
  const storage = { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } };
  const store = createSuggestionDismissals(storage);
  for (let index = 0; index < 201; index++) store.dismiss(String(index), "entry");
  const restored = createSuggestionDismissals(storage);
  assert.equal(restored.has("0", "entry"), false);
  assert.equal(restored.has("200", "entry"), true);
  assert.equal(restored.has("200", "new-entry"), false);
  restored.forget("200");
  assert.equal(createSuggestionDismissals(storage).has("200", "entry"), false);
});
test("dismissals tolerate unavailable or malformed storage", () => {
  for (const getItem of [() => "[null,[1,2],[\"session\",\"entry\"]]", () => { throw new Error("unavailable"); }]) {
    const store = createSuggestionDismissals({ getItem, setItem: () => { throw new Error("unavailable"); } });
    store.dismiss("new", "entry");
    assert.equal(store.has("new", "entry"), true);
    store.forget("new");
    assert.equal(store.has("new", "entry"), false);
  }
});
