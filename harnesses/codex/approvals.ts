import { object, type NativeObject, type NativeRequest } from './transport.js';
import { approvalContext, ownedApprovalResponse } from './approval-context.js';
import { codexProtocolProfiles, type CodexProtocolVersion } from './profiles.js';
import type { InteractionChoiceDto, InteractionPresentationDto } from '@ashwin-pc/pi-web/harnesses';

export interface CodexApprovalChoice extends InteractionChoiceDto {}

/** Responses stay server-side. A browser selects an ID, never supplies native policy JSON. */
export interface CodexApproval {
  title: string;
  description: string;
  presentation: InteractionPresentationDto;
  choices: CodexApprovalChoice[];
  responses: ReadonlyMap<string, NativeObject>;
  dismiss: NativeObject;
}

function onlyKeys(value: NativeObject, keys: string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

/** Native consent enums accept exact JSON strings only, never coercible values. */
function enumString<T extends string>(value: unknown, values: readonly T[]): value is T {
  return typeof value === 'string' && values.includes(value as T);
}

function paths(value: unknown): boolean {
  return (
    value === null ||
    (Array.isArray(value) &&
      value.length <= 100 &&
      value.every((path) => typeof path === 'string' && path.length <= 2_048))
  );
}

function filesystemEntry(value: unknown): boolean {
  const entry = object(value);
  const path = object(entry?.path);
  if (
    !entry ||
    !path ||
    !onlyKeys(entry, ['path', 'access']) ||
    !enumString(entry.access, ['read', 'write', 'deny'])
  )
    return false;
  if (path.type === 'path') return onlyKeys(path, ['type', 'path']) && typeof path.path === 'string';
  if (path.type === 'glob_pattern')
    return onlyKeys(path, ['type', 'pattern']) && typeof path.pattern === 'string';
  const special = object(path.value);
  return (
    path.type === 'special' &&
    onlyKeys(path, ['type', 'value']) &&
    !!special &&
    enumString(special.kind, ['root', 'minimal', 'project_roots', 'tmpdir', 'slash_tmp']) &&
    onlyKeys(special, ['kind', 'subpath']) &&
    (special.subpath == null || typeof special.subpath === 'string')
  );
}

/** Validate the displayed scope; do not evaluate paths or build a second permission policy.
 * The pinned schema permits omitted/null optional fields. Skip their value checks,
 * but retain the supplied representation; never turn no-value into a default grant.
 */
function permissionProfile(value: unknown, minimumDepth = 0): NativeObject | undefined {
  const profile = object(value);
  if (!profile || !onlyKeys(profile, ['network', 'fileSystem'])) return;
  if (profile.network != null) {
    const network = object(profile.network);
    if (
      !network ||
      !onlyKeys(network, ['enabled']) ||
      (network.enabled != null && typeof network.enabled !== 'boolean')
    )
      return;
  }
  if (profile.fileSystem != null) {
    const filesystem = object(profile.fileSystem);
    if (!filesystem || !onlyKeys(filesystem, ['read', 'write', 'entries', 'globScanMaxDepth'])) return;
    if (filesystem.read !== undefined && !paths(filesystem.read)) return;
    if (filesystem.write !== undefined && !paths(filesystem.write)) return;
    if (
      filesystem.entries != null &&
      (!Array.isArray(filesystem.entries) ||
        filesystem.entries.length > 100 ||
        !filesystem.entries.every(filesystemEntry))
    )
      return;
    if (
      filesystem.globScanMaxDepth != null &&
      (!Number.isSafeInteger(filesystem.globScanMaxDepth) ||
        Number(filesystem.globScanMaxDepth) < minimumDepth)
    )
      return;
  }
  if (JSON.stringify(profile).length > 8_192) return;
  return Object.fromEntries(Object.entries(profile).filter(([, entry]) => entry !== null));
}

function basicChoices(offered: unknown, allowSession: boolean): CodexApprovalChoice[] {
  const supported: CodexApprovalChoice[] = [
    {
      id: 'accept',
      label: 'Allow once',
      meaning: 'accept',
      scope: 'once',
      persistence: 'request',
      description: 'Approve this action only.',
    },
    ...(allowSession
      ? [
          {
            id: 'acceptForSession',
            label: 'Allow matching actions this session',
            meaning: 'accept',
            scope: 'session',
            persistence: 'session',
            description:
              'Reuse approval in the same native session-scoped approval cache; not all tools or commands.',
          } as const,
        ]
      : []),
    {
      id: 'decline',
      label: 'Decline action',
      meaning: 'decline',
      description: 'Deny this action; the agent may continue the turn.',
    },
    {
      id: 'cancel',
      label: 'Stop turn',
      meaning: 'cancel',
      description: 'Deny this action and interrupt the native turn.',
    },
  ];
  if (!Array.isArray(offered)) return supported.filter((choice) => choice.id !== 'acceptForSession');
  return offered.flatMap((id) => {
    const choice = supported.find((entry) => entry.id === id);
    return choice ? [choice] : [];
  });
}

const commonKeys = ['threadId', 'turnId', 'itemId', 'startedAtMs', 'reason'];
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const optionalString = (value: unknown): boolean => value == null || nonempty(value);

function execPolicy(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.length <= 100 && value.every(nonempty);
}
function networkPolicy(value: unknown): boolean {
  const amendment = object(value);
  return (
    !!amendment &&
    onlyKeys(amendment, ['host', 'action']) &&
    nonempty(amendment.host) &&
    enumString(amendment.action, ['allow', 'deny'])
  );
}

function commandActions(value: unknown): boolean {
  return (
    value == null ||
    (Array.isArray(value) &&
      value.length <= 100 &&
      value.every((entry) => {
        const action = object(entry);
        if (!action || !nonempty(action.command)) return false;
        if (action.type === 'unknown') return onlyKeys(action, ['type', 'command']);
        if (action.type === 'read')
          return (
            onlyKeys(action, ['type', 'command', 'name', 'path']) &&
            nonempty(action.name) &&
            nonempty(action.path)
          );
        if (action.type === 'listFiles')
          return onlyKeys(action, ['type', 'command', 'path']) && optionalString(action.path);
        return (
          action.type === 'search' &&
          onlyKeys(action, ['type', 'command', 'query', 'path']) &&
          optionalString(action.query) &&
          optionalString(action.path)
        );
      }))
  );
}

export function codexApproval(
  request: NativeRequest,
  pendingItem?: NativeObject,
  version: CodexProtocolVersion = '0.155.0-alpha.16',
): CodexApproval | undefined {
  const { publicProtocol } = codexProtocolProfiles[version];
  const params = object(request.params);
  if (!params || (params.reason != null && typeof params.reason !== 'string')) return;
  const responses = new Map<string, NativeObject>();
  if (request.method === 'item/commandExecution/requestApproval') {
    // initialize negotiates experimentalApi: 0.166 sends availableDecisions even
    // though the public schema omits it. The list may narrow, never widen, consent.
    if (publicProtocol && params.additionalPermissions != null) return;
    if (
      !onlyKeys(params, [
        ...commonKeys,
        'kind',
        'approvalId',
        'environmentId',
        'command',
        'cwd',
        'commandActions',
        'additionalPermissions',
        'networkApprovalContext',
        'proposedExecpolicyAmendment',
        'proposedNetworkPolicyAmendments',
        'availableDecisions',
      ])
    )
      return;
    const kind = params.kind ?? 'command';
    if (
      (kind !== 'command' && kind !== 'writeStdin') ||
      !optionalString(params.environmentId) ||
      !optionalString(params.approvalId)
    )
      return;
    if (!commandActions(params.commandActions)) return;
    const permissions =
      params.additionalPermissions == null
        ? undefined
        : permissionProfile(params.additionalPermissions, publicProtocol ? 1 : 0);
    if (params.additionalPermissions != null && !permissions) return;
    const network = object(params.networkApprovalContext);
    if (
      params.networkApprovalContext != null &&
      (!network ||
        !onlyKeys(network, ['host', 'protocol']) ||
        !nonempty(network.host) ||
        !enumString(network.protocol, ['http', 'https', 'socks5Tcp', 'socks5Udp']))
    )
      return;
    const execAmendment = params.proposedExecpolicyAmendment;
    if (execAmendment != null && !execPolicy(execAmendment)) return;
    const networkAmendments = params.proposedNetworkPolicyAmendments;
    if (
      networkAmendments != null &&
      (!Array.isArray(networkAmendments) ||
        networkAmendments.length > 100 ||
        !networkAmendments.every(networkPolicy))
    )
      return;
    if (
      params.availableDecisions != null &&
      (!Array.isArray(params.availableDecisions) || params.availableDecisions.length > 100)
    )
      return;
    const offeredPolicyChoices: NativeObject[] = [];
    for (const choice of (params.availableDecisions ?? []) as unknown[]) {
      if (typeof choice === 'string') {
        if (!['accept', 'acceptForSession', 'decline', 'cancel'].includes(choice)) return;
        continue;
      }
      const decision = object(choice);
      const exec = object(decision?.acceptWithExecpolicyAmendment);
      const network = object(decision?.applyNetworkPolicyAmendment);
      if (!decision) return;
      const knownExec =
        exec &&
        onlyKeys(decision, ['acceptWithExecpolicyAmendment']) &&
        onlyKeys(exec, ['execpolicy_amendment']) &&
        execPolicy(exec.execpolicy_amendment);
      const knownNetwork =
        network &&
        onlyKeys(decision, ['applyNetworkPolicyAmendment']) &&
        onlyKeys(network, ['network_policy_amendment']) &&
        networkPolicy(network.network_policy_amendment);
      if (!knownExec && !knownNetwork) return;
      offeredPolicyChoices.push(decision);
    }
    if (pendingItem && (pendingItem.type !== 'commandExecution' || pendingItem.id !== params.itemId)) return;
    // Native approval requests retain the exact command; history may be shortened
    // or redacted by Codex itself. Never fill missing consent fields from that row.
    const command = params.command;
    const cwd = params.cwd;
    // Codex's explicit Network presentation intentionally omits command/cwd.
    // Review that native host/protocol scope, never a fabricated command fallback.
    const networkOnly = !!network && command == null && cwd == null && params.commandActions == null;
    if (!networkOnly && (!nonempty(command) || !nonempty(cwd))) return;
    const context = {
      kind,
      command: command ?? null,
      cwd: cwd ?? null,
      environmentId: params.environmentId ?? null,
      reason: params.reason ?? null,
      ...(networkOnly
        ? { reviewScope: 'Native network access for the shown host/protocol; no command or cwd supplied' }
        : {}),
      ...(params.commandActions != null ? { commandActions: params.commandActions } : {}),
      ...(network ? { networkApprovalContext: network } : {}),
      ...(permissions ? { additionalPermissions: permissions } : {}),
      ...(execAmendment != null ? { proposedExecpolicyAmendment: execAmendment } : {}),
      ...(networkAmendments != null ? { proposedNetworkPolicyAmendments: networkAmendments } : {}),
      ...(offeredPolicyChoices.length ? { offeredPolicyChoices } : {}),
      ...(execAmendment != null || networkAmendments != null || offeredPolicyChoices.length
        ? {
            policyAmendments:
              'Only explicitly offered save-rule actions apply amendments; ordinary Allow actions do not',
          }
        : {}),
      ...(params.approvalId ? { approvalId: params.approvalId } : {}),
    };
    const description = approvalContext(context);
    if (!description) return;
    const allowPersistent = version === '0.155.0-alpha.16' && kind === 'command';
    const choices = Array.isArray(params.availableDecisions)
      ? params.availableDecisions.flatMap((decision, index): CodexApprovalChoice[] => {
          if (typeof decision === 'string') return basicChoices([decision], allowPersistent);
          if (!allowPersistent) return [];
          const body = approvalContext(decision);
          if (!body) return [];
          const exec = object(object(decision)?.acceptWithExecpolicyAmendment);
          const amendment = object(
            object(object(decision)?.applyNetworkPolicyAmendment)?.network_policy_amendment,
          );
          const id = `policy-${index}`;
          const label = exec
            ? 'Allow and save matching command rule'
            : amendment?.action === 'deny'
              ? 'Save host deny rule'
              : 'Save host allow rule';
          responses.set(id, ownedApprovalResponse({ decision }));
          return [
            {
              id,
              label,
              meaning: 'submit',
              scope: exec ? 'matching commands' : 'host rule',
              persistence: 'durable',
              description: exec
                ? 'Approve this command and save the exact rule for future matching commands.'
                : 'Save the exact host rule. The native engine determines the current request outcome; this is not a Stop action.',
              confirmation: {
                title: label,
                body: `${exec ? 'Future matching commands' : 'Persistent host rule'}\n${body}\n\nCurrent request context:\n${description}`,
                confirmLabel: label,
              },
            },
          ];
        })
      : basicChoices(undefined, false);
    if (!choices.length || new Set(choices.map((choice) => choice.id)).size !== choices.length) return;
    for (const choice of choices)
      if (!responses.has(choice.id)) responses.set(choice.id, ownedApprovalResponse({ decision: choice.id }));
    const presentation: InteractionPresentationDto = {
      operation: kind === 'writeStdin' ? 'terminal-input' : network ? 'network' : 'command',
      ...(typeof command === 'string' ? { command } : {}),
      ...(typeof cwd === 'string' ? { cwd } : {}),
      ...(network
        ? { resources: [{ label: String(network.host), kind: 'host', detail: String(network.protocol) }] }
        : {}),
      sections: [{ label: 'Complete native request scope', format: 'json', text: description }],
    };
    return {
      title:
        kind === 'writeStdin'
          ? 'Allow terminal input?'
          : network
            ? 'Allow network access?'
            : 'Allow command?',
      description,
      presentation,
      choices,
      responses: new Map(choices.map((choice) => [choice.id, responses.get(choice.id)!])),
      dismiss: { decision: 'cancel' },
    };
  }
  if (request.method === 'item/fileChange/requestApproval') {
    if (!onlyKeys(params, [...commonKeys, 'grantRoot']) || !optionalString(params.grantRoot)) return;
    // The request itself omits changes. Never approve without its exact native item.
    const changes =
      pendingItem?.type === 'fileChange' &&
      pendingItem.id === params.itemId &&
      pendingItem.status === 'inProgress' &&
      Array.isArray(pendingItem.changes)
        ? pendingItem.changes
        : undefined;
    if (!changes?.length || changes.length > 100) return;
    for (const entry of changes) {
      const change = object(entry);
      const kind = object(change?.kind);
      if (
        !change ||
        !onlyKeys(change, ['path', 'kind', 'diff']) ||
        !nonempty(change.path) ||
        typeof change.diff !== 'string' ||
        !kind
      )
        return;
      if (kind.type === 'update') {
        if (!onlyKeys(kind, ['type', 'move_path']) || !optionalString(kind.move_path)) return;
      } else if (!enumString(kind.type, ['add', 'delete']) || !onlyKeys(kind, ['type'])) return;
    }
    // grantRoot is already part of the native request. Omitting it from a response
    // is not proof that accept would deny the requested root grant.
    const rootRequested = params.grantRoot != null;
    const rootWarning =
      'Approval unavailable: this request asks for writes under the displayed root for the remainder of the session. Native grantRoot behavior is unstable; this host cannot safely separate file approval from the requested root grant. Decline or Stop only.';
    const description = approvalContext({
      changes,
      reason: params.reason ?? null,
      grantRoot: params.grantRoot ?? null,
      scope: rootRequested
        ? rootWarning
        : 'Approval covers this change or future changes to the same files this session.',
    });
    if (!description) return;
    const choices = basicChoices(
      rootRequested ? ['decline', 'cancel'] : ['accept', 'acceptForSession', 'decline', 'cancel'],
      !rootRequested,
    );
    const session = choices.find((choice) => choice.id === 'acceptForSession');
    if (session) {
      session.label = 'Allow these files this session';
      session.description = 'Approve these changes and future changes to the same files this session.';
    }
    for (const choice of choices) responses.set(choice.id, ownedApprovalResponse({ decision: choice.id }));
    const presentation: InteractionPresentationDto = {
      operation: 'file-change',
      ...(rootRequested ? { summary: rootWarning } : {}),
      resources: [
        ...changes.map((entry) => ({ label: String(object(entry)!.path), kind: 'file' as const })),
        ...(rootRequested
          ? [
              {
                label: String(params.grantRoot),
                detail: 'Requested session write root — approval unsupported',
              },
            ]
          : []),
      ],
      sections: [
        { label: 'Complete changes and scope', format: 'json', text: description },
        ...changes.map((entry) => ({
          label: String(object(entry)!.path),
          format: 'diff' as const,
          text: String(object(entry)!.diff),
        })),
      ],
    };
    return {
      title: 'Allow file changes?',
      description,
      presentation,
      choices,
      responses,
      dismiss: { decision: 'cancel' },
    };
  }
  if (request.method === 'item/permissions/requestApproval') {
    if (
      !onlyKeys(params, [...commonKeys, 'environmentId', 'cwd', 'permissions']) ||
      !nonempty(params.cwd) ||
      !optionalString(params.environmentId)
    )
      return;
    const permissions = permissionProfile(params.permissions, publicProtocol ? 1 : 0);
    if (!permissions) return;
    const description = approvalContext({
      permissions,
      cwd: params.cwd,
      environmentId: params.environmentId ?? null,
      reason: params.reason ?? null,
    });
    if (!description) return;
    const choices: CodexApprovalChoice[] = [
      {
        id: 'allowTurn',
        label: 'Allow for this turn',
        meaning: 'accept',
        scope: 'turn',
        persistence: 'turn',
        description: 'Grant only the displayed permission profile for this turn.',
      },
      {
        id: 'allowSession',
        label: 'Allow for this session',
        meaning: 'accept',
        scope: 'session',
        persistence: 'session',
        description: 'Grant only the displayed permission profile for this session.',
      },
      {
        id: 'decline',
        label: 'Do not grant',
        meaning: 'decline',
        description: 'Return an empty permission grant.',
      },
    ];
    responses.set('allowTurn', ownedApprovalResponse({ permissions, scope: 'turn' }));
    responses.set('allowSession', ownedApprovalResponse({ permissions, scope: 'session' }));
    responses.set('decline', ownedApprovalResponse({ permissions: {}, scope: 'turn' }));
    return {
      title: 'Grant requested permissions?',
      description,
      presentation: {
        operation: 'permissions',
        cwd: params.cwd,
        sections: [{ label: 'Complete requested permissions', format: 'json', text: description }],
      },
      choices,
      responses,
      dismiss: { permissions: {}, scope: 'turn' },
    };
  }
  return undefined;
}

/** Known unimplemented control protocols have documented no-grant replies. */
export function unsupportedControlResponse(request: NativeRequest): NativeObject | undefined {
  if (request.method === 'mcpServer/elicitation/request')
    return { action: 'decline', content: null, _meta: null };
  if (request.method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' };
  if (
    request.method === 'item/commandExecution/requestApproval' ||
    request.method === 'item/fileChange/requestApproval'
  )
    return { decision: 'cancel' };
  return undefined;
}
