import { describe, expect, it, vi } from "vitest";
import {
  artifactFingerprint,
  createArtifactOwnerRegistry,
  placeNodes,
  planRetention,
  recordOwner,
  textBlockOwner,
} from "../src/messages/artifactOwnerRetention.js";

class FakeNode {
  parentElement: FakeContainer | null = null;
  placements = 0;
  get isConnected() { return this.parentElement?.connected === true; }
  get nextElementSibling(): FakeNode | null {
    const siblings = this.parentElement?.children;
    if (!siblings) return null;
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  constructor(readonly id: string, readonly preview = true) {}
  querySelector(selector: string) { return selector === ".artifactPreview" && this.preview ? this : null; }
}

class FakeContainer {
  connected = true;
  private nodes: FakeNode[] = [];
  get children() { return this.nodes; }
  get firstElementChild() { return this.nodes[0] || null; }
  append(...nodes: FakeNode[]) { nodes.forEach(node => this.insertBefore(node, null)); }
  remove(node: FakeNode) {
    this.nodes.splice(this.nodes.indexOf(node), 1);
    node.parentElement = null;
  }
  insertBefore(node: FakeNode, before: FakeNode | null) {
    const oldParent = node.parentElement;
    if (oldParent) oldParent.nodes.splice(oldParent.nodes.indexOf(node), 1);
    const index = before ? this.nodes.indexOf(before) : -1;
    this.nodes.splice(index < 0 ? this.nodes.length : index, 0, node);
    node.parentElement = this;
    node.placements++;
    return node;
  }
}

const element = <T>(value: T) => value as unknown as HTMLElement;
const containerElement = (value: FakeContainer) => value as unknown as HTMLElement;

function setup() {
  const container = new FakeContainer();
  const registry = createArtifactOwnerRegistry(containerElement(container), "session-a");
  const first = new FakeNode("first");
  const second = new FakeNode("second");
  container.append(first, second);
  recordOwner(registry, { entryId: "one", text: "one" }, [element(first)]);
  recordOwner(registry, { entryId: "two", text: "two" }, [element(second)]);
  return { container, registry, first, second };
}

const userMessage = (entryId = "user-one") => ({ entryId, role: "user", text: "question", timestamp: "2026-01-01T00:00:00Z" });
const closedMessage = (entryId = "assistant-one", text = "closed prose") => ({
  entryId, parentEntryId: "user-one", role: "assistant", isError: false, text, timestamp: "2026-01-01T00:00:01Z",
  raw: { role: "assistant", api: "fixture-api", provider: "fixture-provider", model: "fixture-model", stopReason: "stop",
    content: [{ type: "text", text }], usage: { input: 1, output: 2 } },
});
function proseSetup() {
  const message = closedMessage();
  const history = [userMessage(), message];
  const container = new FakeContainer();
  const node = new FakeNode("plain", false);
  container.append(node);
  const block = textBlockOwner(message, "part:0", message.text);
  const registry = createArtifactOwnerRegistry(containerElement(container), "session-a", history);
  recordOwner(registry, block, [element(node)]);
  return { message, history, container, node, block, registry };
}

describe("immutable full-value history fingerprints", () => {
  it("captures large DTO values independently of later caller mutation", () => {
    const text = "long prose ".repeat(30_000);
    const input = { text, image: { data: "base64".repeat(100_000) }, parts: [text] };
    const snapshot = artifactFingerprint(input);
    expect(JSON.parse(snapshot!)).toEqual(input);
    input.image.data = "edited";
    input.parts[0] = "edited";
    const captured = JSON.parse(snapshot!);
    expect(captured.image.data).toBe("base64".repeat(100_000));
    expect(captured.parts[0]).toBe(text);
    expect(artifactFingerprint(input)).not.toBe(snapshot);
  });

  it("matches HTTP JSON normalization and fails closed when serialization fails", () => {
    expect(JSON.parse(artifactFingerprint({ omitted: undefined, array: [undefined, , null], zero: -0 })!))
      .toEqual({ array: [null, null, null], zero: 0 });
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    for (const value of [undefined, cyclic, { value: 1n }, { get value() { throw new Error("invalid direct input"); } }]) {
      expect(artifactFingerprint(value)).toBeUndefined();
    }
  });

  it("conservatively rebuilds on changed key order or message order", () => {
    const { history, registry, container, block } = proseSetup();
    const reorderedKeys = history.map(message => Object.fromEntries(Object.entries(message).reverse()));
    for (const next of [reorderedKeys, [...history].reverse()]) {
      const plan = planRetention([block], registry, "session-a", containerElement(container), next);
      expect(plan.appendOnly).toBe(false);
      expect(plan.retained.size).toBe(0);
    }
  });

  it("prepares each full DTO once and installs that exact next registry", () => {
    const { history, registry, container, block, node } = proseSetup();
    const next = structuredClone([...history, userMessage("appended")]);
    const stringify = vi.spyOn(JSON, "stringify");
    let plan: ReturnType<typeof planRetention>;
    try {
      plan = planRetention([block], registry, "session-a", containerElement(container), next);
      for (const message of next) {
        expect(stringify.mock.calls.filter(([value]) => value === message)).toHaveLength(1);
      }
    } finally {
      stringify.mockRestore();
    }
    expect(plan.appendOnly).toBe(true);
    recordOwner(plan.nextRegistry, block, [element(node)]);
    expect(planRetention([block], plan.nextRegistry, "session-a", containerElement(container), structuredClone(next)).appendOnly).toBe(true);
    next[0]!.text = "changed after preparation";
    expect(planRetention([block], plan.nextRegistry, "session-a", containerElement(container), next).appendOnly).toBe(false);
  });

  it("checks independently indexed text parts without trusting aggregate text", () => {
    const message = { ...closedMessage(), raw: { ...closedMessage().raw,
      content: Array.from({ length: 120 }, (_, index) => ({ type: "text", text: `part ${index}` })),
    } };
    const history = [message];
    const container = new FakeContainer();
    const registry = createArtifactOwnerRegistry(containerElement(container), "session-a", history);
    const blocks = message.raw.content.map((part, index) => {
      const node = new FakeNode(`part-${index}`, false);
      container.append(node);
      const block = textBlockOwner(message, `part:${index}`, part.text);
      recordOwner(registry, block, [element(node)]);
      return block;
    });
    expect(planRetention(blocks, registry, "session-a", containerElement(container), structuredClone(history)).retained.size).toBe(120);
    const changed = structuredClone(history);
    changed[0]!.raw.content[119]!.text = "changed last part";
    expect(planRetention(blocks, registry, "session-a", containerElement(container), changed).retained.size).toBe(0);
  });

  it("preserves full-value authority for combined large projected and inline media history", () => {
    // HTTP referenceTranscriptImages commonly removes raw image.data. Include both
    // projected URLs/digests and direct-input inline data, without claiming HTTP keeps it.
    const message = closedMessage("large-source", "text ".repeat(60_000));
    const history = [message, ...Array.from({ length: 599 }, (_, index) => ({
      ...userMessage(`media-${index}`),
      attachments: [{ imageUrl: `/api/image/${index}`, digest: `digest-${index}` }],
      ...(index === 0 ? { raw: { content: [{ type: "image", data: "base64".repeat(100_000) }] } } : {}),
    }))];
    const container = new FakeContainer(), node = new FakeNode("large-source", false);
    const registry = createArtifactOwnerRegistry(containerElement(container), "session-a", history);
    container.append(node);
    const block = textBlockOwner(message, "part:0", message.text);
    recordOwner(registry, block, [element(node)]);
    const appended = [...history, userMessage("append")];
    for (const next of [structuredClone(history), structuredClone(appended)]) {
      const plan = planRetention([block], registry, "session-a", containerElement(container), next);
      expect(plan.appendOnly).toBe(true);
      expect(plan.retained).toEqual(new Set([element(node)]));
      recordOwner(plan.nextRegistry, block, [element(node)]);
      expect(planRetention([block], plan.nextRegistry, "session-a", containerElement(container), structuredClone(next)).appendOnly).toBe(true);
    }
    const changed = structuredClone(history);
    changed[1]!.timestamp = "changed sibling metadata";
    const changedTarget = structuredClone(history);
    changedTarget[0]!.timestamp = "changed target metadata";
    for (const next of [history.slice(0, -1), changed, changedTarget]) {
      const plan = planRetention([block], registry, "session-a", containerElement(container), next);
      expect(plan.appendOnly).toBe(false);
      expect(plan.retained.size).toBe(0);
    }
  });
});

describe("artifact owner retention", () => {
  it("keys each text part and entry independently while ignoring sibling rendering changes", () => {
    const message = { entryId: "mixed", timestamp: 10, text: "aggregate", raw: { role: "assistant", content: [{ type: "thinking", thinking: "before" }] } };
    const block = textBlockOwner(message, "part:1", "[Preview](one.html)");
    expect(textBlockOwner({ ...message, text: "different aggregate", raw: { role: "assistant", content: [{ type: "toolCall", id: "new" }] } }, "part:1", "[Preview](one.html)")).toEqual(block);
    expect(textBlockOwner(message, "part:2", "[Preview](one.html)").entryId).not.toBe(block.entryId);
    expect(textBlockOwner({ ...message, entryId: "other" }, "part:1", "[Preview](one.html)").entryId).not.toBe(block.entryId);
    expect(textBlockOwner({ ...message, timestamp: 11 }, "part:1", "[Preview](one.html)")).not.toEqual(block);
    expect(textBlockOwner(message, "part:1", "changed")).not.toEqual(block);
    expect(textBlockOwner({}, "fallback", "anonymous").entryId).toBeUndefined();
  });

  it("retains only mounted preview blocks, independently of non-artifact siblings", () => {
    const container = new FakeContainer();
    const registry = createArtifactOwnerRegistry(containerElement(container), "session-a");
    const preview = new FakeNode("preview"), prose = new FakeNode("prose", false);
    container.append(preview, prose);
    const message = { entryId: "mixed" };
    const first = textBlockOwner(message, "part:1", "preview");
    const second = textBlockOwner(message, "part:3", "prose");
    recordOwner(registry, first, [element(preview)]);
    recordOwner(registry, second, [element(prose)]);
    const plan = planRetention([first, second], registry, "session-a", containerElement(container));
    expect(plan.retained).toEqual(new Set([element(preview)]));
    expect(plan.reusable.has(second.entryId!)).toBe(false);
    expect(planRetention([first], registry, "session-b", containerElement(container)).retained.size).toBe(0);
  });

  it("invalidates an edited block without losing its unchanged sibling, and rejects reordered blocks", () => {
    const container = new FakeContainer(), registry = createArtifactOwnerRegistry(containerElement(container), "session-a");
    const first = new FakeNode("first"), second = new FakeNode("second");
    container.append(first, second);
    const a = textBlockOwner({ entryId: "mixed" }, "part:1", "first");
    const b = textBlockOwner({ entryId: "mixed" }, "part:3", "second");
    recordOwner(registry, a, [element(first)]);
    recordOwner(registry, b, [element(second)]);
    expect(planRetention([{ ...a, text: "edited" }, b], registry, "session-a", containerElement(container)).retained).toEqual(new Set([element(second)]));
    expect(planRetention([b, a], registry, "session-a", containerElement(container)).retained.size).toBe(0);
  });

  it("excludes owners from another session and changed messages", () => {
    const { container, registry } = setup();
    expect(planRetention([{ entryId: "one", text: "one" }], registry, "session-b", containerElement(container)).retained).toHaveLength(0);
    expect(planRetention([{ entryId: "one", text: "changed" }], registry, "session-a", containerElement(container)).retained).toHaveLength(0);
  });

  it("never retains an owner when both fingerprint attempts fail", () => {
    const { container, registry, first } = setup();
    const cyclic: { entryId: string; self?: unknown } = { entryId: "cycle" };
    cyclic.self = cyclic;
    recordOwner(registry, cyclic, [element(first)]);
    const plan = planRetention([cyclic], registry, "session-a", containerElement(container));
    expect(plan.retained.size).toBe(0);
    expect(plan.reusable.size).toBe(0);
  });

  it("reuses an unchanged connected owner with an artifact preview", () => {
    const { container, registry, first } = setup();
    const plan = planRetention([{ entryId: "one", text: "one" }], registry, "session-a", containerElement(container));
    expect(plan.reusable.get("one")?.nodes).toEqual([element(first)]);
    expect(plan.retained).toEqual(new Set([element(first)]));
  });

  it("rejects retained owners when the transcript reorders them", () => {
    const { container, registry, first, second } = setup();
    container.append(second, first);
    const plan = planRetention([
      { entryId: "one", text: "one" },
      { entryId: "two", text: "two" },
    ], registry, "session-a", containerElement(container));
    expect(plan.reusable).toHaveLength(0);
    expect(plan.retained).toHaveLength(0);
  });

  it("places fresh neighbors around retained nodes without remounting or duplicating them", () => {
    const { container, registry, first } = setup();
    const containerEl = containerElement(container);
    const plan = planRetention([{ entryId: "one", text: "one" }], registry, "session-a", containerEl);
    // This mirrors clearInternal(), which removes non-retained old nodes first.
    container.remove(container.children.find(node => node !== first)!);
    const before = new FakeNode("before");
    const after = new FakeNode("after");
    placeNodes(containerEl, [element(before), element(first), element(after)], plan.retained);
    expect(container.children).toEqual([before, first, after]);
    expect(container.children.filter(node => node === first)).toHaveLength(1);
    expect(first.querySelector(".artifactPreview")).not.toBeNull();
  });
});

describe("authoritative append-only plain transcript retention", () => {
  it("retains closed plain prose on an unchanged authoritative history and a genuine append", () => {
    const { history, container, node, block, registry } = proseSetup();
    for (const next of [history, [...history, userMessage("user-two"), closedMessage("assistant-two", "new answer")]]) {
      const plan = planRetention([block], registry, "session-a", containerElement(container), next);
      expect(plan.appendOnly).toBe(true);
      expect(plan.reusable.get(block.entryId!)).toBeDefined();
      expect(plan.retained).toEqual(new Set([element(node)]));
    }
  });

  it("retains a closed text part beside unchanged thinking on exact history and append", () => {
    const message = { ...closedMessage(), raw: { ...closedMessage().raw, content: [
      { type: "thinking", thinking: "Inspect the request." },
      { type: "text", text: "closed prose" },
    ] } };
    const history = [userMessage(), message];
    const container = new FakeContainer();
    const registry = createArtifactOwnerRegistry(containerElement(container), "session-a", history);
    const thinking = new FakeNode("thinking", false), prose = new FakeNode("prose", false);
    container.append(thinking, prose);
    const block = textBlockOwner(message, "part:1", message.text);
    recordOwner(registry, block, [element(prose)]);
    for (const next of [history, [...history, userMessage("next-user")]]) {
      const plan = planRetention([block], registry, "session-a", containerElement(container), next);
      expect(plan.appendOnly).toBe(true);
      expect(plan.retained).toEqual(new Set([element(prose)]));
      expect(plan.retained.has(element(thinking))).toBe(false);
    }
  });

  it("invalidates mixed-message append authority when only thinking changes", () => {
    const message = { ...closedMessage(), raw: { ...closedMessage().raw, content: [
      { type: "thinking", thinking: "Original thought." },
      { type: "text", text: "closed prose" },
    ] } };
    const history = [userMessage(), message];
    const container = new FakeContainer();
    const registry = createArtifactOwnerRegistry(containerElement(container), "session-a", history);
    const prose = new FakeNode("prose", false);
    container.append(prose);
    const block = textBlockOwner(message, "part:1", message.text);
    recordOwner(registry, block, [element(prose)]);
    const changed = { ...message, raw: { ...message.raw, content: [
      { type: "thinking", thinking: "Changed thought." },
      { type: "text", text: "closed prose" },
    ] } };
    const projected = textBlockOwner(changed, "part:1", changed.text);
    expect(projected).toEqual(block);
    const plan = planRetention([projected], registry, "session-a", containerElement(container), [history[0]!, changed]);
    expect(plan.appendOnly).toBe(false);
    expect(plan.retained.size).toBe(0);
  });

  it("never grants plain retention or append authority without both complete histories", () => {
    const { history, container, node, block, registry } = proseSetup();
    const legacy = createArtifactOwnerRegistry(containerElement(container), "session-a");
    recordOwner(legacy, block, [element(node)]);
    for (const plan of [
      planRetention([block], legacy, "session-a", containerElement(container), history),
      planRetention([block], registry, "session-a", containerElement(container)),
      planRetention([block], legacy, "session-a", containerElement(container)),
    ]) {
      expect(plan.appendOnly).toBe(false);
      expect(plan.retained.size).toBe(0);
    }
  });

  it("captures immutable full DTO metadata, raw content and usage, not caller object references", () => {
    const { history, message, container, block, registry } = proseSetup();
    const unchanged = structuredClone(history);
    message.raw.usage.input = 99;
    expect(planRetention([block], registry, "session-a", containerElement(container), unchanged).appendOnly).toBe(true);
    expect(planRetention([block], registry, "session-a", containerElement(container), history).appendOnly).toBe(false);
  });

  it("rejects full-message edits even when the projected block fingerprint could stay unchanged", () => {
    const { history, container, block, registry } = proseSetup();
    const variants = [
      { ...closedMessage(), timestamp: "changed" },
      { ...closedMessage(), parentEntryId: "different-parent" },
      { ...closedMessage(), text: "different aggregate" },
      { ...closedMessage(), raw: { ...closedMessage().raw, model: "different-model" } },
      { ...closedMessage(), raw: { ...closedMessage().raw, usage: { input: 9, output: 2 } } },
      { ...closedMessage(), raw: { ...closedMessage().raw, content: [{ type: "text", text: "different content" }] } },
      { ...closedMessage(), attachments: [{ type: "file", name: "new metadata" }] },
    ];
    for (const edited of variants) {
      const plan = planRetention([block], registry, "session-a", containerElement(container), [history[0]!, edited]);
      expect(plan.appendOnly).toBe(false);
      expect(plan.retained.size).toBe(0);
    }
  });

  it("rejects removal, reorder and session switches", () => {
    const { history, container, block, registry } = proseSetup();
    for (const next of [history.slice(0, 1), [...history].reverse()]) {
      const plan = planRetention([block], registry, "session-a", containerElement(container), next);
      expect(plan.appendOnly).toBe(false);
      expect(plan.retained.size).toBe(0);
    }
    const switched = planRetention([block], registry, "session-b", containerElement(container), history);
    expect(switched.appendOnly).toBe(false);
    expect(switched.retained.size).toBe(0);
  });

  it("rejects missing, duplicate, empty, whitespace and control-character authoritative IDs", () => {
    const { history, container, node, block } = proseSetup();
    const invalid = [
      [...history, userMessage("user-one")],
      [{ role: "user", text: "no ID" }, history[1]!],
      [userMessage(""), history[1]!],
      [userMessage("bad id"), history[1]!],
      [userMessage("bad\nID"), history[1]!],
    ];
    for (const entries of invalid) {
      const invalidPrior = createArtifactOwnerRegistry(containerElement(container), "session-a", entries);
      recordOwner(invalidPrior, block, [element(node)]);
      expect(planRetention([block], invalidPrior, "session-a", containerElement(container), history).appendOnly).toBe(false);
      const validPrior = createArtifactOwnerRegistry(containerElement(container), "session-a", history);
      recordOwner(validPrior, block, [element(node)]);
      const plan = planRetention([block], validPrior, "session-a", containerElement(container), entries);
      expect(plan.appendOnly).toBe(false);
      expect(plan.retained.size).toBe(0);
    }
  });

  it("rejects unknown roles, partial assistants and histories that cannot be fingerprinted", () => {
    const { history, container, node, block } = proseSetup();
    const cyclic: { entryId: string; role: string; self?: unknown } = { entryId: "cycle", role: "user" };
    cyclic.self = cyclic;
    const invalid = [
      [...history, { entryId: "unknown-role", role: "not-a-role" }],
      [...history, { entryId: "role-array", role: ["user"] }],
      [...history, { entryId: "partial", role: "assistant", isError: false, raw: { role: "assistant", stopReason: "pending" } }],
      [...history, { entryId: "missing-raw", role: "assistant", isError: false }],
      [...history, { entryId: "missing-content", role: "assistant", isError: false, raw: { role: "assistant", stopReason: "stop" } }],
      [...history, { entryId: "bigint", role: "user", value: 1n }],
      [...history, cyclic],
    ];
    for (const entries of invalid) {
      const registry = createArtifactOwnerRegistry(containerElement(container), "session-a", history);
      recordOwner(registry, block, [element(node)]);
      const plan = planRetention([block], registry, "session-a", containerElement(container), entries);
      expect(plan.appendOnly).toBe(false);
      expect(plan.retained.size).toBe(0);
    }
  });

  it("retains valid prefixes in histories above 256 rows and plain messages above 512 KiB including raw text", () => {
    const fixtures = [
      { message: closedMessage(), extra: Array.from({ length: 600 }, (_, index) => userMessage(`row-${index}`)) },
      { message: closedMessage("long-prose", "large ".repeat(50_000)), extra: [] },
    ];
    for (const { message, extra } of fixtures) {
      const history = [userMessage(), message, ...extra];
      const container = new FakeContainer(), node = new FakeNode("large-history-prose", false);
      const registry = createArtifactOwnerRegistry(containerElement(container), "session-a", history);
      container.append(node);
      const block = textBlockOwner(message, "part:0", message.text);
      recordOwner(registry, block, [element(node)]);
      for (const next of [history, [...history, userMessage("new-question")]]) {
        const plan = planRetention([block], registry, "session-a", containerElement(container), next);
        expect(plan.appendOnly).toBe(true);
        expect(plan.retained).toEqual(new Set([element(node)]));
      }
    }
  });

  it("requires a closed non-error plain assistant, not a user, tool-use, length, error or aborted block", () => {
    const variants = [
      { ...closedMessage(), role: "user" },
      { ...closedMessage(), isError: true },
      ...["pending", "toolUse", "length", "error", "aborted"].map(stopReason => ({ ...closedMessage(), raw: { ...closedMessage().raw, stopReason } })),
      { ...closedMessage(), raw: { ...closedMessage().raw, content: [{ type: "thinking", text: "not prose" }] } },
    ];
    for (const message of variants) {
      const history = [userMessage(), message];
      const container = new FakeContainer(), node = new FakeNode("not-plain", false);
      const registry = createArtifactOwnerRegistry(containerElement(container), "session-a", history);
      container.append(node);
      const block = textBlockOwner(message, "part:0", "closed prose");
      recordOwner(registry, block, [element(node)]);
      expect(planRetention([block], registry, "session-a", containerElement(container), history).retained.size).toBe(0);
    }
  });

  it("rejects an altered block, invented part, mismatched source or duplicate block key", () => {
    const { history, container, block, registry, message } = proseSetup();
    for (const blocks of [
      [{ ...block, text: "edited" }],
      [textBlockOwner(message, "part:3", message.text)],
      [textBlockOwner({ ...message, entryId: "not-in-history" }, "part:0", message.text)],
      [block, block],
    ]) {
      expect(planRetention(blocks, registry, "session-a", containerElement(container), history).retained.size).toBe(0);
    }
  });

  it("never reuses anonymous or newly appended prose by matching its text", () => {
    const { history, container, node, registry, message } = proseSetup();
    const anonymous = textBlockOwner({ role: "assistant", isError: false }, "part:0", message.text);
    recordOwner(registry, anonymous, [element(node)]);
    expect(planRetention([anonymous], registry, "session-a", containerElement(container), history).retained.size).toBe(0);
    const appended = closedMessage("new-entry", message.text);
    const appendedBlock = textBlockOwner(appended, "part:0", appended.text);
    recordOwner(registry, appendedBlock, [element(node)]);
    expect(planRetention([appendedBlock], registry, "session-a", containerElement(container), [...history, appended]).retained.size).toBe(0);
  });

  it("rejects unregistered, detached, disconnected and reparented nodes", () => {
    const { history, container, node, block, registry } = proseSetup();
    const unregistered = createArtifactOwnerRegistry(containerElement(container), "session-a", history);
    expect(planRetention([block], unregistered, "session-a", containerElement(container), history).retained.size).toBe(0);
    container.connected = false;
    expect(planRetention([block], registry, "session-a", containerElement(container), history).retained.size).toBe(0);
    container.connected = true;
    container.remove(node);
    expect(planRetention([block], registry, "session-a", containerElement(container), history).retained.size).toBe(0);
    const other = new FakeContainer();
    other.append(node);
    expect(planRetention([block], registry, "session-a", containerElement(container), history).retained.size).toBe(0);
    // A registry is bound once, so moving a node cannot transfer its authority.
    expect(planRetention([block], registry, "session-a", containerElement(other), history).retained.size).toBe(0);
    const initiallyDetached = new FakeNode("initially-detached", false);
    const detachedRegistry = createArtifactOwnerRegistry(containerElement(container), "session-a", history);
    recordOwner(detachedRegistry, block, [element(initiallyDetached)]);
    expect(detachedRegistry.entries.size).toBe(0);
    container.append(initiallyDetached);
    expect(planRetention([block], detachedRegistry, "session-a", containerElement(container), history).retained.size).toBe(0);
    const wrongContainerRegistry = createArtifactOwnerRegistry(containerElement(container), "session-a", history);
    recordOwner(wrongContainerRegistry, block, [element(node)]);
    expect(wrongContainerRegistry.entries.size).toBe(0);
  });

  it("invalidates append authority as well as all retained owners on DOM order failure", () => {
    const { history, container, node, block } = proseSetup();
    const secondMessage = closedMessage("assistant-two", "second prose");
    const complete = [...history, secondMessage];
    const two = createArtifactOwnerRegistry(containerElement(container), "session-a", complete);
    const secondBlock = textBlockOwner(secondMessage, "part:0", secondMessage.text);
    const second = new FakeNode("second-plain", false);
    container.append(second);
    recordOwner(two, block, [element(node)]);
    recordOwner(two, secondBlock, [element(second)]);
    container.append(second, node);
    const plan = planRetention([block, secondBlock], two, "session-a", containerElement(container), complete);
    expect(plan.appendOnly).toBe(false);
    expect(plan.retained.size).toBe(0);
    expect(plan.reusable.size).toBe(0);
  });

  it("preserves legacy artifact reuse on non-append histories but not neighboring prose", () => {
    const { history, container, node, block, registry } = proseSetup();
    const preview = new FakeNode("preview");
    container.append(preview);
    const previewMessage = { entryId: "preview", text: "artifact" };
    recordOwner(registry, previewMessage, [element(preview)]);
    const plan = planRetention([block, previewMessage], registry, "session-a", containerElement(container), [...history].reverse());
    expect(plan.appendOnly).toBe(false);
    expect(plan.retained).toEqual(new Set([element(preview)]));
    expect(plan.retained.has(element(node))).toBe(false);
  });

  it("places fresh nodes between retained plain owners without moving or duplicating either owner", () => {
    const firstMessage = closedMessage("first", "first prose"), secondMessage = closedMessage("second", "second prose");
    const history = [firstMessage, secondMessage];
    const container = new FakeContainer();
    const registry = createArtifactOwnerRegistry(containerElement(container), "session-a", history);
    const first = new FakeNode("first", false), second = new FakeNode("second", false);
    container.append(first, second);
    const firstBlock = textBlockOwner(firstMessage, "part:0", firstMessage.text), secondBlock = textBlockOwner(secondMessage, "part:0", secondMessage.text);
    recordOwner(registry, firstBlock, [element(first)]);
    recordOwner(registry, secondBlock, [element(second)]);
    const plan = planRetention([firstBlock, secondBlock], registry, "session-a", containerElement(container), history);
    const placements = [first.placements, second.placements];
    const before = new FakeNode("before"), middle = new FakeNode("middle"), after = new FakeNode("after");
    placeNodes(containerElement(container), [before, first, middle, second, after].map(element), plan.retained);
    expect(container.children).toEqual([before, first, middle, second, after]);
    expect([first.placements, second.placements]).toEqual(placements);
    expect(container.children.filter(node => node === first || node === second)).toHaveLength(2);
  });
});
