import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { SessionHandle } from '@ashwin-pc/pi-web/harnesses';
import { createAntigravityAdapter } from '../../harnesses/antigravity/index.js';
import {
  antigravityPeerPath,
  readAntigravityPeerJournal,
  waitAntigravityPeerReady,
} from './fixtures/antigravityPeerControl.js';

const guidance = '  Synthetic host guidance\nA second line.\n';
const standard = { systemPrompt: { mode: 'append', content: [{ type: 'text', text: guidance }] } };
const vendor = { _meta: { antigravity: { systemPrompt: { append: guidance } } } };
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function fixture(capability: string, instructions = guidance, reject?: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'acp-guidance-')));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, 'workspace');
  await mkdir(cwd);
  const opened: number[] = [];
  const frames = async () => {
    const peer = await waitAntigravityPeerReady(root, { excludePids: opened });
    opened.push(peer.pid);
    return (await readAntigravityPeerJournal(peer.directory))
      .filter((r) => r.event === 'frame_received')
      .map((r) => r.frame as { method: string; params: Record<string, unknown> });
  };
  const adapter = createAntigravityAdapter({
    command: process.execPath,
    geminiDir: join(root, 'profile'),
    guidance: instructions,
    args: [
      antigravityPeerPath,
      `--control-dir=${root}`,
      '--replay',
      '--list',
      `--guidance=${capability}`,
      ...(reject ? [`--reject-guidance=${reject}`] : []),
    ],
  });
  const input = { cwd, sessionId: 'original-web-id' };
  const retain = (handle: SessionHandle) => {
    cleanup.push(async () => {
      await handle.dispose();
    });
    return handle;
  };
  return { adapter, frames, input, retain };
}

it.each([
  ['standard', standard, standard],
  ['both', standard, standard],
  ['vendor', vendor, {}],
  ['malformed', {}, {}],
  ['none', {}, {}],
] as const)(
  'negotiates %s without changing messages, initialization or session identity',
  async (capability, create, load) => {
    const { adapter, frames, input, retain } = await fixture(capability);
    const initial = retain(await adapter.create(input));
    const message = 'A real user line.\nAnother line.';
    await initial.prompt({ message, mode: 'prompt', attachments: [], executionId: 'turn' });
    await expect.poll(() => initial.state().phase).toBe('idle');
    const nativeSession = initial.state().nativeSession;
    const sessionId = nativeSession.sessionId;
    const setup = { cwd: input.cwd, mcpServers: [] };
    const first = await frames();
    expect(first.map((f) => f.method)).toEqual(['initialize', 'session/new', 'session/prompt']);
    expect(JSON.stringify(first[0])).not.toContain('Synthetic host guidance');
    expect(first[1].params).toEqual({ ...setup, ...create });
    expect(first[2].params).toEqual({ sessionId, prompt: [{ type: 'text', text: message }] });
    await initial.dispose();
    for (let i = 0; i < 2; i++) {
      const restored = retain(await adapter.open({ ...input, nativeSession }));
      const next = await frames();
      expect(next.map((f) => f.method)).toEqual(['initialize', 'session/load']);
      expect(JSON.stringify(next[0])).not.toContain('Synthetic host guidance');
      expect(next[1].params).toEqual({ ...setup, sessionId, ...load });
      expect((await restored.messages()).map((m) => m.text)).toEqual([message, 'SYNTHETIC_ACP_OK']);
      await restored.dispose();
    }
  },
);

it('omits blank instructions even when both channels are advertised', async () => {
  const { adapter, frames, input, retain } = await fixture('both', '  \n');
  retain(await adapter.create(input));
  expect((await frames())[1].params).toEqual({ cwd: input.cwd, mcpServers: [] });
});

it.each(['session/new', 'session/load'])('never retries or replaces a refused %s', async (method) => {
  const { adapter, frames, input, retain } = await fixture('both', guidance, method);
  if (method === 'session/new') {
    await expect(adapter.create(input).then(retain)).rejects.toThrow();
    expect((await frames()).map((f) => f.method)).toEqual(['initialize', 'session/new']);
  } else {
    const initial = retain(await adapter.create(input));
    await initial.prompt({ message: 'Original', mode: 'prompt', attachments: [], executionId: 'turn' });
    await expect.poll(() => initial.state().phase).toBe('idle');
    const nativeSession = initial.state().nativeSession;
    await frames();
    await initial.dispose();
    await expect(adapter.open({ ...input, nativeSession }).then(retain)).rejects.toThrow();
    expect((await frames()).map((f) => f.method)).toEqual(['initialize', 'session/load']);
  }
});
