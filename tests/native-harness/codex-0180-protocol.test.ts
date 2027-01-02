import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createCodexAdapter } from '../../harnesses/codex/index.js';
import { controlPeer, peerForThread, readObserved } from './fixtures/codex-peer-control.js';
import { codexApproval } from '../../harnesses/codex/approvals.js';
import { codexProtocolProfile, isSupportedCodexVersion } from '../../harnesses/codex/profiles.js';

const root = join(import.meta.dirname, 'fixtures/codex-0.180.0');
const load = async (file: string) => JSON.parse(await readFile(join(root, file), 'utf8'));

it('pins independently extracted official 0.180.0 public and negotiated experimental schemas', async () => {
  const pin = await load('pin.json');
  expect(pin.package.tarball).toBe(
    'https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-darwin-arm64.tgz',
  );
  expect(pin.package.integrity).toMatch(/^sha512-/);
  const schemaPins = Object.entries(pin).filter(([key]) => /^(public|experimental)\//.test(key));
  expect(schemaPins).toHaveLength(62);
  for (const [, digest] of schemaPins) expect(digest).toMatch(/^[a-f0-9]{64}$/);
  for (const [file, digest] of Object.entries(pin.contractSha256)) {
    expect(
      createHash('sha256')
        .update(await readFile(join(root, file)))
        .digest('hex'),
      file,
    ).toBe(digest);
  }
});

it('negotiates exact 0.180.0 initialize identity, never CLI build suffixes or unknown releases', () => {
  const envelope = { codexHome: '/owned/codex', platformFamily: 'unix', platformOs: 'macos' };
  expect(codexProtocolProfile({ ...envelope, userAgent: 'pi_web/0.180.0 (fixture)' })).toEqual({
    version: '0.180.0',
    publicProtocol: true,
    settingsMutation: false,
  });
  for (const version of [
    '0.180.0.1123',
    '0.180.0.1123 (stable)',
    '0.180.1',
    '0.180.0-alpha.1',
    '0.180.0+build',
    '0.181.0',
    '0.180.0/extra',
    'toString',
    '__proto__',
  ]) {
    expect(isSupportedCodexVersion(version)).toBe(false);
    expect(() => codexProtocolProfile({ ...envelope, userAgent: `pi_web/${version}` })).toThrow(
      /Validated Codex/,
    );
  }
  for (const field of ['codexHome', 'platformFamily', 'platformOs'])
    expect(() => codexProtocolProfile({ ...envelope, [field]: '', userAgent: 'pi_web/0.180.0' })).toThrow(
      /Invalid Codex initialize/,
    );
});

it('pins consumed operation and settings surfaces, distinguishing public from experimental', async () => {
  const pub = await load('public-contract.json');
  const exp = await load('experimental-contract.json');
  for (const method of [
    'thread/start',
    'thread/resume',
    'thread/read',
    'thread/turns/list',
    'thread/revert',
    'model/list',
    'turn/start',
    'turn/interrupt',
  ])
    expect(pub['ClientRequest.json'].methods).toContain(method);
  for (const method of ['thread/settings/update', 'turn/settings/update']) {
    expect(pub['ClientRequest.json'].methods).not.toContain(method);
    expect(exp['ClientRequest.json'].methods).toContain(method);
  }
  expect(pub['v1/InitializeResponse.json'].required).toEqual([
    'codexHome',
    'platformFamily',
    'platformOs',
    'userAgent',
  ]);
  expect(exp['v2/ThreadStartParams.json'].properties).toContain('historyMode');
  expect(pub['v2/ThreadStartParams.json'].properties).not.toContain('historyMode');
  for (const file of ['v2/ThreadStartResponse.json', 'v2/ThreadResumeResponse.json'])
    expect(pub[file].required).toEqual([
      'approvalPolicy',
      'approvalsReviewer',
      'cwd',
      'model',
      'modelProvider',
      'sandbox',
      'thread',
    ]);
  expect(pub['v2/ThreadResumeResponse.json'].properties).toContain('itemsRevision');
  expect(exp['v2/TurnStartParams.json'].required).toEqual(['input', 'threadId']);
  for (const field of ['model', 'effort', 'approvalPolicy', 'sandboxPolicy'])
    expect(exp['v2/TurnStartParams.json'].properties).toContain(field);
  expect(exp['v2/TurnInterruptParams.json'].required).toEqual(['threadId', 'turnId']);
  expect(exp['v2/ThreadRevertParams.json'].required).toEqual(['beforeTurnId', 'threadId']);
  expect(exp['v2/ThreadTurnsListParams.json'].properties).toContain('itemsView');
  expect(exp['v2/ThreadSettingsUpdatedNotification.json'].required).toEqual(['threadId', 'threadSettings']);
  for (const field of [
    'model',
    'modelProvider',
    'effort',
    'approvalPolicy',
    'sandboxPolicy',
    'approvalsReviewer',
  ])
    expect(exp['v2/ThreadSettingsUpdatedNotification.json#ThreadSettings'].properties).toHaveProperty(field);
  expect(exp['v2/ThreadStatusChangedNotification.json'].required).toEqual(['status', 'threadId']);
  for (const file of ['v2/TurnStartedNotification.json', 'v2/TurnCompletedNotification.json'])
    expect(exp[file].required).toEqual(['threadId', 'turn']);
  expect(exp['v2/ServerRequestResolvedNotification.json'].required).toEqual(['requestId', 'threadId']);
  expect(exp['ToolRequestUserInputParams.json'].required).toEqual([
    'isBlocking',
    'itemId',
    'questions',
    'threadId',
    'turnId',
  ]);
  expect(exp['ToolRequestUserInputResponse.json'].required).toEqual(['answers']);
  expect(Object.keys(exp['ToolRequestUserInputParams.json#ToolRequestUserInputQuestion'].properties)).toEqual(
    ['header', 'id', 'isOther', 'isSecret', 'options', 'question'],
  );
  expect(exp['ToolRequestUserInputResponse.json#ToolRequestUserInputAnswer'].required).toEqual(['answers']);
});

it('pins config/read without inventing a schema for profile and project extension data', async () => {
  for (const mode of ['public', 'experimental']) {
    const contract = await load(`${mode}-contract.json`);
    expect(contract['ClientRequest.json'].methods).toContain('config/read');
    expect(contract['v2/ConfigReadParams.json'].properties).toEqual([
      'cwd',
      'excludeOrigins',
      'includeLayers',
    ]);
    expect(contract['v2/ConfigReadResponse.json'].required).toEqual(['config', 'origins']);
    const config = contract['v2/ConfigReadResponse.json#Config'];
    expect(config.properties.model).toEqual({ type: ['string', 'null'] });
    expect(config.additionalProperties).toBe(true);
    for (const field of ['profiles', 'default_profile', 'projects'])
      expect(config.properties).not.toHaveProperty(field);
    const layer = contract['v2/ConfigReadResponse.json#ConfigLayer'];
    expect(layer.properties.config).toBe(true);
    const sources = contract['v2/ConfigReadResponse.json#ConfigLayerSource'].oneOf;
    const user = sources.find(
      (value: { properties: { type: { enum: string[] } } }) => value.properties.type.enum[0] === 'user',
    );
    expect(user.properties.profile).toEqual({ type: ['string', 'null'] });
    expect(user.required).toEqual(['file', 'type']);
    const project = sources.find(
      (value: { properties: { type: { enum: string[] } } }) => value.properties.type.enum[0] === 'project',
    );
    expect(project.required).toEqual(['dotCodexFolder', 'type']);
    expect(project.properties.dotCodexFolder).toEqual({ $ref: '#/definitions/AbsolutePathBuf' });
    expect(contract['v2/ConfigReadResponse.json#AbsolutePathBuf']).toEqual({ type: 'string' });
  }
});

it('pins dangerous native approval shapes but conservatively exposes only validated one-shot choices', async () => {
  const pub = await load('public-contract.json');
  const exp = await load('experimental-contract.json');
  const commandFile = 'CommandExecutionRequestApprovalParams.json';
  for (const key of ['availableDecisions', 'additionalPermissions']) {
    expect(pub[commandFile].properties).not.toContain(key);
    expect(exp[commandFile].properties).toContain(key);
  }
  expect(
    exp['PermissionsRequestApprovalParams.json#AdditionalFileSystemPermissions'].properties.globScanMaxDepth
      .minimum,
  ).toBe(1);
  expect(exp['PermissionsRequestApprovalResponse.json#PermissionGrantScope'].enum).toEqual([
    'turn',
    'session',
  ]);
  const decisions =
    exp['CommandExecutionRequestApprovalResponse.json#CommandExecutionApprovalDecision'].oneOf;
  expect(decisions.flatMap((decision: { enum?: string[] }) => decision.enum ?? [])).toEqual([
    'accept',
    'acceptForSession',
    'decline',
    'cancel',
  ]);
  expect(
    decisions
      .filter((decision: { type?: string }) => decision.type === 'object')
      .map((decision: { required: string[] }) => decision.required),
  ).toEqual([['acceptWithExecpolicyAmendment'], ['applyNetworkPolicyAmendment']]);
  const params = {
    threadId: 'thread',
    turnId: 'turn',
    itemId: 'item',
    startedAtMs: 1,
    command: 'printf fixture',
    cwd: '/owned',
  };
  const command = (extra: Record<string, unknown>) =>
    codexApproval(
      { id: 1, method: 'item/commandExecution/requestApproval', params: { ...params, ...extra } },
      undefined,
      '0.180.0',
    );
  const rule = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['printf'] } };
  const networkRule = {
    applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'fixture.invalid', action: 'allow' } },
  };
  const offered = command({
    availableDecisions: ['cancel', rule, 'acceptForSession', networkRule, 'accept'],
  });
  expect([...offered!.responses.entries()]).toEqual([
    ['cancel', { decision: 'cancel' }],
    ['accept', { decision: 'accept' }],
  ]);
  for (const availableDecisions of [
    [],
    'accept',
    ['accept', 'accept'],
    ['accept', 'unknown'],
    [rule],
    [{ acceptWithExecpolicyAmendment: {} }],
  ])
    expect(command({ availableDecisions })).toBeUndefined();
  expect(command({ additionalPermissions: { network: { enabled: true } } })).toBeUndefined();
  expect(command({ availableDecisions: ['acceptForSession'] })).toBeUndefined();
  const permissions = (depth: number) =>
    codexApproval(
      {
        id: 2,
        method: 'item/permissions/requestApproval',
        params: {
          threadId: 'thread',
          turnId: 'turn',
          itemId: 'item',
          startedAtMs: 1,
          cwd: '/owned',
          permissions: { fileSystem: { globScanMaxDepth: depth } },
        },
      },
      undefined,
      '0.180.0',
    );
  expect(permissions(0)).toBeUndefined();
  expect(permissions(1)).toBeDefined();
});

it('0.180 scripted peer stages catalog/policy changes for one turn and never writes experimental settings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'piw-0180-operations-'));
  const adapter = createCodexAdapter({
    command: process.execPath,
    args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')],
    env: {
      PATH: '',
      HOME: root,
      TMPDIR: root,
      CODEX_HOME: join(root, 'codex'),
      PI_WEB_CODEX_PEER_DIR: root,
      PI_WEB_CODEX_PEER_VERSION: '0.180.0',
    },
    requestTimeoutMs: 2000,
  });
  let handle;
  try {
    handle = await adapter.create({ cwd: root });
    expect(handle.state().capabilities.models).toBe(true);
    const peer = await peerForThread(root, handle.state().nativeSession.sessionId!);
    await handle.modelOperations!.select({ kind: 'native', model: 'selected-model', thinkingLevel: 'high' });
    await handle.setApprovalMode!('never');
    expect(handle.state().pendingModel?.id).toBe('selected-model');
    expect(handle.state().approvalMode?.pending).toBe('never');
    expect(
      (await readObserved(peer)).some(
        (row) => row.direction === 'client' && row.message.method === 'turn/start',
      ),
    ).toBe(false);
    await handle.prompt({
      message: 'Scripted only',
      mode: 'prompt',
      attachments: [],
      executionId: '0180-turn',
    });
    expect(handle.state().model?.id).toBe('selected-model');
    expect(handle.state().approvalMode?.current).toBe('never');
    const requests = (await readObserved(peer)).filter((row) => row.direction === 'client');
    expect(
      requests.filter((row) => row.message.method === 'turn/start').map((row) => row.message.params),
    ).toEqual([
      expect.objectContaining({ model: 'selected-model', effort: 'high', approvalPolicy: 'never' }),
    ]);
    expect(requests.some((row) => /settings\/update|config\/write/.test(row.message.method || ''))).toBe(
      false,
    );
    expect(requests.find((row) => row.message.method === 'thread/start')?.message.params).toMatchObject({
      historyMode: 'paginated',
    });
    await controlPeer(peer, { action: 'complete' });
    await expect.poll(() => handle!.state().isStreaming).toBe(false);
  } finally {
    await handle?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
