import { expect, it } from 'vitest';
import { realCodexFixture } from './real-codex-fixture.js';

const command = process.env.PI_WEB_REAL_CODEX_COMMAND;
it.skipIf(process.env.PI_WEB_TEST_REAL_CODEX !== '1' || !command)('real 0.166 stages approval override then observes native policy without changing sandbox or reviewer', async () => {
 const fixture = await realCodexFixture(command!, { approvalPolicy: 'on-request' });
 let handle: Awaited<ReturnType<typeof fixture.adapter.create>> | undefined;
 try {
  handle = await fixture.adapter.create({ cwd: fixture.work });
  const before = (await handle.state()).approvalMode!;
  expect(before.current).toBe('on-request');
  expect(before.sandbox).toMatch(/readOnly/);
  await handle.setApprovalMode!('never');
  expect((await handle.state()).approvalMode).toMatchObject({ current: 'on-request', pending: 'never' });
  await handle.prompt({ message: 'Run the fixture tool.', mode: 'prompt', attachments: [], executionId: 'policy-fixture' });
  await expect.poll(async () => (await handle!.state()).phase, { timeout: 30000 }).toBe('idle');
  expect((await handle.state()).approvalMode).toMatchObject({ current: 'never', sandbox: before.sandbox, reviewer: before.reviewer });
  const { sessionId, nativeSession } = handle.state();
  await handle.dispose(); handle = undefined;
  handle = await fixture.adapter.open({ sessionId, cwd: fixture.work, nativeSession });
  expect((await handle.state()).approvalMode).toMatchObject({ current: 'never', sandbox: before.sandbox, reviewer: before.reviewer });
  expect(fixture.requests.length).toBeGreaterThan(0);
  expect(fixture.requests.every(request => request.path === '/v1/responses' && request.authorization === undefined)).toBe(true);
 } finally { await handle?.dispose(); await fixture.dispose(); }
}, 45000);
