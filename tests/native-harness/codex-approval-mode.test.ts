import { it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCodexAdapter } from '../../examples/pi-web-harnesses/codex/index.js';
import { approvalMode } from '../../examples/pi-web-harnesses/codex/approval-mode.js';
import { peerForThread, readObserved } from './fixtures/codex-peer-control.js';

it('preserves granular policy and full sandbox as read-only effective metadata', () => {
 expect(approvalMode({ approvalPolicy: { sandbox_approval: false, rules: true, mcp_elicitations: false }, sandbox: { type: 'workspaceWrite', networkAccess: false }, approvalsReviewer: 'auto_review' })).toMatchObject({ current: expect.stringContaining('granular:'), sandbox: expect.stringContaining('networkAccess'), reviewer: 'auto_review', timing: 'next-turn' });
});
it('stages only supported policies while idle, and promotes only after turn acknowledgement', async () => {
 const root = await mkdtemp(join(tmpdir(), 'piw-policy-'));
 const adapter = createCodexAdapter({ command: process.execPath, args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')], env: { PATH: '', HOME: root, TMPDIR: root, CODEX_HOME: join(root, 'codex'), PI_WEB_CODEX_PEER_DIR: root } });
 const catalog = await adapter.modelCatalog!(root);
 expect(catalog.approvalMode).toMatchObject({ timing: 'next-turn' });
 expect(catalog.approvalMode?.current).toBeUndefined();
 const handle = await adapter.create({ cwd: root });
 try {
  const initial = (await handle.state()).approvalMode!;
  expect(initial.choices.map(choice => choice.id)).toEqual(['untrusted', 'on-request', 'never']);
  await expect(handle.setApprovalMode!('danger-full-access')).rejects.toThrow(/unsupported/i);
  await handle.setApprovalMode!('never');
  expect((await handle.state()).approvalMode).toMatchObject({ current: initial.current, pending: 'never' });
  await handle.prompt({ mode: 'prompt', executionId: 'policy-turn', message: 'controlled only', attachments: [] });
  expect((await handle.state()).approvalMode).toMatchObject({ current: 'never' });
  expect((await handle.state()).approvalMode?.pending).toBeUndefined();
  await expect(handle.setApprovalMode!('untrusted')).rejects.toThrow(/idle/i);
  const peer = await peerForThread(root, (await handle.state()).nativeSession!.sessionId!);
  const requests = (await readObserved(peer)).filter(row => row.direction === 'client');
  const params = requests.find(row => row.message.method === 'turn/start')!.message.params;
  expect(params).toMatchObject({ approvalPolicy: 'never' });
  expect(params).not.toHaveProperty('sandboxPolicy'); expect(params).not.toHaveProperty('approvalsReviewer');
 } finally { await handle.dispose(); await rm(root, { recursive: true, force: true }); }
});

it('explicit native rejection retains effective policy and pending selection for user reconciliation', async () => {
 const root = await mkdtemp(join(tmpdir(), 'piw-policy-reject-'));
 const adapter = createCodexAdapter({ command: process.execPath, args: [join(import.meta.dirname, 'fixtures/codex-0166-app-server-peer.mjs')], env: { PATH: '', HOME: root, TMPDIR: root, CODEX_HOME: join(root, 'codex'), PI_WEB_CODEX_PEER_DIR: root, PI_WEB_CODEX_PEER_REJECT_POLICY: '1' } });
 const handle = await adapter.create({ cwd: root });
 try {
  const before = (await handle.state()).approvalMode!;
  await handle.setApprovalMode!('untrusted');
  await expect(handle.prompt({ mode: 'prompt', executionId: 'policy-rejected', message: 'controlled only', attachments: [] })).rejects.toThrow(/policy rejected/);
  expect((await handle.state()).approvalMode).toMatchObject({ current: before.current, pending: 'untrusted' });
  expect((await handle.state()).error).toMatch(/policy rejected/);
 } finally { await handle.dispose(); await rm(root, { recursive: true, force: true }); }
});
