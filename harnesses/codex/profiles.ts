import { CodexRpcError, object, type NativeObject } from './transport.js';

/** Exact schema-pinned, peer-tested profiles; not native inference/readiness claims. */
export interface CodexProtocolProfile {
  readonly version: CodexProtocolVersion;
  /** Validated public envelope, paginated history, catalog and conservative approvals. */
  readonly publicProtocol: boolean;
  readonly settingsMutation: boolean;
}
export type CodexProtocolVersion = '0.155.0-alpha.16' | '0.166.0' | '0.180.0';
export const codexProtocolProfiles: Readonly<Record<CodexProtocolVersion, CodexProtocolProfile>> = {
  '0.155.0-alpha.16': { version: '0.155.0-alpha.16', publicProtocol: false, settingsMutation: true },
  '0.166.0': { version: '0.166.0', publicProtocol: true, settingsMutation: false },
  // Independently pinned public AND experimental 0.180.0 schema, not a version alias.
  '0.180.0': { version: '0.180.0', publicProtocol: true, settingsMutation: false },
};
export function isSupportedCodexVersion(version: string): version is CodexProtocolVersion {
  return Object.hasOwn(codexProtocolProfiles, version);
}
export const codexProtocolGuidance =
  'Validated Codex app-server protocol versions: this integration requires 0.155.0-alpha.16 exactly, 0.166.0 exactly or 0.180.0 exactly. Configure a tested version or ask the administrator to validate a new protocol profile; do not retry mutations automatically.';
export function codexProtocolProfile(result: NativeObject | undefined): CodexProtocolProfile {
  const version =
    typeof result?.userAgent === 'string'
      ? /^(?:[^/\s]+\/)?([^/\s]+)(?:\s|$)/.exec(result.userAgent)?.[1]
      : undefined;
  if (!version || !isSupportedCodexVersion(version))
    throw new CodexRpcError(codexProtocolGuidance, 'protocol');
  const profile = codexProtocolProfiles[version];
  if (
    profile.publicProtocol &&
    ['codexHome', 'platformFamily', 'platformOs'].some(
      (key) => typeof result?.[key] !== 'string' || !result[key],
    )
  ) {
    throw new CodexRpcError(`Invalid Codex initialize response. ${codexProtocolGuidance}`, 'protocol');
  }
  return profile;
}

/** Validate the public envelope fields consumed by the adapter, not every native variant. */
export function validatePublicThreadEnvelope(thread: NativeObject, response: NativeObject): void {
  for (const field of ['model', 'modelProvider', 'cwd']) {
    if (typeof response[field] !== 'string' || !response[field])
      throw new CodexRpcError(`Invalid Codex effective ${field}`, 'protocol');
  }
  const status = object(thread.status)?.type;
  if (!['idle', 'active', 'systemError'].includes(String(status)))
    throw new CodexRpcError(
      'Codex native thread is not loaded or has an invalid required status',
      'protocol',
    );
  if (
    !Array.isArray(thread.turns) ||
    !object(response.sandbox) ||
    response.approvalPolicy == null ||
    typeof response.approvalsReviewer !== 'string'
  )
    throw new CodexRpcError('Invalid Codex effective thread settings/history envelope', 'protocol');
}

/** No bounded page loader yet. Never turn a thin native bootstrap into blank success. */
export function incompleteHistory(thread: NativeObject, response: NativeObject): boolean {
  if (
    (thread.historyMode !== undefined && thread.historyMode !== 'legacy') ||
    response.turnsBackwardsCursor != null ||
    response.itemsBackwardsCursor != null ||
    !Array.isArray(thread.turns)
  )
    return true;
  return thread.turns.some((value) => {
    if (!value || typeof value !== 'object') return true;
    const turn = value as NativeObject;
    return (
      typeof turn.id !== 'string' ||
      !turn.id ||
      !Array.isArray(turn.items) ||
      (turn.itemsView !== undefined && turn.itemsView !== 'full')
    );
  });
}
