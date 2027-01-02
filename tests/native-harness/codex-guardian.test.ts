import { ChildProcess } from 'node:child_process';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { CodexTransport, type CodexRpcError } from '../../harnesses/codex/transport.js';

// A native writer expects blocking stdio. Unlike process.stdout.write(), a plain
// write loop doesn't monitor 'drain' and cannot recover from a nonblocking fd.
const peer = String.raw`
const { writeSync } = require('node:fs');
require('node:readline').createInterface({input:process.stdin}).once('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method !== 'config/read') process.exit(2);
  const result = {config: {model: 'scripted', padding: '🐟'.repeat(params.count)}};
  const bytes = Buffer.from(JSON.stringify({id, result}) + '\n' + '{"method":"last"}\n');
  try {
    for (let offset=0; offset<bytes.length;) offset += writeSync(1, bytes, offset);
  } catch (e) { process.exit(e.code === 'EAGAIN' ? 11 : 12); }
  process.exit(0);
});`;

function launch() {
  const events: string[] = [];
  let close!: (error: CodexRpcError) => void;
  const closed = new Promise<CodexRpcError>((resolve) => {
    close = resolve;
  });
  const rpc = new CodexTransport(
    { command: process.execPath, cwd: tmpdir(), args: ['-e', peer] },
    {
      notification: ({ method }) => events.push(method),
      request() {},
      observation() {},
      closed(error) {
        events.push('closed');
        close(error);
      },
    },
  );
  return { rpc, events, closed };
}

it.skipIf(process.platform === 'win32')(
  'forwards a large synchronous config/read and the last frame before native exit',
  async () => {
    const { rpc, events, closed } = launch();
    try {
      const count = 512 * 1024;
      const result = (await rpc.request('config/read', { count })) as { config: { padding: string } };
      expect(result.config.padding === '🐟'.repeat(count)).toBe(true);
      expect((await closed).message).toContain('exited (0)');
      expect(events).toEqual(['last', 'closed']);
    } finally {
      await rpc.dispose();
    }
  },
);

it.skipIf(process.platform === 'win32')(
  'fences new writes but drains a final reply when exit IPC arrives first',
  async () => {
    const { rpc, events, closed } = launch();
    const guardian: unknown = Reflect.get(rpc, 'child');
    if (!(guardian instanceof ChildProcess) || !guardian.stdout)
      throw new Error('Expected the owned guardian');
    // Force the cross-descriptor race without sleeping. This small frame fits in
    // the pipe, so the guardian can report completion while our read is paused.
    guardian.stdout.pause();
    try {
      const barrier = new Promise<void>((resolve) =>
        guardian.on('message', (event) => {
          if (event && typeof event === 'object' && 'type' in event && event.type === 'native-exit')
            resolve();
        }),
      );
      const reply = rpc.request('config/read', { count: 1 }).catch((e: unknown) => e);
      await barrier;
      expect(events).toEqual([]);
      await expect(rpc.request('thread/start')).rejects.toMatchObject({ code: 'closed' });
      guardian.stdout.resume();
      expect(await reply).toEqual({ config: { model: 'scripted', padding: '🐟' } });
      await closed;
      expect(events).toEqual(['last', 'closed']);
    } finally {
      guardian.stdout.resume();
      await rpc.dispose();
    }
  },
);
