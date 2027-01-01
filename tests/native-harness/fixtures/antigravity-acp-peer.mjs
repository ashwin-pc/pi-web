#!/usr/bin/env node
/** Synthetic ACP v1 peer: no native CLI, models, auth, tools or host filesystem RPCs.
 * Public contract: https://agentclientprotocol.com/protocol/v1/schema.md
 * Retrieved 2026-11-30; Markdown SHA256 (NOT machine-schema release hash):
 * 08f63cd1ce90071fa20b89996732ddda0d68ef24a159c7322ac1eebef527d768
 * Native capture source: NONE. Text updates intentionally have sessionId ONLY.
 * Controls never depend on user prompt text. All writes confined to owned control dir.
 */
import { mkdirSync, writeFileSync, appendFileSync, readdirSync, readFileSync, renameSync, lstatSync, realpathSync } from 'node:fs';
import { resolve, join, isAbsolute } from 'node:path';

const option = (name) => process.argv.find((v) => v.startsWith(`--${name}=`))?.slice(name.length + 3);
const rootArg = option('control-dir');
if (!rootArg || !isAbsolute(rootArg) || realpathSync(rootArg) !== resolve(rootArg) || lstatSync(rootArg).isSymbolicLink()) throw new Error('physical absolute owned --control-dir required');
const mode = option('mode') ?? 'basicAuto';
if (!['basicAuto', 'controlHold'].includes(mode)) throw new Error('unknown synthetic mode');
const dir = join(rootArg, 'peers', String(process.pid));
mkdirSync(join(dir, 'commands'), { recursive: true });
const journalPath = join(dir, 'journal.jsonl');
writeFileSync(journalPath, '');
let sequence = 0;
const journal = (event, fields = {}) => appendFileSync(journalPath, `${JSON.stringify({ sequence: ++sequence, pid: process.pid, event, ...fields })}\n`);
const MAX_FRAME = 256 * 1024;
const MAX_COMMANDS = 4096;
let input = Buffer.alloc(0);
let initialized = false;
let sessionId;
const replay = process.argv.includes('--replay');
const list = process.argv.includes('--list');
const replayPath = id => {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) throw new Error('invalid synthetic replay id');
  return join(rootArg, `replay-${id}.json`);
};
let history = [];
const persist = () => { if (replay && sessionId) writeFileSync(replayPath(sessionId), JSON.stringify(history)); };
let pendingPrompt;
let totalCommands = 0;
// Startup-only fault controls avoid racing initialize against command publication.
let config = { protocolVersion: Number(option('protocol-version') ?? 1), cancelBehavior: option('cancel-behavior') ?? 'terminal', text: option('text') ?? 'SYNTHETIC_ACP_OK', emitThought: option('emit-thought') === 'true', duplicateSessionId: option('duplicate-session-id') ?? null };
const permissionRequests = new Map();
const formRequests = new Set();
const seenCommands = new Set();
let closing = false;
let modelValue = 'synthetic-model-a';
let thinkingLevel = 'high';
const thoughtOptions = () => ({id:'thought_level',name:'Thinking level',type:'select',currentValue:thinkingLevel,options:[{value:'low',name:'Low'},{value:'high',name:'High'},...(option('thinking-options') === 'medium-on-b' && modelValue === 'synthetic-model-b' ? [{value:'medium',name:'Medium'}] : [])]});
let modeValue = 'default';
const modeChoices = [{value:'default',name:'Default'}, {value:'accept-edits',name:'Accept edits'}, {value:'plan',name:'Plan'}];
const modelOptions = () => option('model-options') ? [...(option('approval-modes') ? [{ id:'mode',category:'mode',type:'select',currentValue:modeValue,options:modeChoices }] : []), { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: modelValue, options: [{ value: 'synthetic-model-a', name: 'Model A' }, { value: 'synthetic-model-b', name: 'Model B' }, ...Array.from({ length: Math.max(0, Math.min(40, Number(option('model-count') ?? 2)) - 2) }, (_, i) => ({ value: `synthetic-model-${i + 3}`, name: `Model ${i + 3}` }))] }, ...(option('model-options') === 'ack' && !(option('thinking-options') === 'none-on-b' && modelValue === 'synthetic-model-b') ? [thoughtOptions()] : [])] : [];
function send(frame) {
  const data = `${JSON.stringify(frame)}\n`;
  if (Buffer.byteLength(data) > MAX_FRAME) throw new Error('synthetic frame exceeds limit');
  journal('frame_sent', { frame });
  process.stdout.write(data);
}
function result(id, value) { send({ jsonrpc: '2.0', id, result: value }); }
function error(id, code, message) { send({ jsonrpc: '2.0', id, error: { code, message } }); }
function update(value, id = sessionId) {
  if (replay && pendingPrompt && id === sessionId) { history.push(value); persist(); }
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: id, update: value } });
}
function finish(stopReason = 'end_turn', rpcError) {
  if (!pendingPrompt) throw new Error('no pending prompt');
  const id = pendingPrompt.id;
  pendingPrompt = undefined;
  if (rpcError) error(id, rpcError.code, rpcError.message);
  else result(id, { stopReason });
  journal('prompt_terminal', { requestId: id, stopReason: rpcError ? null : stopReason });
}
function shutdown(code, reason) {
  if (closing) return;
  closing = true;
  clearInterval(poll);
  journal('closing', { code, reason });
  process.stdin.pause();
  process.stdout.end(() => process.exit(code));
}
const modes = () => option('approval-modes') ? { currentModeId:modeValue,availableModes:modeChoices.map(({value,name})=>({id:value,name})) } : ({ currentModeId: 'synthetic-default', availableModes: [{ id: 'synthetic-default', name: 'Default', description: 'Synthetic ask-before-effects policy; no effects implemented.' }] });
function receive(frame) {
  journal('frame_received', { frame });
  if (!frame || frame.jsonrpc !== '2.0' || Array.isArray(frame)) throw new Error('invalid JSON-RPC envelope');
  if (!frame.method) {
    // Incoming and outgoing RPC ID namespaces intentionally overlap (permission id 1).
    if (formRequests.delete(frame.id)) { journal('form_response', { requestId: frame.id, frame }); return; }
    if (!permissionRequests.has(frame.id)) { journal('unexpected_response', { frame }); return; }
    const outcome = frame.result?.outcome;
    const offered = permissionRequests.get(frame.id);
    const valid = outcome?.outcome === 'cancelled' || (outcome?.outcome === 'selected' && offered.some((v) => v.optionId === outcome.optionId));
    permissionRequests.delete(frame.id);
    journal('permission_response', { requestId: frame.id, valid, frame });
    return;
  }
  const { id, method, params = {} } = frame;
  if (method === 'initialize') {
    if (initialized) return error(id, -32600, 'Already initialized');
    initialized = true;
    journal('initialize', { clientCapabilities: params.clientCapabilities, clientInfo: params.clientInfo });
    const loadSession = replay && option('load-support') !== 'false';
    const guidance = option('guidance');
    const standard = guidance === 'standard' ? {} : guidance === 'both' ? { mode: { override: {} } } : guidance === 'malformed' ? [] : undefined;
    const vendor = ['vendor', 'both'].includes(guidance) ? true : guidance === 'malformed' ? 'true' : undefined;
    result(id, {
      protocolVersion: config.protocolVersion, agentInfo: { name: 'synthetic-acp-peer', version: 'test-only' },
      agentCapabilities: {
        loadSession, promptCapabilities: { image: false, audio: false, embeddedContext: false },
        sessionCapabilities: { ...(loadSession ? { load: {}, ...(list ? { list: {} } : {}) } : {}), systemPrompt: standard },
        ...(vendor !== undefined ? { _meta: { antigravity: { systemPrompt: { append: vendor } } } } : {}),
      }, authMethods: [],
    });
  } else if (!initialized) error(id, -32600, 'Initialize first');
  else if (option('reject-guidance') === method && (params.systemPrompt || params._meta?.antigravity?.systemPrompt)) {
    return error(id, -32602, 'Synthetic guidance rejection');
  } else if (method === 'session/list' && list) {
    journal('session_list', {cwd:params.cwd});
    // Deliberately ignore the cwd, like the installed peer. The host must filter.
    const sessions = readdirSync(rootArg).filter(p => p.startsWith('listed-')).map(p => JSON.parse(readFileSync(join(rootArg,p),'utf8')));
    result(id,{sessions});
  } else if (method === 'session/new') {
    sessionId = config.duplicateSessionId ?? `synthetic-acp-${process.pid}`;
    if (list) writeFileSync(join(rootArg, `listed-${sessionId}.json`), JSON.stringify({sessionId,cwd:params.cwd,title:'Synthetic session',updatedAt:'2026-01-01T00:00:00Z'}));
    journal('session_new', { sessionId, cwd: params.cwd, mcpServers: params.mcpServers });
    if (!isAbsolute(params.cwd ?? '') || !Array.isArray(params.mcpServers)) return error(id, -32602, 'Absolute cwd and mcpServers required');
    result(id, { sessionId, modes: modes(), ...(option('model-options') ? { configOptions: modelOptions() } : {}) });
  } else if (method === 'session/load' && replay) {
    journal('session_load', { sessionId: params.sessionId });
    sessionId = params.sessionId;
    try { history = JSON.parse(readFileSync(replayPath(sessionId), 'utf8')); } catch { history = []; }
    update({ sessionUpdate: 'session_info_update', title: 'Persisted synthetic conversation' });
    let loaded = structuredClone(history);
    switch (option('replay-fault')) {
      case 'empty': loaded = []; break;
      case 'partial': loaded = loaded.slice(0, -1); break;
      case 'extra': loaded.push({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'EXTRA' } }); break;
      case 'changed': if (loaded[0]) loaded[0].content.text += 'ALTERED'; break;
      case 'thought': loaded.push({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'EXTRA THOUGHT' } }); break;
      case 'unsupported': loaded.push({ sessionUpdate: 'user_message_chunk', content: { type: 'image', data: 'AAAA', mimeType: 'image/png' } }); break;
      case 'tool': loaded.push({ sessionUpdate: 'tool_call', toolCallId: 'unverified', title: 'Tool', status: 'completed' }); break;
      case 'reordered': loaded.reverse(); break;
      case 'oversized': if (loaded[0]) loaded[0].content.text = 'x'.repeat(65537); break;
    }
    for (const value of loaded) {
      const id = option('replay-fault') === 'foreign' ? 'foreign-synthetic-session' : sessionId;
      if (option('replay-fault') === 'rechunk' && value.content?.type === 'text') {
        for (const text of [value.content.text.slice(0, 1), value.content.text.slice(1)]) update({ ...value, content: { ...value.content, text } }, id);
      } else update(value, id);
    }
    if (option('replay-fault') === 'request') send({ jsonrpc: '2.0', id: 'unverified-replay-request', method: 'fs/read_text_file', params: { sessionId, path: '/synthetic-not-a-file' } });
    if (option('replay-fault') === 'hold') return;
    if (option('replay-fault') === 'rpc-error') return error(id, -32603, 'Synthetic load error');
    result(id, { sessionId: option('replay-fault') === 'identity' ? 'foreign-synthetic-session' : sessionId, modes: modes(), ...(option('model-options') ? { configOptions: modelOptions() } : {}) });
  } else if (method === 'session/set_config_option') {
    if (params.sessionId === sessionId && params.configId === 'mode' && option('approval-modes')) {
      if (!modeChoices.some(v=>v.value===params.value) || option('approval-modes')==='reject') return error(id,-32602,'Invalid mode');
      if (option('approval-modes')==='mismatch') return result(id,{configOptions:modelOptions()});
      modeValue=params.value;
      update({sessionUpdate:'current_mode_update',currentModeId:modeValue});
      update({sessionUpdate:'config_option_update',configOptions:modelOptions()});
      return result(id,{configOptions:modelOptions()});
    }
    if (params.sessionId === sessionId && params.configId === 'thought_level' && option('model-options') === 'ack') {
      if (option('thinking-options') === 'reject') return error(id,-32602,'Thinking selection rejected');
      if (!thoughtOptions().options.some(row=>row.value===params.value)) return error(id,-32602,'Invalid thinking level');
      thinkingLevel=params.value;
      if(option('thinking-options') === 'switch-model') modelValue='synthetic-model-a';
      return result(id,{configOptions:modelOptions()});
    }
    if (params.sessionId !== sessionId || params.configId !== 'model' || !option('model-options')) return error(id, -32602, 'Unsupported model config');
    if (option('model-options') === 'reject' || !modelOptions().find(option => option.id === 'model')?.options.some(option => option.value === params.value)) return error(id, -32602, 'Synthetic model selection rejected');
    if (option('model-options') === 'hold') return;
    if (option('model-options') === 'mismatch') return result(id, { configOptions: modelOptions() });
    if (option('model-options') === 'empty-ack') return result(id, { configOptions: [] });
    modelValue = params.value;
    result(id, { configOptions: modelOptions() });
  } else if (method === 'session/prompt') {
    if (params.sessionId !== sessionId) return error(id, -32602, 'Unknown session');
    if (pendingPrompt) return error(id, -32600, 'Prompt already active');
    if (!Array.isArray(params.prompt)) return error(id, -32602, 'Prompt required');
    if (replay) { for (const content of params.prompt) history.push({ sessionUpdate: 'user_message_chunk', content }); persist(); }
    pendingPrompt = { id, sessionId };
    journal('prompt_received', { requestId: id, sessionId, model: modelValue, thoughtLevel: thinkingLevel });
    if (mode === 'basicAuto') {
      if (config.emitThought) update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Synthetic thought channel.' } });
      const split = Math.floor(config.text.length / 2);
      for (const text of [config.text.slice(0, split), config.text.slice(split)]) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
      finish();
    }
  } else if (method === 'session/cancel') {
    journal('cancel_received', { sessionId: params.sessionId, hasId: Object.hasOwn(frame, 'id') });
    if (params.sessionId === sessionId && pendingPrompt && ['terminal', 'end_turn'].includes(config.cancelBehavior)) finish(config.cancelBehavior === 'terminal' ? 'cancelled' : 'end_turn');
    // Notification: deliberately no acknowledgement, even in hold/ignore modes.
  } else if (method === 'session/close') {
    if (params.sessionId !== sessionId || pendingPrompt) return error(id, -32602, 'Only an idle owned session can close');
    journal('session_closed', { sessionId }); result(id, {});
  } else if (method === 'session/load' || method === 'session/resume' || method === 'session/list') error(id, -32601, 'Synthetic reopen unsupported');
  else if (Object.hasOwn(frame, 'id')) error(id, -32601, 'Method not found');
}
function command(c) {
  switch (c.action) {
    case 'configure': {
      const allowed = ['protocolVersion', 'cancelBehavior', 'text', 'emitThought', 'duplicateSessionId'];
      for (const key of Object.keys(c.values ?? {})) {
        if (!allowed.includes(key)) throw new Error(`Unknown configuration ${key}`);
      }
      config = { ...config, ...c.values };
      if (!['terminal', 'hold', 'ignore', 'end_turn'].includes(config.cancelBehavior) || typeof config.text !== 'string') throw new Error('invalid configuration');
      break;
    }
    case 'emitUpdate': update(c.update, c.sessionId ?? sessionId); break;
    case 'emitFrame': send(c.frame); break;
    case 'raw': {
      if (typeof c.data !== 'string' || Buffer.byteLength(c.data) > MAX_FRAME) throw new Error('raw data exceeds limit');
      journal('raw_sent', { bytes: Buffer.byteLength(c.data) }); process.stdout.write(c.data); break;
    }
    case 'requestForm': {
      if (formRequests.has(c.id) || permissionRequests.has(c.id)) throw new Error('duplicate incoming request id');
      formRequests.add(c.id);
      send({ jsonrpc: '2.0', id: c.id, method: 'elicitation/create', params: {
        sessionId: c.sessionId ?? sessionId, toolCallId: c.toolCallId, mode: c.mode ?? 'form',
        message: c.message ?? 'A question from the agent', requestedSchema: c.requestedSchema,
      } });
      break;
    }
    case 'requestPermission': {
      const id = c.id ?? 1;
      if (permissionRequests.has(id) || formRequests.has(id)) throw new Error('duplicate incoming permission id');
      const options = c.options ?? [{ optionId: 'synthetic-allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'synthetic-reject-once', name: 'Reject once', kind: 'reject_once' }];
      permissionRequests.set(id, options);
      send({ jsonrpc: '2.0', id, method: 'session/request_permission', params: { sessionId: c.sessionId ?? sessionId, toolCall: c.toolCall ?? { toolCallId: 'synthetic-tool-1', title: 'Synthetic operation', kind: 'read', status: 'pending' }, options } });
      break;
    }
    case 'respondPrompt': finish(c.stopReason ?? 'end_turn', c.error); break;
    case 'exit': {
      if (c.code !== undefined && (!Number.isInteger(c.code) || c.code < 0 || c.code > 255)) throw new Error('invalid exit code');
      if (c.abrupt !== undefined && typeof c.abrupt !== 'boolean') throw new Error('invalid abrupt flag');
      break; // Acknowledged before exit below; abrupt fault must not half-close shared stdout.
    }
    default: throw new Error(`Unknown control action ${c.action}`);
  }
}
function pollCommands() {
  if (closing) return;
  for (const name of readdirSync(join(dir, 'commands')).filter((v) => v.endsWith('.json')).sort()) {
    if (seenCommands.has(name)) continue;
    seenCommands.add(name);
    try {
      if (++totalCommands > MAX_COMMANDS) throw new Error('command count limit');
      const path = join(dir, 'commands', name);
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FRAME) throw new Error('invalid command file');
      const c = JSON.parse(readFileSync(path, 'utf8'));
      if (typeof c.commandId !== 'string' || c.commandId !== name.slice(0, -5)) throw new Error('command identity mismatch');
      command(c);
      journal('command_ack', { commandId: c.commandId, action: c.action });
      if (c.action === 'exit') {
        if (c.abrupt === true) process.exit(c.code ?? 0);
        shutdown(c.code ?? 0, 'controlled_exit');
        return;
      }
    } catch (e) { journal('command_error', { file: name, message: String(e.message) }); shutdown(2, 'command_error'); return; }
  }
}
const poll = setInterval(pollCommands, 5);
process.stdin.on('data', (data) => {
  try {
    input = Buffer.concat([input, data]);
    let end;
    while ((end = input.indexOf(10)) !== -1) {
      if (end > MAX_FRAME) throw new Error('input frame limit');
      const line = input.subarray(0, end); input = input.subarray(end + 1);
      receive(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line)));
    }
    if (input.length > MAX_FRAME) throw new Error('input buffer limit');
  } catch (e) { journal('input_error', { message: String(e.message) }); shutdown(2, 'input_error'); }
});
process.stdin.on('end', () => { journal('stdin_eof', { bufferedBytes: input.length, promptPending: Boolean(pendingPrompt) }); shutdown(input.length ? 2 : 0, 'stdin_eof'); });
process.stdin.on('error', (e) => { journal('stdin_error', { code: e.code }); shutdown(2, 'stdin_error'); });
process.stdout.on('error', (e) => { journal('stdout_error', { code: e.code }); process.exit(2); });
process.on('SIGTERM', () => shutdown(0, 'sigterm'));
process.on('exit', (code) => { journal('closed', { code }); writeFileSync(join(dir, 'closed.json'), JSON.stringify({ pid: process.pid, code })); });
const launchBoolean = name => option(name) === 'true' ? true : option(name) === 'false' ? false : null;
journal('started', { mode, launchFlags: { geminiDir: option('gemini-dir'), appDataDir: option('app-data-dir'), cliDirName: option('cli_dir_name'), logFile: option('log-file'), includeDefaultCustomizations: launchBoolean('include-default-customizations'), disableTelemetry: launchBoolean('disable-telemetry') }, environmentPresence: { GOOGLE_API_KEY: Boolean(process.env.GOOGLE_API_KEY), GEMINI_API_KEY: Boolean(process.env.GEMINI_API_KEY) } });
const ready = join(dir, 'ready.json');
writeFileSync(`${ready}.tmp`, JSON.stringify({ pid: process.pid, directory: dir, mode }));
renameSync(`${ready}.tmp`, ready);
