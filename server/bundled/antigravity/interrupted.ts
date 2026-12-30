import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { TranscriptMessageDto } from '@ashwin-pc/pi-web/harnesses';
import { AcpError, bounded, object, text } from './protocol.js';
import type { AcpTransport } from './transport.js';

// An ID echoed by load is not evidence of existence or of the original workspace.
export async function verifyListing(rpc: AcpTransport, sessionId: string, cwd: string) {
  const request = rpc.request('session/list', { cwd });
  await request.sent;
  const result = object(await request.result);
  if (!Array.isArray(result?.sessions) || result.sessions.length > 4096 || result.nextCursor != null)
    throw new AcpError('Incomplete Antigravity listing');
  const found = result.sessions.filter((item) => object(item)?.sessionId === sessionId);
  if (found.length !== 1 || found[0].cwd !== cwd) throw new AcpError('Unverified Antigravity workspace');
}

/** Corroboration only for a lost first execution with no host terminal witness.
 * The native step log may be truncated. Never render it, infer results from it,
 * or use it to fill missing ACP frames. Unrecognized formats cannot recover. */
export async function interruptedEvidence(appRoot: string, nativeId: string) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(nativeId))
    throw new AcpError('Invalid Antigravity identity');
  const path = join(appRoot, 'brain', nativeId, '.system_generated', 'logs', 'transcript.jsonl');
  if ((await realpath(path)) !== path) throw new AcpError('Invalid Antigravity evidence path');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await handle.stat();
    if (
      !st.isFile() ||
      st.uid !== process.getuid?.() ||
      st.nlink !== 1 ||
      st.mode & 0o022 ||
      !st.size ||
      st.size > 4 * 1024 * 1024
    )
      throw new AcpError('Invalid native evidence');
    const bytes = Buffer.alloc(st.size + 1);
    if ((await handle.read(bytes)).bytesRead !== st.size) throw new AcpError('Unstable native evidence');
    return bytes.toString('utf8', 0, st.size);
  } finally {
    await handle.close();
  }
}

export function verifyInterrupted(trace: string, user: string, messages: TranscriptMessageDto[]) {
  const reject = (): never => {
    throw new AcpError('Unverified interrupted Antigravity turn');
  };
  if (
    messages.length !== 2 ||
    messages[0]?.role !== 'user' ||
    messages[0].text !== user ||
    messages[1]?.role !== 'assistant'
  )
    return reject();
  const parts = messages[1].parts;
  const lines = trace.trimEnd().split('\n');
  if (lines.length < 3 || lines.length > 257) return reject();
  let index = 0,
    outstanding = 0,
    calls = 0;
  for (const [step, line] of lines.entries()) {
    const row = object(JSON.parse(line));
    bounded(row);
    if (!row || row.step_index !== step || row.status !== 'DONE') return reject();
    if (!step) {
      if (
        row.source !== 'USER_EXPLICIT' ||
        row.type !== 'USER_INPUT' ||
        typeof row.content !== 'string' ||
        !row.content.startsWith(`<USER_REQUEST>\n${user}\n</USER_REQUEST>`)
      )
        return reject();
      continue;
    }
    if (row.source !== 'MODEL') return reject();
    if (
      row.type === 'GENERIC' &&
      outstanding > 0 &&
      typeof row.content === 'string' &&
      !row.tool_calls &&
      !row.thinking
    ) {
      outstanding--;
      continue;
    }
    if (
      row.type !== 'PLANNER_RESPONSE' ||
      outstanding ||
      row.content !== undefined ||
      !Array.isArray(row.tool_calls) ||
      !row.tool_calls.length
    )
      return reject();
    if (row.thinking !== undefined) {
      const thought = parts[index++];
      if (thought?.type !== 'thinking' || thought.text !== row.thinking) return reject();
    }
    for (const value of row.tool_calls) {
      const call = object(value),
        encoded = object(call?.args),
        part = parts[index++];
      if (
        !encoded ||
        part?.type !== 'toolCall' ||
        part.status !== 'completed' ||
        call?.name !== part.toolName
      )
        return reject();
      const args = Object.fromEntries(
        Object.entries(encoded).map(([key, v]) => [key, JSON.parse(text(v, 'encoded native argument'))]),
      );
      if (!isDeepStrictEqual(args, part.args)) return reject();
      calls++;
      outstanding++;
    }
  }
  if (!calls || outstanding || index !== parts.length) return reject();
}
