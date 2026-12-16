import type { TranscriptContext } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
  API,
  MODEL,
  PROVIDER,
  TOOLS,
  inputForRequest,
  maximumRequests,
} from "./fixtures/scriptedProviderControl.js";
import {
  assertSessionDefaultsContext,
  assertSessionDefaultsHistory,
  assertSessionDefaultsJoins,
  assertSessionDefaultsName,
  assertSessionDefaultsRegistry,
  assertSessionDefaultsResponse,
  assertSessionDefaultsStartup,
  isSessionDefaultsScenario,
  sessionDefaultsInput,
  sessionDefaultsMember,
  sessionDefaultsName,
  sessionDefaultsPlans,
  type SessionDefaultsRegistry,
  type SessionDefaultsScenario,
  type SessionDefaultsStartup,
} from "./fixtures/scriptedProviderSessionDefaults.js";

// Finite input-record validators only: no AgentSession, SDK event producer,
// fake history insertion, process, root allocation, browser, native tool or API.
const ids = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
  "44444444-4444-4444-8444-444444444444",
] as const;
const identity = {
  provider: PROVIDER,
  model: MODEL,
  api: API,
  extensionPath: "/source/scripted-model-provider.ts",
  tools: TOOLS,
};
function registry(
  scenario: SessionDefaultsScenario = "sessionDefaultsReuse",
): SessionDefaultsRegistry {
  const plan = {
    version: 1 as const,
    nonce: "owned-nonce",
    scenario,
    rootId: ids[0],
    cwd: "/owned/workspace",
    sessionRoot: "/owned/agent/sessions",
  };
  const startup = (index: number): SessionDefaultsStartup => ({
    version: 1,
    nonce: plan.nonce,
    sessionId: ids[index]!,
    reason: index === 0 ? "startup" : "new",
    cwd: plan.cwd,
    previousSessionFile: index === 0 ? null : `${plan.sessionRoot}/${ids[index - 1]}.jsonl`,
    sessionFile: `${plan.sessionRoot}/${ids[index]}.jsonl`,
    observedName: null,
    ...identity,
  });
  return {
    plan,
    root: startup(0),
    allocations: Array.from(
      { length: sessionDefaultsPlans[scenario].allocations },
      (_, offset) => ({
        version: 1 as const,
        nonce: plan.nonce,
        index: offset + 1,
        startup: startup(offset + 1),
      }),
    ),
  };
}
function response(value: SessionDefaultsRegistry, index: number) {
  const startup = value.allocations[index - 1]!.startup;
  return {
    ok: true,
    sessionId: startup.sessionId,
    cwd: startup.cwd,
    sessionFile: startup.sessionFile,
    model: { provider: PROVIDER, id: MODEL },
    stats: { totalMessages: 7, conversationMessages: 0 },
  };
}
const ownHistoryRecords: readonly unknown[] = Object.freeze([
  {
    role: "system",
    entryId: "sample-system-entry",
    parentEntryId: "sample-metadata-entry",
    raw: {
      role: "system",
      content: "",
      timestamp: 1,
      sections: { section: "finite sample section" },
      toolsAdded: TOOLS.map((name) => ({
        name,
        description: "Finite public tool declaration",
        parameters: { type: "object", properties: {} },
      })),
    },
  },
  {
    role: "user",
    text: "leave the pinned tab nonempty",
    entryId: "sample-user-entry",
    parentEntryId: "sample-system-entry",
    raw: { role: "user", content: [{ type: "text", text: "leave the pinned tab nonempty" }] },
  },
  {
    role: "assistant",
    text: "Mock response.",
    entryId: "sample-assistant-entry",
    parentEntryId: "sample-user-entry",
    raw: {
      role: "assistant",
      ...identity,
      stopReason: "stop",
      content: [{ type: "text", text: "Mock response." }],
    },
  },
]);
const scenarios: SessionDefaultsScenario[] = ["sessionDefaultsPin", "sessionDefaultsReuse"];

describe("session-defaults actual-record finite protocol ROOTLESS", () => {
  it.each(scenarios)(
    "%s bounds allocation count and exact role-specific ordinary input",
    (scenario) => {
      const value = registry(scenario);
      expect(Object.isFrozen(sessionDefaultsPlans[scenario])).toBe(true);
      expect(() => assertSessionDefaultsRegistry(value, identity)).not.toThrow();
      expect(maximumRequests(scenario)).toBe(1);
      expect(() => inputForRequest(scenario, 1)).toThrow("actual owned role");
      expect(() => sessionDefaultsInput(scenario, 0)).toThrow();
      expect(() =>
        sessionDefaultsInput(scenario, sessionDefaultsPlans[scenario].allocations),
      ).toThrow();
      for (const index of [-1, NaN, 1.5, 4])
        expect(() => sessionDefaultsName(scenario, index)).toThrow();
      expect(sessionDefaultsName(scenario, 0)).toBe("Current mock session");
    },
  );
  it("keeps all three exact inputs, no slow/pending substitutions or scenario aliases", () => {
    expect(sessionDefaultsInput("sessionDefaultsPin", 1)).toBe("leave the pinned tab nonempty");
    expect(sessionDefaultsInput("sessionDefaultsReuse", 1)).toBe("A is now work in progress");
    expect(sessionDefaultsInput("sessionDefaultsReuse", 2)).toBe("B is deliberately unpinned work");
    expect(isSessionDefaultsScenario("slowTask")).toBe(false);
    expect(isSessionDefaultsScenario("__proto__")).toBe(false);
  });
  it("admits hello by actual finite startup membership, never UUID shape/discovery", () => {
    const value = registry();
    for (const [index, id] of ids.entries())
      expect(sessionDefaultsMember(value, id).index).toBe(index);
    expect(() => sessionDefaultsMember(value, "55555555-5555-4555-8555-555555555555")).toThrow(
      "No actual startup ownership",
    );
    expect(() => sessionDefaultsMember(value, "mock-new-1")).toThrow();
  });
  it("rejects duplicate/extra/out-of-order actual allocation records", () => {
    const value = registry();
    const first = value.allocations[0]!;
    for (const allocations of [
      [first, first],
      [...value.allocations, { ...first, index: 4 }],
      [...value.allocations].reverse(),
      [{ ...first, index: 2 }],
    ]) {
      expect(() => assertSessionDefaultsRegistry({ ...value, allocations }, identity)).toThrow();
    }
  });
  it("requires actual reason/new predecessor/cwd/source/model/api and unmodified blank startup", () => {
    const value = registry();
    const first = value.allocations[0]!;
    for (const patch of [
      { reason: "resume" },
      { previousSessionFile: null },
      { previousSessionFile: "/unowned/prior.jsonl" },
      { cwd: "/unowned" },
      { extensionPath: "/other/provider.ts" },
      { model: "ambient" },
      { provider: "ambient" },
      { api: "ambient" },
      { observedName: "invented blank name" },
      { sessionFile: "/outside/session.jsonl" },
      { sessionFile: null },
      { nonce: "foreign" },
    ]) {
      expect(() =>
        assertSessionDefaultsRegistry(
          {
            ...value,
            allocations: [
              { ...first, startup: { ...first.startup, ...patch } },
              ...value.allocations.slice(1),
            ],
          },
          identity,
        ),
      ).toThrow();
    }
  });
  it("validates observed SDK fields without asserting lazy session files physically exist", () => {
    const value = registry();
    expect(() => assertSessionDefaultsStartup(value.root, value.plan.nonce)).not.toThrow();
    expect(() => assertSessionDefaultsRegistry(value, identity)).not.toThrow(); // paths are metadata, not file existence receipts
    for (const patch of [
      { sessionId: "alias" },
      { cwd: "/owned/../outside" },
      { reason: "invented" },
      { previousSessionFile: "relative" },
    ]) {
      expect(() =>
        assertSessionDefaultsStartup({ ...value.root, ...patch }, value.plan.nonce),
      ).toThrow();
    }
  });
  it("never relaxes root or prompted names and leaves dormant public names exactly empty", () => {
    expect(() =>
      assertSessionDefaultsName("Current mock session", "sessionDefaultsReuse", 0, false),
    ).not.toThrow();
    for (const name of [undefined, ""])
      expect(() => assertSessionDefaultsName(name, "sessionDefaultsReuse", 2, false)).not.toThrow();
    for (const name of ["invented", sessionDefaultsName("sessionDefaultsReuse", 2), null])
      expect(() => assertSessionDefaultsName(name, "sessionDefaultsReuse", 2, false)).toThrow();
    expect(() => assertSessionDefaultsName(undefined, "sessionDefaultsReuse", 0, false)).toThrow();
    expect(() =>
      assertSessionDefaultsName("Current mock session", "sessionDefaultsReuse", 0, true),
    ).toThrow();
    expect(() =>
      assertSessionDefaultsName(
        sessionDefaultsName("sessionDefaultsReuse", 3),
        "sessionDefaultsReuse",
        3,
        true,
      ),
    ).toThrow();
    expect(() => assertSessionDefaultsName(undefined, "sessionDefaultsReuse", 2, true)).toThrow();
    expect(() =>
      assertSessionDefaultsName(
        sessionDefaultsName("sessionDefaultsReuse", 2),
        "sessionDefaultsReuse",
        2,
        true,
      ),
    ).not.toThrow();
  });
  it.each(scenarios)(
    "%s joins successful actual New response IDs exactly to startup observations",
    (scenario) => {
      const value = registry(scenario);
      const joins = value.allocations.map((item) =>
        assertSessionDefaultsResponse(value, response(value, item.index)),
      );
      expect(() => assertSessionDefaultsJoins(value, joins)).not.toThrow();
      expect(() => assertSessionDefaultsJoins(value, joins.slice(1))).toThrow();
      expect(() =>
        assertSessionDefaultsJoins(
          value,
          joins.map(() => joins[0]),
        ),
      ).toThrow();
      expect(() => assertSessionDefaultsJoins(value, [...joins, joins[0]])).toThrow();
      for (const patch of [
        { nonce: "foreign" },
        { sessionId: ids[0] },
        { index: 0 },
        { version: 2 },
      ])
        expect(() =>
          assertSessionDefaultsJoins(value, [{ ...joins[0], ...patch }, ...joins.slice(1)]),
        ).toThrow();
    },
  );
  it("rejects failed/root/foreign/misrouted/named/nonempty response projections", () => {
    const value = registry();
    const original = response(value, 1);
    for (const patch of [
      { ok: false },
      { sessionId: ids[0] },
      { sessionId: "55555555-5555-4555-8555-555555555555" },
      { cwd: "/foreign" },
      { sessionFile: "/foreign" },
      { sessionName: "named too soon" },
      { model: { provider: PROVIDER, id: "ambient" } },
      { stats: { totalMessages: 0 } },
      { stats: { totalMessages: 9, conversationMessages: 1 } },
    ]) {
      expect(() => assertSessionDefaultsResponse(value, { ...original, ...patch })).toThrow();
    }
  });
  it("accepts metadata-only nonzero SDK totals as zero conversation, not invented history", () => {
    const value = registry();
    const actual = response(value, 2);
    expect(actual.stats.totalMessages).toBeGreaterThan(0);
    expect(actual.stats.conversationMessages).toBe(0);
    expect(() => assertSessionDefaultsResponse(value, actual)).not.toThrow();
    expect(() => assertSessionDefaultsHistory([], null, identity)).not.toThrow();
    expect(() => assertSessionDefaultsHistory(ownHistoryRecords, null, identity)).toThrow();
    expect(() => assertSessionDefaultsHistory([null], null, identity)).toThrow();
  });
  it.each([1, 2])(
    "role%s requires exactly one own literal in context and refuses another role/seed/second user",
    (index) => {
      const input = sessionDefaultsInput("sessionDefaultsReuse", index);
      const messages = [
        { role: "user", content: [{ type: "text", text: input }], timestamp: 1 },
      ] as TranscriptContext["messages"];
      expect(() =>
        assertSessionDefaultsContext(messages, "sessionDefaultsReuse", index),
      ).not.toThrow();
      expect(() =>
        assertSessionDefaultsContext(messages, "sessionDefaultsReuse", index === 1 ? 2 : 1),
      ).toThrow();
      expect(() =>
        assertSessionDefaultsContext([...messages, ...messages], "sessionDefaultsReuse", index),
      ).toThrow();
      expect(() => assertSessionDefaultsContext([], "sessionDefaultsReuse", index)).toThrow();
      expect(() =>
        assertSessionDefaultsContext(
          [{ role: "user", content: [{ type: "text", text: ` ${input}` }], timestamp: 1 }],
          "sessionDefaultsReuse",
          index,
        ),
      ).toThrow();
      expect(() => assertSessionDefaultsContext(messages, "sessionDefaultsReuse", 3)).toThrow();
    },
  );
  it("requires distinct public entry IDs, exact own history and ordinary single text index0", () => {
    const input = sessionDefaultsInput("sessionDefaultsPin", 1);
    const messages = ownHistoryRecords;
    expect(assertSessionDefaultsHistory(messages, input, identity)).toBe(3);
    expect(assertSessionDefaultsHistory([], null, identity)).toBe(0);
    const system = messages[0] as Record<string, unknown>;
    const update = system.raw as Record<string, unknown>;
    const user = messages[1] as Record<string, unknown>;
    const assistant = messages[2] as Record<string, unknown>;
    for (const changed of [
      messages.slice(1),
      [...messages, user],
      [...messages, assistant],
      [...messages, system],
      [system, user, { role: "toolResult" }],
      [system, { ...user, text: "foreign" }, assistant],
      [system, user, { ...assistant, entryId: user.entryId }],
      [system, { ...user, parentEntryId: "foreign" }, assistant],
      [system, user, { ...assistant, parentEntryId: "foreign" }],
      [{ ...system, parentEntryId: undefined }, user, assistant],
      [
        system,
        user,
        {
          ...assistant,
          raw: {
            ...identity,
            role: "assistant",
            model: "foreign",
            stopReason: "stop",
            content: [{ type: "text", text: "Mock response." }],
          },
        },
      ],
      [
        system,
        user,
        {
          ...assistant,
          raw: {
            ...identity,
            role: "assistant",
            stopReason: "toolUse",
            content: [{ type: "text", text: "Mock response." }],
          },
        },
      ],
      [
        system,
        user,
        {
          ...assistant,
          raw: {
            ...identity,
            role: "assistant",
            stopReason: "stop",
            content: [
              { type: "text", text: "Mock response." },
              { type: "text", text: "padding" },
            ],
          },
        },
      ],
    ]) {
      expect(() => assertSessionDefaultsHistory(changed, input, identity)).toThrow();
    }
    for (const patch of [
      { role: "custom" },
      { content: [] },
      { timestamp: undefined },
      { sections: undefined },
      { sections: {} },
      { sections: { invalid: 1 } },
      { toolsAdded: undefined },
      { toolsAdded: [] },
      { toolsRemoved: [] },
      { customType: "unexpected" },
      { toolsAdded: [{ name: "unowned", description: "", parameters: {} }] },
      { toolsAdded: TOOLS.map(() => ({ name: TOOLS[0], description: "", parameters: {} })) },
    ]) {
      expect(() =>
        assertSessionDefaultsHistory(
          [{ ...system, raw: { ...update, ...patch } }, user, assistant],
          input,
          identity,
        ),
      ).toThrow();
    }
    expect(() => assertSessionDefaultsHistory([system], null, identity)).toThrow();
    expect(() =>
      assertSessionDefaultsHistory(messages, input, { ...identity, tools: undefined }),
    ).toThrow();
  });
});
