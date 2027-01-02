import { findNativeExecutable } from '../_shared/nativeExecutable.js';
import { randomUUID } from 'node:crypto';
import type { AdapterSessionInfo, SessionAdapter } from '@ashwin-pc/pi-web/harnesses';
import { workspaceConfig } from './configuration.js';
import { approvalMode } from './approval-mode.js';
import { capabilities, CodexHandle, type CodexAdapterOptions } from './lifecycle.js';
import { initialize, modelCatalog, requiredString } from './protocol.js';
import { CodexRpcError, CodexTransport, object } from './transport.js';

export type { CodexAdapterOptions } from './lifecycle.js';

export function createCodexAdapter(inputOptions: CodexAdapterOptions = {}): SessionAdapter {
  const executable = findNativeExecutable(inputOptions.command ?? 'codex', inputOptions.env ?? process.env);
  const options = { ...inputOptions, command: executable ?? inputOptions.command };
  const registrationId = options.registrationId ?? 'codex';
  const available = executable !== undefined;
  return {
    webIdentity: 'host',
    harness: {
      id: registrationId,
      name: 'Codex',
      enabled: true,
      available,
      capabilities: { ...capabilities, harness: registrationId, approvalModes: true },
      icon: {
        path: 'M10.25 2.8a3.6 3.6 0 0 1 3.5 0l6.1 3.5a3.5 3.5 0 0 1 1.65 3V15a3.5 3.5 0 0 1-1.75 3l-6 3.35a3.6 3.6 0 0 1-3.5 0L4.2 18a3.5 3.5 0 0 1-1.7-3V9.3a3.5 3.5 0 0 1 1.7-3ZM7.3 9l3.35 3-3.35 3m5 .1h4.3',
      },
      ...(!available
        ? {
            unavailableReason:
              'Codex executable is not available on the server. Ask the server administrator to install the Codex CLI or set PI_WEB_CODEX_COMMAND to its executable, then restart this instance.',
          }
        : {}),
    },
    async modelCatalog(cwd) {
      let rpc: CodexTransport;
      rpc = new CodexTransport(
        { ...options, cwd },
        {
          notification: () => {},
          request: (request) => rpc.reject(request.id),
          closed: () => {},
          observation: () => {},
        },
      );
      try {
        const profile = await initialize(rpc);
        const config = await workspaceConfig(rpc, cwd);
        const models = await modelCatalog(rpc, registrationId);
        // isDefault is a recommendation, not the effective workspace setting.
        // Do not surface arbitrary config text or guess an unlisted selection.
        const matches = models.filter((row) => row.id === config?.model);
        const resolved = matches.length === 1 ? matches[0] : undefined;
        // Legacy handles expose only the native id as their model label.
        const current = resolved && !profile.publicProtocol ? { ...resolved, name: resolved.id } : resolved;
        const thinkingLevels = profile.publicProtocol ? (current?.thinkingLevels ?? []) : [];
        const effort = config?.model_reasoning_effort ?? current?.defaultThinkingLevel;
        const thinkingLevel = typeof effort === 'string' && thinkingLevels.includes(effort) ? effort : '';
        return {
          cwd,
          ...(current ? { current } : {}),
          ...(profile.publicProtocol ? { approvalMode: approvalMode({}) } : {}),
          models,
          thinkingLevel,
          // A select with no matching value would display its first option as current.
          thinkingLevels: thinkingLevel ? thinkingLevels : [],
        };
      } finally {
        await rpc.dispose();
      }
    },
    create: (input) =>
      new CodexHandle(
        input.cwd,
        input.sessionId ?? randomUUID(),
        {
          harnessId: registrationId,
          persistence: input.persistence ?? 'persistent',
          status: input.persistence === 'ephemeral' ? 'live-only' : 'unmaterialized',
        },
        options,
      ).start(input),
    // Cached metadata is only a last observation. Probe every persistent native ID, including
    // one marked unmaterialized just before a host crash; never recreate or replay its prompt.
    open: (input) =>
      input.nativeSession.harnessId !== registrationId
        ? Promise.reject(new Error("Cannot open another harness's native reference with Codex"))
        : new CodexHandle(input.cwd, input.sessionId, { ...input.nativeSession }, options).start(input),
    async list(cwd): Promise<AdapterSessionInfo[]> {
      let rpc: CodexTransport;
      rpc = new CodexTransport(
        { ...options, cwd },
        {
          notification: () => {},
          request: (request) => {
            rpc.reject(request.id);
            void rpc.dispose();
          },
          closed: () => {},
          observation: () => {},
        },
      );
      try {
        await initialize(rpc);
        const sessions: AdapterSessionInfo[] = [];
        const cursors = new Set<string>();
        let cursor: string | undefined;
        do {
          const response = object(
            await rpc.request('thread/list', {
              cwd,
              sourceKinds: ['appServer', 'cli', 'vscode', 'exec'],
              modelProviders: [],
              limit: 100,
              ...(cursor ? { cursor } : {}),
            }),
          );
          if (!Array.isArray(response?.data))
            throw new CodexRpcError('Invalid Codex thread listing', 'protocol');
          for (const entry of response.data) {
            const thread = object(entry);
            if (!thread || typeof thread.ephemeral !== 'boolean')
              throw new CodexRpcError('Invalid Codex listed persistence', 'protocol');
            if (thread.ephemeral) continue;
            const nativeId = requiredString(thread.id, 'listed thread ID');
            const created = Number(thread.createdAt);
            const modified = Number(thread.updatedAt);
            if (!Number.isFinite(created) || !Number.isFinite(modified))
              throw new CodexRpcError('Invalid Codex thread timestamps', 'protocol');
            sessions.push({
              nativeSession: {
                harnessId: registrationId,
                sessionId: nativeId,
                persistence: 'persistent',
                status: 'resumable',
              },
              cwd: typeof thread.cwd === 'string' ? thread.cwd : cwd,
              ...(typeof thread.name === 'string' ? { name: thread.name } : {}),
              ...(typeof thread.preview === 'string' ? { firstMessage: thread.preview } : {}),
              created: new Date(created * 1_000).toISOString(),
              modified: new Date(modified * 1_000).toISOString(),
            });
          }
          cursor = typeof response.nextCursor === 'string' ? response.nextCursor : undefined;
          if (cursor && cursors.has(cursor))
            throw new CodexRpcError('Codex repeated a history cursor', 'protocol');
          if (cursor) cursors.add(cursor);
        } while (cursor);
        return sessions;
      } finally {
        await rpc.dispose();
      }
    },
  };
}
