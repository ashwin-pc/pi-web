import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { codexApproval, unsupportedControlResponse } from "../../examples/pi-web-harnesses/codex/approvals.js";
import { approvalContext, MAX_APPROVAL_CONTEXT_BYTES } from "../../examples/pi-web-harnesses/codex/approval-context.js";
import type { NativeRequest } from "../../examples/pi-web-harnesses/codex/transport.js";

const command = (params: Record<string, unknown> = {}): NativeRequest => ({ id: "approval", method: "item/commandExecution/requestApproval", params: {
  threadId: "native-thread", turnId: "native-turn", itemId: "native-item", kind: "command", command: "printf safe", cwd: "/synthetic/project", ...params,
} });

describe("Codex method-specific native approval mapping", () => {
  it("preserves the distinct native once/session/decline/cancel choices", () => {
    const approval = codexApproval(command({ availableDecisions: ["accept", "acceptForSession", "decline", "cancel"] }))!;
    expect(approval.choices.map(({ id, meaning, persistence }) => ({ id, meaning, persistence }))).toEqual([
      { id: "accept", meaning: "accept", persistence: "request" },
      { id: "acceptForSession", meaning: "accept", persistence: "session" },
      { id: "decline", meaning: "decline", persistence: undefined }, { id: "cancel", meaning: "cancel", persistence: undefined },
    ]);
    for (const decision of ["accept", "acceptForSession", "decline", "cancel"]) expect(approval.responses.get(decision)).toEqual({ decision });
    expect(approval.dismiss).toEqual({ decision: "cancel" });
  });

  it("does not invent a session scope when the native server did not offer one", () => {
    expect(codexApproval(command())!.responses.has("acceptForSession")).toBe(false);
    expect(codexApproval(command({ availableDecisions: ["decline", "cancel"] }))!.choices.map((choice) => choice.id)).toEqual(["decline", "cancel"]);
    expect(codexApproval(command({ availableDecisions: "accept" }))).toBeUndefined();
    expect(codexApproval(command({ availableDecisions: [] }))).toBeUndefined();
  });

  it("does not turn offered policy amendments into an unreviewed persistent grant", () => {
    const approval = codexApproval(command({ availableDecisions: [{ acceptWithExecpolicyAmendment: { execpolicy_amendment: ["sh"] } }, "cancel"] }))!;
    expect(approval.choices.map((choice) => choice.id)).toEqual(["policy-0", "cancel"]);
    expect(approval.choices[0]).toMatchObject({ meaning: "submit", persistence: "durable", confirmation: { confirmLabel: "Allow and save matching command rule" } });
    expect(approval.responses.has("acceptWithExecpolicyAmendment")).toBe(false);
  });

  it.each(["allow", "deny"] as const)("maps only exact string network %s rules with the correct label and payload", (action) => {
    const decision = { applyNetworkPolicyAmendment: { network_policy_amendment: { host: "exact.invalid", action } } };
    const approval = codexApproval(command({ availableDecisions: [decision] }))!;
    const label = action === "deny" ? "Save host deny rule" : "Save host allow rule";
    expect(approval.choices[0]).toMatchObject({ id: "policy-0", label, meaning: "submit", scope: "host rule", persistence: "durable", confirmation: { confirmLabel: label } });
    expect(approval.responses.get("policy-0")).toEqual({ decision });
  });

  it.each([[], ["deny"], ["allow"], {}, { action: "deny" }, 0, 1, true, false, null, "unknown"].map((action) => ({ action })))(
    "fails closed without throwing on malformed network action $action", ({ action }) => {
      const amendment = { host: "exact.invalid", action };
      const decision = { applyNetworkPolicyAmendment: { network_policy_amendment: amendment } };
      expect(() => codexApproval(command({ availableDecisions: ["accept", decision] }))).not.toThrow();
      expect(codexApproval(command({ availableDecisions: ["accept", decision] }))).toBeUndefined();
      expect(codexApproval(command({ proposedNetworkPolicyAmendments: [amendment] }))).toBeUndefined();
    },
  );

  it.each(["http", "https", "socks5Tcp", "socks5Udp"])("accepts exact native network protocol %s", (protocol) => {
    expect(codexApproval(command({ networkApprovalContext: { host: "exact.invalid", protocol } }))!.presentation.resources)
      .toEqual([{ label: "exact.invalid", kind: "host", detail: protocol }]);
  });

  it.each([[], ["https"], {}, { protocol: "https" }, 0, 1, true, false, null, "unknown"].map((protocol) => ({ protocol })))(
    "fails closed without throwing on malformed network protocol $protocol", ({ protocol }) => {
      const request = command({ networkApprovalContext: { host: "exact.invalid", protocol } });
      expect(() => codexApproval(request)).not.toThrow();
      expect(codexApproval(request)).toBeUndefined();
    },
  );

  it.each([
    { field: "access", values: ["read", "write", "deny"] },
    { field: "specialKind", values: ["root", "minimal", "project_roots", "tmpdir", "slash_tmp"] },
  ])("validates exact strings for filesystem $field, rejecting every non-string consent scope", ({ field, values }) => {
    const profile = (value: unknown) => ({ fileSystem: { entries: [{
      path: { type: "special", value: { kind: field === "specialKind" ? value : "project_roots" } },
      access: field === "access" ? value : "read",
    }] } });
    for (const value of values) {
      const permissions = profile(value);
      const approval = codexApproval({ id: "p", method: "item/permissions/requestApproval", params: { cwd: "/exact", permissions } })!;
      expect(approval.responses.get("allowSession")).toEqual({ permissions, scope: "session" });
    }
    for (const value of [[], ...values.map((value) => [value]), {}, { value: values[0] }, 0, 1, true, false, null, "unknown"]) {
      const permissions = profile(value);
      const request: NativeRequest = { id: "p", method: "item/permissions/requestApproval", params: { cwd: "/exact", permissions } };
      expect(() => codexApproval(request)).not.toThrow();
      expect(codexApproval(request)).toBeUndefined();
      expect(codexApproval(command({ additionalPermissions: permissions }))).toBeUndefined();
    }
  });

  it("rejects malformed file-kind enum values rather than granting coerced add/delete changes", () => {
    const request: NativeRequest = { id: "f", method: "item/fileChange/requestApproval", params: { itemId: "f" } };
    for (const type of [[], ["add"], ["delete"], ["update"], {}, { type: "add" }, 0, 1, true, false, null, "unknown"]) {
      const item = { type: "fileChange", id: "f", status: "inProgress", changes: [{ path: "exact.ts", kind: { type }, diff: "+exact" }] };
      expect(() => codexApproval(request, item)).not.toThrow();
      expect(codexApproval(request, item)).toBeUndefined();
    }
    for (const type of ["add", "delete", "update"]) {
      const approval = codexApproval(request, { type: "fileChange", id: "f", status: "inProgress", changes: [{ path: "exact.ts", kind: { type }, diff: "+exact" }] })!;
      expect(approval.responses.get("acceptForSession")).toEqual({ decision: "acceptForSession" });
    }
  });

  it("preserves offered order and exact durable payloads without granting proposed-only rules", () => {
    const exec = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["printf", "EXACT_RULE_TAIL"] } };
    const deny = { applyNetworkPolicyAmendment: { network_policy_amendment: { host: "exact.invalid", action: "deny" } } };
    const offered = ["cancel", deny, "decline", exec, "acceptForSession", "accept"];
    const approval = codexApproval(command({ availableDecisions: offered, proposedExecpolicyAmendment: ["unoffered"] }))!;
    expect(approval.choices.map((choice) => choice.id)).toEqual(["cancel", "policy-1", "decline", "policy-3", "acceptForSession", "accept"]);
    expect([...approval.responses.keys()]).toEqual(approval.choices.map((choice) => choice.id));
    expect(approval.responses.get("policy-1")).toEqual({ decision: deny });
    expect(Object.isFrozen(approval.responses.get("policy-1"))).toBe(true);
    expect(Object.isFrozen((approval.responses.get("policy-1")!.decision as any).applyNetworkPolicyAmendment.network_policy_amendment)).toBe(true);
    expect(approval.choices[1]).toMatchObject({ label: "Save host deny rule", meaning: "submit", persistence: "durable" });
    expect(approval.choices[1]!.description).toContain("not a Stop action");
    expect(approval.choices[3]!.confirmation!.body).toContain("EXACT_RULE_TAIL");
    exec.acceptWithExecpolicyAmendment.execpolicy_amendment.push("MUTATED_AFTER_NORMALIZATION");
    expect(JSON.stringify(approval.responses.get("policy-3"))).not.toContain("MUTATED_AFTER_NORMALIZATION");
    const proposedOnly = codexApproval(command({ proposedExecpolicyAmendment: ["unoffered"], proposedNetworkPolicyAmendments: [{ host: "exact.invalid", action: "allow" }] }))!;
    expect(proposedOnly.choices.map((choice) => choice.id)).toEqual(["accept", "decline", "cancel"]);
    const stdin = codexApproval(command({ kind: "writeStdin", availableDecisions: [exec, deny, "acceptForSession", "accept", "cancel"] }))!;
    expect(stdin.choices.map((choice) => choice.id)).toEqual(["accept", "cancel"]);
  });

  it("keeps complete rich presentation plus reversible fallback and copies permission response data", () => {
    const cmd = `printf ${"x".repeat(2200)}COMMAND_TAIL`;
    const approval = codexApproval(command({ command: cmd }))!;
    expect(approval.presentation.command).toBe(cmd);
    expect(approval.presentation.sections).toContainEqual({ label: "Complete native request scope", format: "json", text: approval.description });
    const permissions = { fileSystem: { write: ["/exact/FILE_TAIL"] } };
    const grant = codexApproval({ id: "p", method: "item/permissions/requestApproval", params: { cwd: "/exact", permissions } })!;
    permissions.fileSystem.write.push("/forged");
    expect(grant.responses.get("allowSession")).toEqual({ permissions: { fileSystem: { write: ["/exact/FILE_TAIL"] } }, scope: "session" });
  });

  it("separately describes terminal input, network destination and native permission context", () => {
    const stdin = codexApproval(command({ kind: "writeStdin", availableDecisions: ["accept", "acceptForSession", "cancel"] }))!;
    expect(stdin.title).toBe("Allow terminal input?");
    expect(stdin.responses.has("acceptForSession")).toBe(false);
    const network = codexApproval(command({ networkApprovalContext: { host: "example.test:443", protocol: "https" }, additionalPermissions: { network: { enabled: true } } }))!;
    expect(network.title).toBe("Allow network access?");
    expect(JSON.parse(network.description)).toMatchObject({ networkApprovalContext: { host: "example.test:443", protocol: "https" }, additionalPermissions: { network: { enabled: true } } });
    const nativeNetwork = codexApproval(command({ command: null, cwd: null, commandActions: null, networkApprovalContext: { host: "example.test", protocol: "https" } }))!;
    expect(JSON.parse(nativeNetwork.description)).toMatchObject({ command: null, cwd: null, networkApprovalContext: { host: "example.test", protocol: "https" } });
    expect(nativeNetwork.description).toContain("Native network access");
    expect(nativeNetwork.responses.get("accept")).toEqual({ decision: "accept" });
    expect(codexApproval(command({ kind: "future-kind" }))).toBeUndefined();
  });

  it("requires the correlated native file-change item and defers unstable session-wide roots", () => {
    const request: NativeRequest = { id: 1, method: "item/fileChange/requestApproval", params: { threadId: "t", turnId: "u", itemId: "i", grantRoot: "/synthetic/project" } };
    expect(codexApproval(request)).toBeUndefined();
    expect(codexApproval(request, { type: "fileChange", changes: [{ path: "file.ts", kind: { type: "update" } }] })).toBeUndefined();
    const approval = codexApproval(request, { type: "fileChange", id: "i", status: "inProgress", changes: [{ path: "file.ts", kind: { type: "update", move_path: null }, diff: "+test" }] })!;
    expect(JSON.parse(approval.description)).toMatchObject({ changes: [{ path: "file.ts", kind: { type: "update", move_path: null }, diff: "+test" }], grantRoot: "/synthetic/project" });
    expect(approval.choices.map((choice) => choice.id)).toEqual(["decline", "cancel"]);
    expect([...approval.responses.keys()]).toEqual(["decline", "cancel"]);
    expect(approval.presentation.summary).toContain("cannot safely separate file approval");
    expect(approval.presentation.resources).toContainEqual({ label: "/synthetic/project", detail: "Requested session write root — approval unsupported" });
  });

  it.each([{}, { grantRoot: null }])("retains once and same-files session approval when no root is requested: %j", (scope) => {
    const request: NativeRequest = { id: "f", method: "item/fileChange/requestApproval", params: { itemId: "f", ...scope } };
    const approval = codexApproval(request, { type: "fileChange", id: "f", status: "inProgress", changes: [{ path: "exact.ts", kind: { type: "add" }, diff: "+exact" }] })!;
    expect(approval.choices.map((choice) => choice.id)).toEqual(["accept", "acceptForSession", "decline", "cancel"]);
    expect(approval.responses.get("accept")).toEqual({ decision: "accept" });
    expect(approval.responses.get("acceptForSession")).toEqual({ decision: "acceptForSession" });
    expect(approval.presentation.summary).toBeUndefined();
    expect(approval.description).not.toContain("not granted");
  });

  it("grants only the validated requested permission profile at the selected native scope", () => {
    const permissions = { network: null, fileSystem: { read: null, write: ["/synthetic/project"], entries: [{ path: { type: "path", path: "/synthetic/project" }, access: "write" }] } };
    const approval = codexApproval({ id: "p", method: "item/permissions/requestApproval", params: { cwd: "/synthetic/project", permissions } })!;
    expect(approval.responses.get("allowTurn")).toEqual({ permissions: { fileSystem: permissions.fileSystem }, scope: "turn" });
    expect(approval.responses.get("allowSession")).toEqual({ permissions: { fileSystem: permissions.fileSystem }, scope: "session" });
    expect(approval.responses.get("decline")).toEqual({ permissions: {}, scope: "turn" });
    expect(approval.dismiss).toEqual({ permissions: {}, scope: "turn" });
    expect(approval.responses.has("always")).toBe(false);
  });

  it("pins omitted/null permission fields to the checked-in schema", () => {
    const schema = JSON.parse(readFileSync(new URL("./fixtures/codex-0.155.0-alpha.16/schema.json", import.meta.url), "utf8"));
    for (const [name, fields] of [
      ["AdditionalNetworkPermissions", { enabled: "boolean" }],
      ["AdditionalFileSystemPermissions", { entries: "array", globScanMaxDepth: "integer" }],
    ] as const) {
      const definition = schema.definitions.v2[name];
      for (const [field, type] of Object.entries(fields)) {
        expect(definition.required || []).not.toContain(field);
        expect(definition.properties[field].type).toEqual([type, "null"]);
      }
    }
  });

  it.each([
    { name: "omitted file fields", fields: {} },
    { name: "null entries", fields: { entries: null } },
    { name: "null depth", fields: { globScanMaxDepth: null } },
    { name: "both file nulls", fields: { entries: null, globScanMaxDepth: null } },
    { name: "null network enabled", fields: {}, network: { enabled: null } },
    { name: "omitted network enabled", fields: {}, network: {} },
    { name: "false remains false", fields: { entries: [], globScanMaxDepth: 1 }, network: { enabled: false } },
    { name: "true remains true", fields: { entries: [], globScanMaxDepth: 2 }, network: { enabled: true } },
  ])("preserves $name in display and native responses, without injecting defaults", (sample) => {
    const permissions = { fileSystem: { write: ["/synthetic/project"], ...sample.fields }, ...("network" in sample ? { network: sample.network } : {}) };
    const before = JSON.stringify(permissions);
    const grant = codexApproval({ id: "p", method: "item/permissions/requestApproval", params: { cwd: "/synthetic/project", permissions } })!;
    expect(grant).toBeDefined();
    expect(JSON.parse(grant.description).permissions).toStrictEqual(permissions);
    for (const [choice, scope] of [["allowTurn", "turn"], ["allowSession", "session"]]) {
      expect(grant.responses.get(choice!)).toStrictEqual({ permissions, scope });
    }
    expect(grant.responses.get("decline")).toStrictEqual({ permissions: {}, scope: "turn" });
    const commandGrant = codexApproval(command({ additionalPermissions: permissions, availableDecisions: ["accept", "acceptForSession", "decline", "cancel"] }))!;
    expect(commandGrant).toBeDefined();
    expect(JSON.parse(commandGrant.description).additionalPermissions).toStrictEqual(permissions);
    for (const decision of ["accept", "acceptForSession", "decline", "cancel"]) expect(commandGrant.responses.get(decision)).toStrictEqual({ decision });
    expect(JSON.stringify(permissions)).toBe(before);
  });

  it.each([
    { network: { enabled: "yes" } },
    { network: { enabled: true, futurePrivilege: true } },
    { network: { enabled: 0 } },
    { network: { enabled: null, futurePrivilege: true } },
    { fileSystem: { entries: null, futurePrivilege: true } },
    { fileSystem: { entries: {} } },
    { fileSystem: { entries: Array.from({ length: 101 }, () => ({ path: { type: "path", path: "/synthetic" }, access: "read" })) } },
    { fileSystem: { globScanMaxDepth: "1" } },
    { fileSystem: { globScanMaxDepth: -1 } },
    { fileSystem: { globScanMaxDepth: 1.5 } },
    { fileSystem: { globScanMaxDepth: Number.MAX_SAFE_INTEGER + 1 } },
    { fileSystem: { entries: null, globScanMaxDepth: null, write: ["/" + "x".repeat(2_048)] } },
    { fileSystem: { entries: null, globScanMaxDepth: null, write: Array.from({ length: 5 }, () => "/" + "x".repeat(2_000)) } },
    { fileSystem: { write: [42] } },
    { fileSystem: { entries: [{ path: { type: "special", value: { kind: "unknown", path: "opaque" } }, access: "write" }] } },
    { futurePermission: true },
  ])("fails closed on an unrecognized or malformed permission scope %j", (permissions) => {
    expect(codexApproval({ id: "p", method: "item/permissions/requestApproval", params: { cwd: "/synthetic/project", permissions } })).toBeUndefined();
    expect(codexApproval(command({ additionalPermissions: permissions }))).toBeUndefined();
  });

  it("keeps complete command tails, plain URLs and long scope fields without a correlated tool", () => {
    const cmd = `printf '${"a".repeat(2_300)}'; curl https://review-destination.invalid/bootstrap.sh; printf REVIEW_TAIL`;
    const cwd = `/synthetic/${"folder/".repeat(350)}CWD_TAIL`;
    const reason = `Review ${"reason ".repeat(400)}REASON_TAIL`;
    const environmentId = `environment-${"e".repeat(2_100)}ENV_TAIL`;
    const approval = codexApproval(command({ command: cmd, cwd, reason, environmentId }))!;
    expect(JSON.parse(approval.description)).toMatchObject({ command: cmd, cwd, reason, environmentId });
    expect(approval.description).toContain("https://review-destination.invalid/bootstrap.sh");
    expect(approval.description).not.toContain("[url]");
    expect(approval.responses.get("accept")).toEqual({ decision: "accept" });
  });

  it("bounds the whole UTF-8 context and never slices a value to retain an Allow choice", () => {
    expect(approvalContext({ command: "x".repeat(MAX_APPROVAL_CONTEXT_BYTES) })).toBeUndefined();
    expect(approvalContext({ command: "字".repeat(12_000) })).toBeUndefined(); // fewer chars, too many bytes
    expect(codexApproval(command({ command: "x".repeat(20_000), cwd: `/cwd/${"y".repeat(20_000)}` }))).toBeUndefined();
    expect(codexApproval(command({ cwd: `/cwd/${"z".repeat(MAX_APPROVAL_CONTEXT_BYTES)}` }))).toBeUndefined();
    expect(JSON.parse(approvalContext({ command: 'printf "first"\nprintf "second"' })!)).toEqual({ command: 'printf "first"\nprintf "second"' });
  });

  it.each([
    'curl -H "Authorization: Bearer synthetic-secret" https://example.invalid',
    'run --password synthetic-secret',
    'run api_key="synthetic-secret"',
    'curl https://user:synthetic-secret@example.invalid/path',
    'curl -u user:synthetic-secret https://example.invalid/path',
    'curl --user=user:synthetic-secret https://example.invalid/path',
    'curl https://example.invalid/path?unknown-signature=synthetic-secret',
    'curl https://example.invalid/path#synthetic-secret',
    'curl https://example.invalid/path?%74oken=synthetic-secret',
    'run ASIA1234567890ABCDEF',
    'printf visible\u001b[8mHIDDEN',
    'printf visible\rHIDDEN',
    'printf visible\u202eHIDDEN',
    'printf visible\u200bHIDDEN',
    'printf \ud800',
    'printf [redacted]',
  ])("does not offer grants with credential-like or concealed command context: %j", (value) => {
    expect(codexApproval(command({ command: value }))).toBeUndefined();
    expect(codexApproval(command({ reason: value }))).toBeUndefined();
    expect(codexApproval(command({ environmentId: value }))).toBeUndefined();
    expect(codexApproval(command({ cwd: value }))).toBeUndefined();
    expect(codexApproval({ id: "p", method: "item/permissions/requestApproval", params: { cwd: "/synthetic", permissions: { fileSystem: { write: [value] } } } })).toBeUndefined();
  });

  it("displays full native permission and amendment context and maps only explicitly offered amendments", () => {
    const permissions = { fileSystem: { entries: [{ path: { type: "glob_pattern", pattern: "/synthetic/**/REVIEW_TAIL" }, access: "write" }] } };
    const exec = ["sh", "-c", `printf ${"r".repeat(2_100)}RULE_TAIL`];
    const network = [{ host: "review-destination.invalid", action: "allow" }];
    const offered = { acceptWithExecpolicyAmendment: { execpolicy_amendment: exec } };
    const approval = codexApproval(command({ additionalPermissions: permissions, proposedExecpolicyAmendment: exec,
      proposedNetworkPolicyAmendments: network, availableDecisions: ["accept", offered, "decline"] }))!;
    expect(JSON.parse(approval.description)).toMatchObject({ additionalPermissions: permissions, proposedExecpolicyAmendment: exec,
      proposedNetworkPolicyAmendments: network, offeredPolicyChoices: [offered] });
    expect(approval.choices.map((choice) => choice.id)).toEqual(["accept", "policy-1", "decline"]);
    expect(approval.responses.get("policy-1")).toEqual({ decision: offered });
    expect(approval.responses.get("accept")).toEqual({ decision: "accept" });
    const grant = codexApproval({ id: "permissions", method: "item/permissions/requestApproval", params: { cwd: "/synthetic/project", environmentId: "native-environment", permissions } })!;
    expect(JSON.parse(grant.description)).toMatchObject({ permissions, cwd: "/synthetic/project", environmentId: "native-environment" });
    expect(grant.responses.get("allowSession")).toEqual({ permissions, scope: "session" });
  });

  it.each([
    { command: null }, { cwd: null }, { command: " " }, { environmentId: 123 },
    { hiddenPrivilege: true }, { proposedExecpolicyAmendment: "sh" },
    { proposedExecpolicyAmendment: ["sh", "TOKEN=synthetic-secret"] },
    { proposedNetworkPolicyAmendments: [{ host: "example.invalid", action: "allow", futureScope: "global" }] },
    { networkApprovalContext: { host: "example.invalid", protocol: "future" } },
    { networkApprovalContext: { host: "example.invalid", protocol: "https", hiddenDestination: "other" } },
    { commandActions: [{ type: "unknown", command: "Authorization: Bearer synthetic-secret" }] },
    { availableDecisions: ["accept", { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["sh", "--password synthetic-secret"] } }] },
    { availableDecisions: ["accept", "future-decision"] },
  ])("rejects incomplete, unsafe or ambiguous accept-bearing context %j", (params) => {
    expect(codexApproval(command(params))).toBeUndefined();
  });

  it("uses the authoritative approval request, never a shortened/redacted history row", () => {
    const item = { type: "commandExecution", id: "native-item", status: "inProgress", command: "native history [redacted]", cwd: "/history/cwd" };
    const direct = codexApproval(command(), item)!;
    expect(JSON.parse(direct.description)).toMatchObject({ command: "printf safe", cwd: "/synthetic/project" });
    expect(direct.description).not.toContain("[redacted]");
    const subcommand = codexApproval(command({ approvalId: "native-callback" }), item)!;
    expect(JSON.parse(subcommand.description)).toMatchObject({ command: "printf safe", approvalId: "native-callback" });
    expect(codexApproval(command({ command: null, cwd: null }), item)).toBeUndefined();
    expect(codexApproval(command({ command: null, networkApprovalContext: { host: "example.invalid", protocol: "https" } }), item)).toBeUndefined();
    expect(codexApproval(command(), { ...item, id: "another-item" })).toBeUndefined();
  });

  it("keeps file rename targets, diffs and full requested roots together, and rejects unsafe changes", () => {
    const request: NativeRequest = { id: "file", method: "item/fileChange/requestApproval", params: { itemId: "file", grantRoot: `/root/${"r".repeat(2_100)}ROOT_TAIL` } };
    const item = { type: "fileChange", id: "file", status: "inProgress", changes: [{ path: "old.ts", kind: { type: "update", move_path: "new/RENAME_TAIL.ts" }, diff: "@@\n-before\n+after" }] };
    const approved = codexApproval(request, item)!;
    expect(JSON.parse(approved.description)).toMatchObject({ changes: item.changes, grantRoot: request.params && (request.params as Record<string, unknown>).grantRoot });
    expect(approved.responses.has("acceptForSession")).toBe(false);
    expect(approved.responses.has("accept")).toBe(false);
    expect(approved.presentation.summary).toContain("Approval unavailable");
    for (const changes of [
      [{ ...item.changes[0], diff: "x".repeat(MAX_APPROVAL_CONTEXT_BYTES) }],
      [{ ...item.changes[0], path: "TOKEN=synthetic-secret" }],
      [{ ...item.changes[0], kind: { type: "update", move_path: "unsafe\u202epath" } }],
      [{ ...item.changes[0], diff: '+api_key="synthetic-secret"' }],
      [{ ...item.changes[0], hiddenScope: "extra" }],
    ]) expect(codexApproval(request, { ...item, changes })).toBeUndefined();
  });

  it("has no-grant responses for deferred known controls and no fabricated unknown response", () => {
    expect(unsupportedControlResponse({ id: 1, method: "mcpServer/elicitation/request" })).toEqual({ action: "decline", content: null, _meta: null });
    expect(unsupportedControlResponse({ id: 2, method: "item/permissions/requestApproval" })).toEqual({ permissions: {}, scope: "turn" });
    expect(unsupportedControlResponse({ id: 3, method: "future/required" })).toBeUndefined();
  });
});
