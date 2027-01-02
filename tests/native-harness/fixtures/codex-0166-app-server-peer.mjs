/** Public-0.166 deterministic peer. No native executable, Pi object or inference.
 * Deliberately separate from the experimental 0.155 peer; unknown methods reject.
 */
import { mkdirSync, writeFileSync, appendFileSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
const root = process.env.PI_WEB_CODEX_PEER_DIR;
if (!root) throw new Error('Explicit peer directory required');
const dir = join(root, 'peers', String(process.pid));
const commands = join(dir, 'commands');
mkdirSync(commands, { recursive: true });
mkdirSync(join(root, 'threads'), { recursive: true });
writeFileSync(join(dir, 'ready.json'), JSON.stringify({ pid: process.pid, directory: dir }));
writeFileSync(join(dir, 'observed.jsonl'), '');
const log = (direction, message) => appendFileSync(join(dir, 'observed.jsonl'), JSON.stringify({ direction, message }) + '\n');
const send = message => { log('server', message); process.stdout.write(JSON.stringify(message) + '\n'); };
const sendFrames = messages => {
  for (const message of messages) log('server', message);
  // Intentionally one write: the transport can parse response and terminal frames
  // together before the awaiting bootstrap continuation runs.
  process.stdout.write(messages.map(message => JSON.stringify(message)).join('\n') + '\n');
};
const reply = (id, result) => send({ id, result });
const reject = (id, message) => send({ id, error: { code: -32600, message } });
const notify = (method, params) => send({ method, params });
let thread; let turn; let initialized = false;
const save = () => { if (thread && !thread.ephemeral) writeFileSync(join(root, 'threads', thread.id + '.json'), JSON.stringify(thread)); };
const configRead = JSON.parse(process.env.PI_WEB_CODEX_GUIDANCE_CONFIG ?? '{"config":{},"origins":{}}');
const envelope = () => ({ thread, model: thread.model, modelProvider: thread.modelProvider, cwd: thread.cwd,
  reasoningEffort: thread.reasoningEffort ?? configRead?.config?.model_reasoning_effort ?? (thread.model === 'alternate-model' ? 'low' : 'medium'), approvalPolicy: { granular: { sandbox_approval: true, rules: false, skill_approval: false, request_permissions: false, mcp_elicitations: false } }, approvalsReviewer: 'user', sandbox: { type: 'readOnly' } });
const terminal = (status = 'interrupted') => {
  turn.status = status;
  if (process.env.PI_WEB_CODEX_PEER_COMPLETE_HISTORY_TOOL === '1') turn.items.push(
    { id: 'history-agent', type: 'agentMessage', text: 'persisted controlled assistant' },
    { id: 'history-command', type: 'commandExecution', command: 'printf controlled-history', cwd: root, status: 'completed', aggregatedOutput: 'controlled tool output', exitCode: 0, durationMs: 1 },
  );
  notify('turn/completed', { threadId: thread.id, turn });
  thread.status = { type: 'idle' }; notify('thread/status/changed', { threadId: thread.id, status: thread.status }); save();
};
function bootstrap(id) {
  const mode = process.env.PI_WEB_CODEX_PEER_BOOTSTRAP;
  if (!mode) return false;
  if (!thread.turns.length) thread.turns = [{ id: 'bootstrap-turn', status: 'inProgress', itemsView: 'full', items: [{ id: 'bootstrap-user', type: 'userMessage', content: [{ type: 'text', text: 'known bootstrap user', text_elements: [] }] }] }];
  turn = thread.turns[0]; thread.status = { type: 'active', activeFlags: [] };
  const response = { id, result: JSON.parse(JSON.stringify(envelope())) };
  const started = { method: 'turn/started', params: { threadId: thread.id, turn: JSON.parse(JSON.stringify(turn)) } };
  const completedTurn = { ...turn, status: 'completed', items: [...turn.items, { id: 'bootstrap-assistant', type: 'agentMessage', text: 'retained final bootstrap reply' }] };
  const completed = { method: 'turn/completed', params: { threadId: thread.id, turn: completedTurn } };
  const idle = { method: 'thread/status/changed', params: { threadId: thread.id, status: { type: 'idle' } } };
  if (mode === 'count-overflow') sendFrames([...Array.from({ length: 257 }, () => ({ method: 'thread/status/changed', params: { threadId: thread.id, status: { type: 'active', activeFlags: [] } } })), response]);
  else if (mode === 'bytes-overflow') sendFrames([{ method: 'item/completed', params: { threadId: thread.id, turnId: turn.id, completedAtMs: 1000, item: { id: 'large', type: 'agentMessage', text: 'x'.repeat(1024 * 1024) } } }, response]);
  else if (mode === 'exit-before-response') { sendFrames([started, completed, idle]); process.exit(17); }
  else if (mode === 'terminal-first') sendFrames([started, completed, idle, response]);
  else if (mode === 'newer-turn') {
    const next = { id: 'newer-native-turn', status: 'inProgress', itemsView: 'full', items: [] };
    sendFrames([response, completed, idle, { method: 'turn/started', params: { threadId: thread.id, turn: next } }, completed, started]);
    turn = next; thread.turns = [completedTurn, next]; thread.status = { type: 'active', activeFlags: [] }; save(); return true;
  }
  else if (mode === 'duplicates') sendFrames([response, started, { method: 'item/completed', params: { threadId: thread.id, turnId: turn.id, item: turn.items[0], completedAtMs: 1000 } }, completed, completed, started, idle]);
  else if (mode === 'foreign') sendFrames([response, ...['foreign-thread', thread.sessionId, 'host-web'].map(threadId => ({ method: 'turn/completed', params: { ...completed.params, threadId, turn: { ...completedTurn, items: [{ id: 'foreign-assistant', type: 'agentMessage', text: 'foreign final must not appear' }] } } })), completed, idle]);
  else sendFrames([response, completed, idle]);
  turn = completedTurn; thread.turns = [turn]; thread.status = { type: 'idle' }; save(); return true;
}
function client(message) {
  log('client', message);
  const { id, method, params = {} } = message;
  if (method === 'initialize') {
    initialized = true;
    const result = { userAgent: `codex-native-peer/${process.env.PI_WEB_CODEX_PEER_VERSION || '0.166.0'} (synthetic)`, codexHome: '/synthetic/native-home', platformFamily: 'unix', platformOs: 'linux' };
    if (process.env.PI_WEB_CODEX_PEER_BOOTSTRAP === 'early-control') return sendFrames([{ id, result }, { id: 9001, method: 'item/commandExecution/requestApproval', params: { threadId: 'native-thread', turnId: 'bootstrap-turn', itemId: 'approval-item', command: 'synthetic approval only', cwd: root, startedAtMs: 1000 } }]);
    return reply(id, result);
  }
  if (!initialized) return reject(id, 'Not initialized');
  if (method === 'initialized') return;
  if (method === 'thread/list') return reply(id, { data: [], nextCursor: null, backwardsCursor: null });
  if (method === 'config/read') return reply(id, configRead);
  if (method === 'thread/start') {
    const create = () => {
      if (process.env.PI_WEB_CODEX_PEER_START_FAILURE === '1') return reject(id, 'Synthetic native configuration blocked');
      thread = { id: randomUUID(), sessionId: randomUUID(), ephemeral: !!params.ephemeral, cwd: params.cwd,
        cliVersion: process.env.PI_WEB_CODEX_PEER_VERSION ?? '0.166.0', createdAt: 1, updatedAt: 1, modelProvider: 'native-fixture', model: params.model ?? configRead?.config?.model ?? 'observed-model', preview: '', projectId: null,
        source: 'appServer', status: { type: 'idle' }, historyMode: params.historyMode ?? 'legacy', turns: [] };
      save(); if (bootstrap(id)) return; reply(id, envelope()); notify('thread/started', { thread });
    };
    const delay = Number(process.env.PI_WEB_CODEX_PEER_START_DELAY_MS || 0);
    if (delay > 0) setTimeout(create, Math.min(delay, 5000)); else create();
    return;
  }
  if (method === 'thread/resume') {
    const file = join(root, 'threads', encodeURIComponent(params.threadId) + '.json');
    if (!existsSync(file)) return reject(id, 'Synthetic thread unavailable');
    thread = JSON.parse(readFileSync(file, 'utf8'));
    if (bootstrap(id)) return;
    // Public thin bootstrap, not complete-empty history. No initialTurnsPage.
    return reply(id, { ...envelope(), thread: { ...thread, turns: thread.historyMode === 'legacy' ? thread.turns : process.env.PI_WEB_CODEX_PEER_RESUME_PARTIAL === '1' ? thread.turns.map(value => ({ ...value, itemsView: 'summary' })) : [] }, turnsBackwardsCursor: 'older-turns', itemsBackwardsCursor: null });
  }
  if (method === 'thread/read' && thread && params.threadId === thread.id) return reply(id, { thread: { ...thread, turns: params.includeTurns ? thread.turns : [] } });
  if (method === 'thread/revert' && thread && params.threadId === thread.id) {
    if (thread.historyMode !== 'paginated' || thread.status.type !== 'idle') return reject(id, 'Revert requires idle paginated thread');
    if (process.env.PI_WEB_CODEX_PEER_REVERT_MODE === 'no-reply') return;
    if (process.env.PI_WEB_CODEX_PEER_REVERT_MODE === 'reject') return reject(id, 'Synthetic revert rejected');
    const index = thread.turns.findIndex(value => value.id === params.beforeTurnId);
    if (index < 0) return reject(id, 'Unknown beforeTurnId');
    thread.turns = thread.turns.slice(0, process.env.PI_WEB_CODEX_PEER_REVERT_MODE === 'wrong-prefix' ? index + 1 : index);
    turn = undefined; save();
    notify('thread/status/changed', { threadId: thread.id, status: { type: 'notLoaded' } });
    notify('thread/status/changed', { threadId: thread.id, status: { type: 'idle' } });
    reply(id, { thread: { ...thread, ...(process.env.PI_WEB_CODEX_PEER_REVERT_MODE === 'wrong-id' ? { id: randomUUID() } : {}), turns: [] }, turnsBackwardsCursor: null, itemsBackwardsCursor: null });
    notify('thread/reverted', { threadId: thread.id }); return;
  }
  if (method === 'thread/turns/list' && thread && params.threadId === thread.id) {
    if (params.itemsView !== 'full' || params.sortDirection !== 'asc' || typeof params.limit !== 'number') return reject(id, 'Invalid paginated history request');
    const mode = process.env.PI_WEB_CODEX_PEER_LIST_MODE;
    if (mode === 'no-reply') return;
    if (mode === 'exit-list') { process.exit(17); return; }
    const synthetic = (id, item) => ({ id, status: 'completed', itemsView: 'full', items: [item] });
    const first = synthetic('paged-user-turn', { id: 'paged-user-item', type: 'userMessage', content: [{ type: 'text', text: 'first returned user', text_elements: [] }] });
    const second = synthetic('paged-assistant-turn', { id: 'paged-assistant-item', type: 'agentMessage', text: 'second returned assistant' });
    if (mode === 'multipage' || mode === 'duplicate-anchor' || mode === 'duplicate-conflict') {
      if (params.cursor === null) return reply(id, { data: [first], nextCursor: 'page-2', backwardsCursor: null });
      if (params.cursor === 'page-2') return reply(id, { data: [mode === 'duplicate-conflict' ? { ...first, items: [{ ...first.items[0], content: [{ type: 'text', text: 'conflict', text_elements: [] }] }] } : first, second], nextCursor: null, backwardsCursor: 'page-2' });
      return reject(id, 'Invalid paginated history cursor');
    }
    if (mode === 'nonprogress') return reply(id, { data: [first], nextCursor: 'page-2', backwardsCursor: null });
    if (mode === 'empty-continued') return reply(id, { data: [], nextCursor: 'page-2', backwardsCursor: null });
    if (mode === 'invalid-cursor') return reply(id, { data: [first], nextCursor: 1, backwardsCursor: null });
    if (mode === 'oversize-cursor') return reply(id, { data: [first], nextCursor: 'x'.repeat(4097), backwardsCursor: null });
    if (mode === 'bad-status') return reply(id, { data: [{ ...first, status: 'mystery' }], nextCursor: null, backwardsCursor: null });
    if (mode === 'duplicate-item') return reply(id, { data: [{ ...first, items: [first.items[0], first.items[0]] }], nextCursor: null, backwardsCursor: null });
    if (mode === 'page-cap') return reply(id, { data: [first], nextCursor: `page-${params.cursor === null ? 1 : Number(String(params.cursor).slice(5)) + 1}`, backwardsCursor: null });
    if (mode === 'turn-cap') return reply(id, { data: Array.from({ length: 257 }, (_, index) => synthetic(`turn-cap-${index}`, { id: `turn-cap-item-${index}`, type: 'userMessage', content: [] })), nextCursor: null, backwardsCursor: null });
    if (mode === 'item-cap') return reply(id, { data: [{ ...first, items: Array.from({ length: 4097 }, (_, index) => ({ id: `item-cap-${index}`, type: 'userMessage', content: [] })) }], nextCursor: null, backwardsCursor: null });
    if (mode === 'byte-cap') return reply(id, { data: [{ ...first, items: [{ id: 'byte-cap', type: 'agentMessage', text: 'x'.repeat(2 * 1024 * 1024 + 1) }] }], nextCursor: null, backwardsCursor: null });
    const all = thread.turns.map(value => ({ ...value, itemsView: mode === 'nonfull' ? 'summary' : 'full', ...(mode === 'unknown-item' ? { items: [...value.items, { id: 'unknown-item', type: 'futureSemanticItem' }] } : {}) }));
    if (mode === 'malformed') return reply(id, { data: [{}], nextCursor: null, backwardsCursor: null });
    if (mode === 'repeated') return reply(id, { data: all, nextCursor: 'loop', backwardsCursor: null });
    const split = process.env.PI_WEB_CODEX_PEER_PAGED === '1' ? 1 : all.length;
    if (params.cursor === null) return reply(id, { data: all.slice(0, split), nextCursor: all.length > split ? 'page-2' : null, backwardsCursor: null });
    if (params.cursor === 'page-2') return reply(id, { data: all.slice(split), nextCursor: null, backwardsCursor: 'page-2' });
    return reject(id, 'Invalid paginated history cursor');
  }
  if (method === 'model/list') return reply(id, { data: [ { id: 'catalog-row', isDefault: true, model: 'selected-model', displayName: 'Selected model', hidden: false, supportedReasoningEfforts: ['low', 'medium', 'high'].map(reasoningEffort => ({ reasoningEffort, description: reasoningEffort })), defaultReasoningEffort: 'medium' }, ...(process.env.PI_WEB_CODEX_PEER_ALT_MODEL === '1' ? [{ id: 'alternate-row', model: 'alternate-model', displayName: 'Alternate model', hidden: false, supportedReasoningEfforts: ['low', 'medium'].map(reasoningEffort => ({ reasoningEffort, description: reasoningEffort })), defaultReasoningEffort: 'low' }] : []) ], nextCursor: null });
  if (method === 'turn/start' && thread && params.threadId === thread.id && thread.status.type === 'idle') {
    if (params.approvalPolicy && process.env.PI_WEB_CODEX_PEER_REJECT_POLICY === '1') return reject(id, 'Synthetic policy rejected');
    if (params.model && process.env.PI_WEB_CODEX_PEER_REJECT_MODEL === '1') return reject(id, 'Synthetic model rejected');
    if (params.effort && !(params.model === 'alternate-model' ? ['low', 'medium'] : ['low', 'medium', 'high']).includes(params.effort)) return reject(id, 'Unsupported reasoning effort');
    if (params.model) thread.model = params.model;
    if (params.effort) thread.reasoningEffort = params.effort;
    turn = { id: randomUUID(), status: 'inProgress', itemsView: 'full', items: [] }; thread.turns.push(turn);
    reply(id, { turn }); notify('turn/started', { threadId: thread.id, turn });
    thread.status = { type: 'active', activeFlags: [] }; notify('thread/status/changed', { threadId: thread.id, status: thread.status });
    const item = { id: randomUUID(), type: 'userMessage', content: params.input, clientId: params.clientUserMessageId ?? null };
    turn.items.push(item); notify('item/completed', { threadId: thread.id, turnId: turn.id, item, completedAtMs: Date.now() }); save(); return;
  }
  if (method === 'turn/interrupt' && turn?.status === 'inProgress' && params.threadId === thread.id && params.turnId === turn.id) {
    // Ack is intentionally NOT terminal. Tests release terminal independently.
    if (process.env.PI_WEB_CODEX_PEER_INTERRUPT === 'reject') return reject(id, 'Synthetic interrupt rejected');
    if (process.env.PI_WEB_CODEX_PEER_INTERRUPT === 'no-reply') return;
    return reply(id, {});
  }
  return reject(id, `Unsupported public-profile method: ${method}`);
}
const processed = new Set();
const timer = setInterval(() => {
  for (const file of readdirSync(commands).filter(name => /^\d+\.json$/.test(name)).sort()) {
    if (processed.has(file)) continue; processed.add(file);
    const command = JSON.parse(readFileSync(join(commands, file), 'utf8'));
    if (command.action === 'complete') terminal(command.status);
    else if (command.action === 'appendUnknownTurn') { thread.turns.push({ id: randomUUID(), status: 'completed', itemsView: 'full', items: [{ id: randomUUID(), type: 'userMessage', content: [{ type: 'text', text: 'unknown native head' }] }] }); save(); }
    else if (command.action === 'exit') process.exit(17);
    else if (command.action === 'emit') send(command.message);
    else throw new Error('Unknown public-profile control');
    log('control', { file, action: command.action });
  }
}, 10);
const input = createInterface({ input: process.stdin });
input.on('line', line => client(JSON.parse(line)));
input.on('close', () => { clearInterval(timer); process.exit(0); });
process.on('exit', code => writeFileSync(join(dir, 'closed.json'), JSON.stringify({ code })));
