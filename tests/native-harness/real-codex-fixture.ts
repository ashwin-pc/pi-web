import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCodexAdapter } from '../../examples/pi-web-harnesses/codex/index.js';

type ModelInputItem = { type?: string; call_id?: string; [key: string]: unknown };
export type ModelRequest = { input?: ModelInputItem[]; [key: string]: unknown };

/** Only the model is synthetic: Codex owns JSON-RPC, tools, persistence and turns. */
export async function realCodexFixture(command: string, options: { holdFinal?: boolean; finalText?: string; livePrefix?: string; approvalPolicy?: 'never' | 'on-request'; scriptedQuestion?: boolean } = {}) {
  if (options.livePrefix && !(options.finalText ?? 'REAL_CODEX_TOOL_COMPLETE').startsWith(options.livePrefix)) throw new Error('finalText must start with livePrefix');
  const pendingFinals = new Set<() => void>();
  let holdFinal = options.holdFinal === true;
  const root = await mkdtemp(join(tmpdir(), 'pi-real-codex-'));
  const requests: Array<{ path: string; body: ModelRequest; authorization?: string }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as ModelRequest;
    requests.push({ path: req.url!, body, authorization: req.headers.authorization });
    if (req.url !== '/v1/responses') { res.writeHead(404).end(); return; }
    const toolResult = body.input?.some(item => item.type === 'function_call_output');
    const item = toolResult
      ? { id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: options.finalText ?? 'REAL_CODEX_TOOL_COMPLETE', annotations: [] }] }
      : options.scriptedQuestion
      ? { id: 'fc_fixture', type: 'function_call', call_id: 'call_fixture', name: 'request_user_input', arguments: JSON.stringify({ questions: [{ id: 'map', header: 'Map style', question: 'Which style should I use?', options: [{ label: 'Minimal', description: 'Simple lines.' }, { label: 'Topographic', description: 'Show contours.' }] }] }), status: 'completed' }
      : { id: 'fc_fixture', type: 'function_call', call_id: 'call_fixture', name: 'exec_command', arguments: JSON.stringify({ cmd: 'printf REAL_CODEX_TOOL_OUTPUT', max_output_tokens: 100 }) , status: 'completed' };
    const response = { id: `resp_${requests.length}`, object: 'response', created_at: 1, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const emit = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    emit('response.created', { response: { ...response, status: 'in_progress', output: [] } });
    const finish = () => {
      pendingFinals.delete(finish);
      if (res.destroyed) return;
      if (!(toolResult && options.livePrefix)) emit('response.output_item.added', { output_index: 0, item });
      if (toolResult && options.livePrefix) {
        const text = options.finalText ?? 'REAL_CODEX_TOOL_COMPLETE';
        emit('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: text.slice(options.livePrefix.length) });
      }
      emit('response.output_item.done', { output_index: 0, item });
      emit('response.completed', { response });
      res.end();
    };
    if (toolResult && options.livePrefix) {
      emit('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } });
      emit('response.content_part.added', { item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
      emit('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: options.livePrefix });
    }
    if (toolResult && holdFinal) {
      pendingFinals.add(finish);
      res.on('close', () => pendingFinals.delete(finish));
    } else finish();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No fixture address');
  const home = join(root, 'home'); const codexHome = join(root, 'codex'); const work = join(root, 'work');
  await Promise.all([home, codexHome, work].map(path => mkdir(path)));
  await writeFile(join(codexHome, 'config.toml'), `model = "gpt-5.1-codex-mini"\nmodel_provider = "local_fixture"\napproval_policy = "${options.approvalPolicy ?? 'never'}"\nsandbox_mode = "read-only"\n[model_providers.local_fixture]\nname = "Deterministic loopback fixture"\nbase_url = "http://127.0.0.1:${address.port}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\nrequest_max_retries = 0\nstream_max_retries = 0\n[analytics]\nenabled = false\n[feedback]\nenabled = false\n${options.scriptedQuestion ? '[features]\ndefault_mode_request_user_input = true\n' : ''}`);
  const env = { HOME: home, CODEX_HOME: codexHome, PATH: '/usr/bin:/bin', TMPDIR: root };
  const adapter = createCodexAdapter({ command, env, requestTimeoutMs: 15000 });
  return { root, work, command, env, adapter, requests,
    releaseFinal() { holdFinal = false; for (const finish of [...pendingFinals]) finish(); },
    async dispose() { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); await rm(root, { recursive: true, force: true }); } };

}
