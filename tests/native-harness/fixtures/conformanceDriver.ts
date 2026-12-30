import { expect, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { longReviewCommand, reviewMarker } from './approvalGeometry.js';
import { expectComposerReady } from './composerReady.js';
import { ScriptedHost } from '../../fixtures/scriptedHost.js';
import { gate, text, tool } from '../../fixtures/scriptedModel.js';
import { realCodexFixture } from '../real-codex-fixture.js';
import { startAntigravityHostApp } from './antigravityHostApp.js';
import { acceptedTurn, controlPeer, peerForThread, waitObserved, readObserved } from './codex-peer-control.js';
import { antigravityPeerPath, commandAntigravityPeer, waitAntigravityPeerJournal, waitAntigravityPeerReady, readAntigravityPeerJournal } from './antigravityPeerControl.js';
// The connection banner can be hidden before hydration. After Stop or reload,
// realtime can replace HTTP-rendered cards. Inspect only the settled transcript.
export async function waitForStoppedTranscript(page: Page) {
  await expectComposerReady(page);
  const messages = page.locator('#messages');
  await expect(messages).toContainText('Stopped');
  await messages.evaluate(element => new Promise<void>(resolve => {
    let timer: number;
    const settle = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => { observer.disconnect(); resolve(); }, 200);
    };
    const observer = new MutationObserver(settle);
    observer.observe(element, { childList: true, subtree: true });
    settle();
  }));
}

export type Harness = 'pi' | 'codex' | 'antigravity' | 'real-codex';
export const conformanceHarnesses: Harness[] = ['pi', 'codex', 'antigravity', ...(process.env.PI_WEB_TEST_REAL_CODEX === '1' ? ['real-codex' as const] : [])];
export interface ControlledDriver {
  url: string;
  toolOutput?: string;
  followupText?: string;
  backgroundUrl: string;
  headers: Record<string, string>;
  capabilities(): Promise<{ attachments: boolean; queue: boolean }>;
  modelSelection?: { key: string; beforeSend(): Promise<void>; afterSend(key?: string, level?: string): Promise<void> };
  stream(): Promise<void>;
  stopped(): Promise<void>;
  complete(): Promise<void>;
  followup(): Promise<void>;
  approval?: { request(command?: string): Promise<void>; received(approved?: boolean): Promise<void>; cancelled(): Promise<void>; count(): Promise<number>; assertBashRuns?(count: 0 | 1): Promise<void>; abortFromHost?(): Promise<void> };
  close(): Promise<void>;
}
export async function controlledDriver(harness: Harness, withTool: boolean | 'operations' | 'shared-read' = false, modelMode: boolean | 'unavailable' = false, reviewCommand?: string): Promise<ControlledDriver> {
  const sharedRead = withTool === 'shared-read';
  const operations = withTool === 'operations';
  const withModels = modelMode === true;
  if (harness === 'pi') {
    if (reviewCommand !== undefined && reviewCommand !== longReviewCommand) throw Error('Only the fixed workspace marker command is allowed');
    const app = await ScriptedHost.start();
    await writeFile(join(app.root, 'workspace/shared-tool.txt'), 'Shared tool output');
    const live = [text('Shared live prefix'), gate('model'), ...(reviewCommand ? [tool('bash', { command: reviewCommand }, 'shared-review')] : [text('Never released')])];
    const calls = [tool('read', { path: 'shared-tool.txt' }, 'shared-tool')];
    if (operations) calls.push(
      tool('write', { path: 'shared-write.txt', content: 'Written tool output\n' }, 'shared-write'),
      tool('edit', { path: 'shared-write.txt', oldText: 'Written tool output', newText: 'Edited tool output' }, 'shared-edit'),
      tool('bash', { command: 'printf "Shell tool output\\n"' }, 'shared-shell'),
    );
    const id = await app.create(reviewCommand
      ? { tools: ['bash'], reviewBash: reviewCommand, turns: [live, [text('Shared followup complete')], [text('Shared followup complete')]] }
      : withTool ? { tools: operations ? ['read', 'write', 'edit', 'bash'] : ['read'], turns: [calls, live] }
      : { turns: [live, [text('Shared followup complete')]] });
    const background = await app.create({ turns: [[text('Background')]] });
    return {
      url: `${app.origin}/?sessionId=${id}`, backgroundUrl: `${app.origin}/?sessionId=${background}`,
      headers: app.browserHeaders,
      ...(withModels ? { modelSelection: { key: 'pi-web-scripted-baseline/finite-v1', beforeSend: async () => { expect(app.log('request', id)).toHaveLength(0); }, afterSend: async (key = 'pi-web-scripted-baseline/finite-v1') => { expect(app.log('request', id).at(-1)?.model).toMatchObject({ provider: 'pi-web-scripted-baseline', id: key.split('/').slice(1).join('/') }); } } } : {}),
      capabilities: async () => (await app.request(`/api/state?sessionId=${id}`)).capabilities as { attachments: boolean; queue: boolean },
      stream: async () => { await app.wait('hold', id); },
      complete: async () => { app.release('model'); },
      stopped: async () => { await app.wait('response', id, row => row.stopReason === 'aborted'); },
      followup: async () => { await app.wait('response', id, row => row.stopReason === 'stop'); },
      ...(reviewCommand ? { approval: {
        request: async () => { app.release('model'); await app.wait('tool_call', id, row => row.toolName === 'bash'); },
        received: async (approved = false) => { await app.wait('review_response', id, row => row.confirmed === approved); },
        abortFromHost: async () => {
          await app.abort(id);
          await app.wait('review_response', id, row => row.cancelled === true && row.confirmed === false);
          expect((await app.state(id)).isStreaming).toBe(false);
        },
        assertBashRuns: async count => {
          const path = join(app.root, 'workspace', reviewMarker);
          if (count === 0) await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
          else expect(await readFile(path, 'utf8')).toBe('approved\n');
          expect(app.log('tool_call', id)).toMatchObject([{ toolName: 'bash', input: { command: longReviewCommand } }]);
        },
        cancelled: async () => { await app.until(async () => !(await app.state(id)).isStreaming); },
        count: async () => app.log('review_response', id).length,
      } } : {}),
      close: () => app.close(),
    };
  }
  const real = harness === 'real-codex' ? await realCodexFixture(process.env.PI_WEB_REAL_CODEX_COMMAND || join(homedir(), '.local/bin/codex'), {
    holdFinal: true, finalText: 'Shared live prefix REAL_CODEX_TOOL_COMPLETE', livePrefix: 'Shared live prefix',
  }) : undefined;
  const overrides: NodeJS.ProcessEnv = real ? {
    PI_WEB_CODEX_COMMAND: real.command, PI_WEB_CODEX_ARGS: JSON.stringify(['app-server']),
    HOME: real.env.HOME, CODEX_HOME: real.env.CODEX_HOME, PATH: real.env.PATH, TMPDIR: real.env.TMPDIR,
  } : withModels && harness === 'codex' ? { PI_WEB_CODEX_PEER_ALT_MODEL: '1' } : {};
  const app = await startAntigravityHostApp(overrides, modelMode !== 'unavailable' && harness === 'antigravity' ? async home => { overrides.PI_WEB_ANTIGRAVITY_ARGS = JSON.stringify([antigravityPeerPath, `--control-dir=${join(dirname(home), 'peers')}`, '--mode=controlHold', '--cancel-behavior=hold', '--model-options=ack']); } : undefined).catch(async error => { await real?.dispose(); throw error; });
  const initial = (await app.request('/api/state')).body.sessionId;
  const created = await app.request('/api/sessions/new', { sessionId: initial, cwd: real?.work ?? app.cwd, harnessId: real ? 'codex' : harness, ...(withModels ? { deferred: true } : {}) });
  if (created.status !== 200) {
    try { await app.stop(); } finally { await real?.dispose(); }
    throw Error(`Session provisioning HTTP ${created.status}: ${JSON.stringify(created.body)}`);
  }
  const id = created.body.sessionId;
  if (real) {
    return {
      url: `${app.origin}/?sessionId=${id}`, backgroundUrl: `${app.origin}/?sessionId=${initial}`,
      toolOutput: 'REAL_CODEX_TOOL_OUTPUT',
      followupText: 'Shared live prefix REAL_CODEX_TOOL_COMPLETE',
      headers: { 'x-ag-fixture-user': 'synthetic-owner', 'x-pi-web-test-client-intent': 'playwright-test' },
      capabilities: async () => (await app.request(`/api/state?sessionId=${id}`)).body.capabilities,
      stream: async () => {
        await expect.poll(() => real.requests.some(request => request.body.input?.some(item => item.type === 'function_call_output')),
          { timeout: 20000 }).toBe(true);
      },
      // Unlike the peer, real Codex owns cancellation and terminal events.
      stopped: async () => { await expect.poll(async () => (await app.request(`/api/state?sessionId=${id}`)).body.isStreaming,
        { timeout: 15000 }).toBe(false); },
      complete: async () => { real.releaseFinal(); },
      followup: async () => { real.releaseFinal(); },
      close: async () => { try { await app.stop(); } finally { await real.dispose(); } },
    };
  }
  let stop: (() => Promise<void>) | undefined;
  let complete: (() => Promise<void>) | undefined;
  let followup: (() => Promise<void>) | undefined;
  let requestApproval: ((command?: string) => Promise<void>) | undefined;
  let verifyDecision: ((approved: boolean) => Promise<void>) | undefined, verifyCancellation: (() => Promise<void>) | undefined;
  let approvalCount: (() => Promise<number>) | undefined;
  let pendingCommand: string | undefined;
  let verifiedDecision: boolean | undefined;
  function decisionOutput() {
    if (verifiedDecision === undefined) throw Error('Missing verified permission decision');
    return verifiedDecision ? 'Controlled peer: approval received. No command executed.' : 'Command declined';
  }
  let verifyModel: ((key?: string, level?: string) => Promise<void>) | undefined;
  return {
    url: `${app.origin}/?sessionId=${id}`, backgroundUrl: `${app.origin}/?sessionId=${initial}`,
    headers: { 'x-ag-fixture-user': 'synthetic-owner', 'x-pi-web-test-client-intent': 'playwright-test' },
    capabilities: async () => (await app.request(`/api/state?sessionId=${id}`)).body.capabilities,
    ...(withModels ? { modelSelection: {
      key: harness === 'codex' ? 'codex/selected-model' : 'antigravity/synthetic-model-b',
      beforeSend: async () => {
        const state = (await app.request(`/api/state?sessionId=${id}`)).body;
        expect(state.isCreationDraft).toBe(true); expect(state.stats.totalMessages).toBe(0);
        if (harness === 'antigravity') { const peer = await waitAntigravityPeerReady(app.peers); expect((await readAntigravityPeerJournal(peer.directory)).filter(row => row.event === 'prompt_received')).toHaveLength(0); }
      },
      afterSend: async (key, level) => { if (!verifyModel) throw Error('No observed model admission'); await verifyModel(key, level); },
    } } : {}),
    stream: async () => {
      if (harness === 'codex') {
        let nativeId = '';
        await expect.poll(async () => {
          const bindings = JSON.parse(await readFile(join(app.root, 'bindings.json'), 'utf8'));
          nativeId = bindings.bindings.find((b: { id: string }) => b.id === id)?.nativeSession.sessionId;
          return Boolean(nativeId);
        }).toBe(true);
        const peer = await peerForThread(join(app.root, 'codex-peer'), nativeId);
        const turn = await acceptedTurn(peer);
        complete = async () => {
          if (pendingCommand) {
            // Close every started item, without claiming a real native command ran.
            const item = { id: 'shared-command', type: 'commandExecution', command: pendingCommand, cwd: app.cwd,
              status: verifiedDecision ? 'completed' : 'declined', aggregatedOutput: decisionOutput() };
            await controlPeer(peer, { action: 'emit', message: { method: 'item/completed', params: { ...turn, item } } });
          }
          await controlPeer(peer, { action: 'complete', status: 'completed' });
        };
        verifyModel = async (key = 'codex/selected-model', level) => { const requests = await readObserved(peer); const start = requests.filter(row => row.direction === 'client' && row.message.method === 'turn/start').at(-1); expect(start?.message.params).toMatchObject({ threadId: nativeId, model: key.slice('codex/'.length), ...(level ? { effort: level } : {}) }); expect(requests.filter(row => row.direction === 'client' && row.message.method === 'thread/start')).toHaveLength(1); };
        if (withTool) {
          const item = sharedRead ? { id: 'shared-tool', type: 'dynamicToolCall', tool: 'read', arguments: { path: 'shared-tool.txt' }, status: 'completed', success: true, contentItems: [{ type: 'inputText', text: 'Shared tool output' }] } : { id: 'shared-tool', type: 'commandExecution', command: 'cat shared-tool.txt', commandActions: [{ type: 'read', name: 'shared-tool.txt', path: 'shared-tool.txt', command: 'cat shared-tool.txt' }], cwd: app.cwd, status: 'completed', aggregatedOutput: 'Shared tool output', exitCode: 0 };
          await controlPeer(peer, { action: 'emit', message: { method: 'item/started', params: { ...turn, item: { ...item, status: 'inProgress', aggregatedOutput: '' } } } });
          await controlPeer(peer, { action: 'emit', message: { method: 'item/completed', params: { ...turn, item } } });
        }
        if (operations) {
          const items = [
            { id: 'shared-write', type: 'fileChange', status: 'completed', changes: [{ path: 'shared-write.txt', kind: { type: 'add' }, diff: '@@ -0,0 +1 @@\n+Written tool output\n' }] },
            { id: 'shared-edit', type: 'fileChange', status: 'completed', changes: [{ path: 'shared-write.txt', kind: { type: 'update', move_path: null }, diff: '@@ -1 +1 @@\n-Written tool output\n+Edited tool output\n' }] },
            { id: 'shared-shell', type: 'commandExecution', command: 'printf "Shell tool output\\n"', commandActions: [{ type: 'unknown', command: 'printf "Shell tool output\\n"' }], cwd: app.cwd, status: 'completed', aggregatedOutput: 'Shell tool output\n', exitCode: 0 },
          ];
          for (const item of items) {
            await controlPeer(peer, { action: 'emit', message: { method: 'item/started', params: { ...turn, item: { ...item, status: 'inProgress' } } } });
            await controlPeer(peer, { action: 'emit', message: { method: 'item/completed', params: { ...turn, item } } });
          }
        }
        await controlPeer(peer, { action: 'emit', message: { method: 'item/started', params: { ...turn, item: { id: 'shared-stream', type: 'agentMessage', text: '' } } } });
        await controlPeer(peer, { action: 'emit', message: { method: 'item/agentMessage/delta', params: { ...turn, itemId: 'shared-stream', delta: 'Shared live prefix' } } });
        stop = async () => { await waitObserved(peer, row => row.direction === 'client' && row.message.method === 'turn/interrupt'); await controlPeer(peer, { action: 'complete' }); };
        followup = async () => {
          const nextTurn = await acceptedTurn(peer, turn.turnId);
          const item = { id: 'shared-followup', type: 'agentMessage', text: 'Shared followup complete' };
          // The pinned public-profile peer accepts native frames, not the
          // older synthetic peer's convenience `text` control action.
          await controlPeer(peer, { action: 'emit', message: { method: 'item/started', params: { ...nextTurn, item: { ...item, text: '' } } } });
          await controlPeer(peer, { action: 'emit', message: { method: 'item/agentMessage/delta', params: { ...nextTurn, itemId: item.id, delta: item.text } } });
          await controlPeer(peer, { action: 'emit', message: { method: 'item/completed', params: { ...nextTurn, item } } });
          await controlPeer(peer, { action: 'complete', status: 'completed' });
        };
        requestApproval = async command => {
          pendingCommand = command;
          if (command) await controlPeer(peer, { action: 'emit', message: { method: 'item/completed', params: { ...turn, item: { id: 'shared-stream', type: 'agentMessage', text: 'Shared live prefix' } } } });
          if (command) await controlPeer(peer, { action: 'emit', message: { method: 'item/started', params: { ...turn, item: { id: 'shared-command', type: 'commandExecution', command, cwd: app.cwd, status: 'inProgress', aggregatedOutput: '' } } } });
          await controlPeer(peer, { action: 'emit', message: { id: 'shared-approval', method: 'item/commandExecution/requestApproval', params: { ...turn, itemId: 'shared-command', command: command ?? 'printf shared-review', cwd: app.cwd } } });
        };
        approvalCount = async () => (await readObserved(peer)).filter(row => row.direction === 'client' && row.message.id === 'shared-approval' && row.message.result).length;
        verifyDecision = async approved => { const rows = (await readObserved(peer)).filter(r => r.direction === 'client' && r.message.id === 'shared-approval' && r.message.result); expect(rows).toHaveLength(1); expect(rows[0]?.message.result).toEqual({ decision: approved ? 'accept' : 'decline' }); };
        verifyCancellation = async () => {
          // Stop settles the pending native approval before interrupting. A
          // rejected interrupt must never strand a hidden, unanswered RPC.
          const requests = (await readObserved(peer)).filter(row => row.direction === 'client').map(row => row.message);
          const replies = requests.filter(message => message.id === 'shared-approval');
          expect(replies).toHaveLength(1);
          expect(replies[0].result).toEqual({ decision: 'cancel' });
          expect(requests.indexOf(replies[0])).toBeLessThan(requests.findIndex(message => message.method === 'turn/interrupt'));
        };
      } else {
        const peer = await waitAntigravityPeerReady(app.peers);
        complete = async () => {
          if (pendingCommand) {
            const text = decisionOutput();
            await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: {
              sessionUpdate: 'tool_call_update', toolCallId: 'shared-command', status: verifiedDecision ? 'completed' : 'failed',
              content: [{ type: 'content', content: { type: 'text', text } }],
            } });
          }
          await commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'end_turn' });
        };
        await waitAntigravityPeerJournal(peer.directory, row => row.event === 'prompt_received');
        verifyModel = async (key = 'antigravity/synthetic-model-b', level) => { const journal = await readAntigravityPeerJournal(peer.directory); const created = journal.find(row => row.event === 'session_new'); const prompted = journal.filter(row => row.event === 'prompt_received').at(-1); expect(prompted).toMatchObject({ sessionId: created?.sessionId, model: key.slice('antigravity/'.length), ...(level ? { thoughtLevel: level } : {}) }); expect(journal.filter(row => row.event === 'session_new')).toHaveLength(1); const config = journal.findIndex(row => row.event === 'frame_received' && (row.frame as { method?: string })?.method === 'session/set_config_option'); expect(config).toBeGreaterThan(-1); expect(journal.indexOf(prompted!)).toBeGreaterThan(config); };
        if (withTool) {
          await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: { sessionUpdate: 'tool_call', toolCallId: 'shared-tool', kind: 'read', title: sharedRead ? 'read' : 'Read shared-tool.txt', status: 'in_progress', rawInput: { path: 'shared-tool.txt' } } });
          await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: { sessionUpdate: 'tool_call_update', toolCallId: 'shared-tool', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Shared tool output' } }] } });
        }
        if (operations) {
          const calls = [
            { toolCallId: 'shared-write', kind: 'edit', title: 'Write shared-write.txt', rawInput: { path: 'shared-write.txt', content: 'Written tool output\n' }, content: [{ type: 'diff', path: 'shared-write.txt', oldText: null, newText: 'Written tool output\n' }] },
            { toolCallId: 'shared-edit', kind: 'edit', title: 'Edit shared-write.txt', rawInput: { path: 'shared-write.txt', oldText: 'Written tool output', newText: 'Edited tool output' }, content: [{ type: 'diff', path: 'shared-write.txt', oldText: 'Written tool output\n', newText: 'Edited tool output\n' }] },
            { toolCallId: 'shared-shell', kind: 'execute', title: 'Run shell command', rawInput: { command: 'printf "Shell tool output\\n"' }, content: [{ type: 'content', content: { type: 'text', text: 'Shell tool output\n' } }] },
          ];
          for (const call of calls) {
            await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: { sessionUpdate: 'tool_call', ...call, status: 'in_progress', content: [] } });
            await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: { sessionUpdate: 'tool_call_update', ...call, status: 'completed' } });
          }
        }
        await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Shared live prefix' } } });
        stop = async () => { await waitAntigravityPeerJournal(peer.directory, row => row.event === 'cancel_received'); await commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'cancelled' }); };
        followup = async () => {
          await expect.poll(async () => (await readAntigravityPeerJournal(peer.directory)).filter(row => row.event === 'prompt_received').length).toBe(2);
          await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Shared followup complete' } } });
          await commandAntigravityPeer(peer.directory, { action: 'respondPrompt', stopReason: 'end_turn' });
        };
        requestApproval = async command => {
          pendingCommand = command;
          const toolCall = { toolCallId: 'shared-command', title: 'Shared review', rawInput: { command: command ?? 'printf shared-review' } };
          if (command) await commandAntigravityPeer(peer.directory, { action: 'emitUpdate', update: { sessionUpdate: 'tool_call', ...toolCall, status: 'in_progress' } });
          await commandAntigravityPeer(peer.directory, { action: 'requestPermission', id: 'shared-approval', toolCall, options: [...(command ? [{ optionId: 'allow-shared', name: 'Allow once', kind: 'allow_once' }] : []), { optionId: 'decline-shared', name: 'Decline action', kind: 'reject_once' }] });
        };
        approvalCount = async () => (await readAntigravityPeerJournal(peer.directory)).filter(row => row.event === 'permission_response').length;
        verifyDecision = async approved => { const rows = (await readAntigravityPeerJournal(peer.directory)).filter(r => r.event === 'permission_response'); expect(rows).toHaveLength(1); expect(rows[0]?.frame).toMatchObject({ result: { outcome: { outcome: 'selected', optionId: approved ? 'allow-shared' : 'decline-shared' } } }); };
        verifyCancellation = async () => { await expect.poll(() => approvalCount!()).toBe(1); const row = (await readAntigravityPeerJournal(peer.directory)).find(r => r.event === 'permission_response'); expect(row?.frame).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } }); };
      }
    },
    complete: async () => { if (!complete) throw Error('No controlled execution'); await complete(); },
    stopped: async () => { if (!stop) throw Error('No controlled execution'); await stop(); },
    followup: async () => { if (!followup) throw Error('No controlled execution'); await followup(); },
    approval: {
      request: async command => {
        if (!requestApproval) throw Error('No controlled execution');
        verifiedDecision = undefined;
        await requestApproval(command);
      },
      received: async (approved = false) => {
        if (!verifyDecision) throw Error('No controlled execution');
        await expect.poll(async () => approvalCount?.()).toBe(1);
        await verifyDecision(approved);
        verifiedDecision = approved;
      },
      cancelled: async () => { if (!verifyCancellation) throw Error('No controlled execution'); await verifyCancellation(); await expect.poll(async () => (await app.request(`/api/interactions?sessionId=${id}`)).body.interactions).toEqual([]); },
      count: async () => { if (!approvalCount) throw Error('No controlled execution'); return approvalCount(); },
    },
    close: app.stop,
  };
}
