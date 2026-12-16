import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { API, MODEL, PROVIDER, sessionKey } from "./scriptedProviderPlans.js";
import {
  assertSessionDefaultsJoins,
  assertSessionDefaultsRegistry,
  assertSessionDefaultsStartup,
  defaultsObject,
  isSessionDefaultsScenario,
  sessionDefaultsMember,
  sessionDefaultsPlans,
  type SessionDefaultsAllocation,
  type SessionDefaultsJoin,
  type SessionDefaultsPlan,
  type SessionDefaultsRegistry,
  type SessionDefaultsScenario,
  type SessionDefaultsStartup,
} from "./scriptedProviderSessionDefaults.js";

import type { ScriptedControl } from "./scriptedProviderControl.js";
export class ScriptedControlDefaults {
  constructor(private readonly control: ScriptedControl) {}
  configureSessionDefaults(scenario: SessionDefaultsScenario, rootId: string, cwd: string): void {
    if (
      !isSessionDefaultsScenario(scenario) ||
      this.sessionDefaultsRegistry() ||
      this.control.loadedSessions().length !== 1 ||
      this.control.attempts().length
    )
      throw new Error("Defaults initial allocation refused");
    const root = this.control.read(`${sessionKey(rootId)}.sdk-start.json`);
    assertSessionDefaultsStartup(root, this.control.nonce);
    const plan: SessionDefaultsPlan = {
      version: 1,
      nonce: this.control.nonce,
      scenario,
      rootId,
      cwd,
      sessionRoot: join(dirname(this.control.root), "agent/sessions"),
    };
    assertSessionDefaultsRegistry(
      { plan, root, allocations: [] },
      {
        provider: PROVIDER,
        model: MODEL,
        api: API,
        extensionPath: this.control.loaded(rootId).extensionPath,
      },
    );
    this.control.write("session-defaults-plan.json", plan);
  }
  sessionDefaultsRegistry(): SessionDefaultsRegistry | undefined {
    if (!existsSync(this.control.path("session-defaults-plan.json"))) return undefined;
    const candidate = this.control.read("session-defaults-plan.json");
    if (
      !defaultsObject(candidate) ||
      candidate.version !== 1 ||
      candidate.nonce !== this.control.nonce ||
      !isSessionDefaultsScenario(candidate.scenario) ||
      typeof candidate.rootId !== "string" ||
      typeof candidate.cwd !== "string" ||
      typeof candidate.sessionRoot !== "string"
    )
      throw new Error("Invalid defaults plan receipt");
    const plan = candidate as unknown as SessionDefaultsPlan;
    const root = this.control.read(`${sessionKey(plan.rootId)}.sdk-start.json`);
    assertSessionDefaultsStartup(root, this.control.nonce);
    const allocations: SessionDefaultsAllocation[] = [];
    let missing = false;
    for (let index = 1; index <= sessionDefaultsPlans[plan.scenario].allocations; index++) {
      const key = `session-defaults-${index}.json`;
      if (!existsSync(this.control.path(key))) {
        missing = true;
        continue;
      }
      const allocation = this.control.read(key);
      if (missing || !defaultsObject(allocation) || !defaultsObject(allocation.startup))
        throw new Error("Defaults allocation gap");
      assertSessionDefaultsStartup(allocation.startup, this.control.nonce);
      if (
        JSON.stringify(allocation.startup) !==
        JSON.stringify(
          this.control.read(`${sessionKey(allocation.startup.sessionId)}.sdk-start.json`),
        )
      )
        throw new Error("Defaults allocation differs from actual SDK startup receipt");
      allocations.push(allocation as unknown as SessionDefaultsAllocation);
    }
    const registry = { plan, root, allocations: Object.freeze(allocations) };
    assertSessionDefaultsRegistry(registry, {
      provider: PROVIDER,
      model: MODEL,
      api: API,
      extensionPath: this.control.loaded(plan.rootId).extensionPath,
    });
    return Object.freeze(registry);
  }
  recordSessionDefaultsStartup(receipt: SessionDefaultsStartup): void {
    this.control.admitSession(receipt.sessionId);
    assertSessionDefaultsStartup(receipt, this.control.nonce);
    this.control.write(`${receipt.sessionId}.sdk-start.json`, receipt);

    const registry = this.sessionDefaultsRegistry();
    if (!registry) return;
    const allocation: SessionDefaultsAllocation = {
      version: 1,
      nonce: this.control.nonce,
      index: registry.allocations.length + 1,
      startup: receipt,
    };
    assertSessionDefaultsRegistry(
      { ...registry, allocations: [...registry.allocations, allocation] },
      {
        provider: PROVIDER,
        model: MODEL,
        api: API,
        extensionPath: this.control.loaded(registry.plan.rootId).extensionPath,
      },
    );
    this.control.write(`session-defaults-${allocation.index}.json`, allocation);
    this.control.bind(receipt.sessionId, registry.plan.scenario); // immediate finite membership before response/hello
  }
  joinSessionDefaultsResponse(joined: SessionDefaultsJoin): void {
    const registry = this.sessionDefaultsRegistry();
    if (!registry) throw new Error("Missing defaults registry");
    const member = sessionDefaultsMember(registry, joined.sessionId);
    if (
      joined.version !== 1 ||
      joined.nonce !== this.control.nonce ||
      joined.index !== member.index ||
      member.index === 0
    )
      throw new Error("Invalid defaults response join");
    this.control.write(`session-defaults-response-${member.index}.json`, joined);
  }
  requireSessionDefaultsJoins(): void {
    const registry = this.sessionDefaultsRegistry();
    if (
      !registry ||
      registry.allocations.length !== sessionDefaultsPlans[registry.plan.scenario].allocations
    )
      throw new Error("Missing defaults allocations");
    assertSessionDefaultsJoins(
      registry,
      registry.allocations.map((allocation) =>
        this.control.read(`session-defaults-response-${allocation.index}.json`),
      ),
    );
  }
}
