import type { AdapterCreateInput, AdapterOpenInput } from '@ashwin-pc/pi-web/harnesses';
import { type TranscriptMessageDto } from '@ashwin-pc/pi-web/harnesses';
import { randomUUID } from 'node:crypto';
import { approvalMode } from './approval-mode.js';
import { loadPaginatedHistory } from './history.js';
import { newThreadGuidance } from './configuration.js';
import { incompleteHistory, validatePublicThreadEnvelope } from './profiles.js';
import { itemMessageId } from './projection.js';
import { CodexRpcError, CodexTransport, object, type NativeObject } from './transport.js';

import { canonicalNative, initialize, nativeThread, requiredString } from './protocol.js';

import type { CodexLifecycleContext } from './lifecycle-context.js';

/** Bootstrap identity/history authority and verified native prefix rewind. */
export class CodexThread {
  constructor(private readonly host: CodexLifecycleContext) {}

  async start(input: AdapterCreateInput | AdapterOpenInput): Promise<void> {
    if (
      'nativeSession' in input &&
      (input.nativeSession.persistence === 'ephemeral' || !input.nativeSession.sessionId)
    ) {
      this.host.unavailable(
        'This ephemeral Codex session expired with its native process. Remove it or create a new session.',
      );
      return;
    }
    const rpc = new CodexTransport(
      { ...this.host.options, cwd: this.host.cwd },
      {
        notification: (message) => {
          if (
            this.host.rpc === rpc &&
            !this.host.disposing &&
            !rpc.closed &&
            this.host.snapshot.phase !== 'unavailable'
          )
            this.ingressNotification(message.method, message.params);
        },
        request: (message) => {
          if (this.host.rpc === rpc && !this.host.disposing && !rpc.closed)
            this.host.requiredControl(message);
        },
        closed: (error) => {
          if (this.host.rpc === rpc) this.host.unavailable(error.message);
        },
        observation: (kind, bytes) => {
          if (this.host.rpc === rpc && !this.host.disposing) this.host.observe(kind, undefined, bytes);
        },
      },
    );
    this.host.rpc = rpc;
    try {
      const profile = await initialize(rpc);
      this.assertBootstrapLive(rpc);
      this.host.profile = profile;
      this.host.snapshot.capabilities.models = this.host.models().supportsSelection();
      const opening = 'nativeSession' in input;
      const developerInstructions = opening
        ? undefined
        : await newThreadGuidance(rpc, this.host.cwd, this.host.options.guidance);
      this.assertBootstrapLive(rpc);
      const response = await rpc.request(
        opening ? 'thread/resume' : 'thread/start',
        opening
          ? { threadId: input.nativeSession.sessionId }
          : {
              cwd: this.host.cwd,
              ...(developerInstructions !== undefined ? { developerInstructions } : {}),
              ...(profile.version === '0.166.0' ? { historyMode: 'paginated' } : {}),
              ...(input.persistence ? { ephemeral: input.persistence === 'ephemeral' } : {}),
            },
      );
      this.assertBootstrapLive(rpc);
      const thread = nativeThread(response);
      if (this.host.profile.version === '0.166.0') validatePublicThreadEnvelope(thread, object(response)!);
      if (opening && thread.id !== input.nativeSession.sessionId)
        throw new CodexRpcError('Codex resumed a different native thread', 'protocol');
      this.host.paginatedHistory =
        this.host.profile.version === '0.166.0' &&
        thread.historyMode === 'paginated' &&
        thread.ephemeral === false;
      const paginated =
        opening && this.host.profile.version === '0.166.0' && thread.historyMode === 'paginated';
      const hydratedThread = paginated
        ? await this.loadPaginatedHistory(
            rpc,
            thread,
            object(response)!,
            requiredString(input.nativeSession.sessionId, 'thread ID'),
          )
        : thread;
      this.assertBootstrapLive(rpc);
      this.hydrate(hydratedThread, object(response)!, opening);
      if (
        opening &&
        ((!paginated && incompleteHistory(thread, object(response)!)) || this.host.historyOmitted)
      ) {
        this.host.unavailable(
          'Codex native history is incomplete (paging, non-full or undisplayed items); observed messages are retained. Bounded native history loading is not yet implemented.',
        );
        await rpc.dispose();
        return;
      }
      // Seed canonical turns/items once before processing native facts, including
      // frames delivered synchronously after the response in the same stdout chunk.
      const pending = this.host.bootstrapNotifications;
      this.clearBootstrap();
      for (const message of pending) {
        if (
          this.host.disposing ||
          this.host.rpc !== rpc ||
          rpc.closed ||
          this.host.snapshot.phase === 'unavailable'
        )
          break;
        this.host.notification(message.method, message.params);
      }
      if (this.host.profile.version === '0.166.0') await this.host.models().list();
      return;
    } catch (error) {
      if (this.host.rpc === rpc)
        this.host.unavailable(error instanceof Error ? error.message : 'Could not open Codex');
      await rpc.dispose();
      if (!('nativeSession' in input)) throw this.host.bootstrapFailure ?? error;
      return;
    }
  }

  /** Read-only positive reconciliation; absence is never a rejection or replay permit. */
  editTarget(row: TranscriptMessageDto): TranscriptMessageDto {
    const { operationTargets: _targets, ...clean } = row;
    if (
      !this.host.paginatedHistory ||
      this.host.historyOmitted ||
      row.role !== 'user' ||
      !row.nativeExecutionId
    )
      return clean;
    const entries = [...this.host.items.values()].filter(
      (item) =>
        item.native.type === 'userMessage' &&
        itemMessageId(row.nativeExecutionId!, String(item.native.id)) === row.id,
    );
    const item = entries[0]?.native;
    const first = [...this.host.items.entries()].find(
      ([key, value]) =>
        key === itemMessageId(row.nativeExecutionId!, String(value.native.id)) &&
        value.native.type === 'userMessage',
    );
    if (!item || first?.[0] !== row.id || !Array.isArray(item.content) || item.content.length !== 1)
      return clean;
    const content = object(item.content[0]);
    if (
      content?.type !== 'text' ||
      typeof content.text !== 'string' ||
      !content.text.trim() ||
      content.text !== row.text ||
      (content.text_elements !== undefined &&
        (!Array.isArray(content.text_elements) || content.text_elements.length))
    )
      return clean;
    return { ...clean, operationTargets: { edit: { sessionId: this.host.sessionId, reference: row.id } } };
  }

  localHistory(): NativeObject {
    return {
      turns: [...this.host.turns].map(([turnId, turn]) => ({
        id: turnId,
        status: turn.status,
        items: [...this.host.items]
          .filter(([key, item]) => key === itemMessageId(turnId, String(item.native.id)))
          .map(([, item]) => item.native),
      })),
    };
  }

  historyShape(thread: NativeObject): string {
    if (!Array.isArray(thread.turns)) throw new Error('Missing authoritative Codex history');
    return canonicalNative(
      thread.turns.map((value) => {
        const turn = object(value)!;
        return { id: turn.id, status: turn.status, items: turn.items };
      }),
    );
  }

  async rewind(messageId: string): Promise<void> {
    if (!this.host.paginatedHistory || this.host.profile?.version !== '0.166.0')
      throw new Error('Codex rewind requires validated paginated 0.166.0 history');
    if (
      this.host.rewinding ||
      this.host.modelMutation !== 'idle' ||
      this.host.submitting ||
      this.host.activeTurnId ||
      this.host.controls.size ||
      this.host.snapshot.phase !== 'idle' ||
      this.host.threadStatus !== 'idle'
    )
      throw new Error('Codex rewind requires an idle session');
    const target = this.host.transcript.get(messageId);
    if (!target || !this.editTarget(target).operationTargets?.edit)
      throw new Error('Codex message is not a verified editable user turn');
    const rpc = this.host.live();
    const id = this.host.nativeId();
    const local = this.localHistory();
    this.host.rewinding = true;
    this.host.emitState();
    try {
      const read = object(await rpc.request('thread/read', { threadId: id, includeTurns: false }));
      const thread = nativeThread(read);
      if (thread.id !== id || thread.historyMode !== 'paginated' || object(thread.status)?.type !== 'idle')
        throw new Error('Codex rewind authority changed; reopen to reconcile');
      const before = await this.loadPaginatedHistory(rpc, thread, {}, id);
      if (
        this.historyShape(before) !== this.historyShape(local) ||
        this.host.activeTurnId ||
        this.host.controls.size ||
        this.host.threadStatus !== 'idle'
      )
        throw new Error('Codex history changed before rewind; reopen to reconcile');
      const turns = before.turns as NativeObject[];
      const index = turns.findIndex((turn) => turn.id === target.nativeExecutionId);
      if (index < 0) throw new Error('Codex rewind target disappeared');
      const expected = { turns: turns.slice(0, index) };
      if (this.historyShape(local) !== this.historyShape(this.localHistory()))
        throw new Error('Codex changed during rewind verification');
      this.host.nativeRevertPending = true;
      const result = object(
        await rpc.request('thread/revert', { threadId: id, beforeTurnId: target.nativeExecutionId }),
      );
      const reverted = nativeThread(result);
      if (
        reverted.id !== id ||
        reverted.historyMode !== 'paginated' ||
        object(reverted.status)?.type !== 'idle'
      )
        throw new Error('Codex rewind identity or status mismatch');
      const after = await this.loadPaginatedHistory(rpc, reverted, result!, id);
      if (
        this.historyShape(after) !== this.historyShape(expected) ||
        this.host.activeTurnId ||
        this.host.controls.size ||
        this.host.threadStatus !== 'idle'
      )
        throw new Error('Codex rewind prefix could not be verified');
      this.host.transcript.clear();
      this.host.items.clear();
      this.host.turns.clear();
      this.host.lastAssistantByTurn.clear();
      this.host.outputItems.clear();
      this.host.cancelledItems.clear();
      this.host.historyOmitted = false;
      this.host.activeFlags = [];
      this.host.activeTurnId = undefined;
      const settings = this.host.snapshot.nativeSettings,
        policy = this.host.snapshot.approvalMode,
        model = this.host.snapshot.model;
      this.hydrate(after, {}, true);
      this.host.snapshot.nativeSettings = settings;
      this.host.snapshot.approvalMode = policy;
      this.host.snapshot.model = model;
      if (this.host.historyOmitted) throw new Error('Codex rewind retained undisplayed history');
      for (const row of this.host.transcript.values())
        this.host.emit({
          type: 'message_replace',
          sessionId: this.host.sessionId,
          message: this.editTarget(row),
          final: true,
        });
    } catch (error) {
      this.host.unavailable(
        'Codex rewind could not be reconciled; explicitly reopen before any further mutation. No correction was submitted.',
      );
      await rpc.dispose();
      throw error;
    } finally {
      this.host.nativeRevertPending = false;
      this.host.rewinding = false;
      this.host.emitState();
    }
  }
  loadPaginatedHistory(
    rpc: CodexTransport,
    thread: NativeObject,
    response: NativeObject,
    id: string,
  ): Promise<NativeObject> {
    return loadPaginatedHistory(rpc, thread, response, id, {
      assertLive: (transport) => this.assertBootstrapLive(transport),
      unavailable: (error) => this.host.unavailable(error),
      turnStatus: (value) => this.host.turnStatus(value),
    });
  }

  hydrate(thread: NativeObject, settings: NativeObject, opening: boolean): void {
    const id = requiredString(thread.id, 'thread ID');
    const ephemeral = thread.ephemeral === true;
    this.host.snapshot.nativeSession = {
      harnessId: this.host.harnessId,
      sessionId: id,
      persistence: ephemeral ? 'ephemeral' : 'persistent',
      status: ephemeral ? 'live-only' : opening ? 'resumable' : 'unmaterialized',
    };
    const model =
      typeof settings.model === 'string'
        ? settings.model
        : typeof thread.model === 'string'
          ? thread.model
          : undefined;
    const nativeProvider =
      typeof settings.modelProvider === 'string'
        ? settings.modelProvider
        : String(thread.modelProvider ?? 'codex');
    const effort = typeof settings.reasoningEffort === 'string' ? settings.reasoningEffort : undefined;
    if (typeof settings.cwd === 'string') this.host.snapshot.cwd = settings.cwd;
    if (this.host.profile?.version === '0.166.0')
      this.host.snapshot.approvalMode = approvalMode(settings, this.host.nextTurnApproval);
    this.host.snapshot.nativeSettings = {
      ...(model ? { model } : {}),
      modelProvider: nativeProvider,
      ...(effort ? { reasoningEffort: effort } : {}),
      ...(typeof settings.approvalPolicy === 'string'
        ? {
            permissionMode: `${settings.approvalPolicy}${typeof settings.approvalsReviewer === 'string' ? ` (${settings.approvalsReviewer})` : ''}`,
          }
        : {}),
      ...(typeof object(settings.sandbox)?.type === 'string'
        ? { sandboxMode: String(object(settings.sandbox)!.type) }
        : {}),
    };
    if (model)
      this.host.snapshot.model = {
        id: model,
        provider: this.host.harnessId,
        name: model,
        reasoning: Boolean(effort),
      };
    if (typeof thread.name === 'string') {
      this.host.snapshot.sessionName = thread.name;
      this.host.snapshot.sessionTitle = thread.name;
    }
    this.host.threadStatus = String(object(thread.status)?.type ?? 'idle');
    if (Array.isArray(thread.turns))
      for (const value of thread.turns) {
        const turn = object(value);
        if (!turn || typeof turn.id !== 'string') continue;
        const status = this.host.turnStatus(turn.status);
        const active = status === 'inProgress' && this.host.threadStatus === 'active';
        this.host.turns.set(turn.id, { status, ...(active ? { executionId: randomUUID() } : {}) });
        if (active) this.host.activeTurnId = turn.id;
        if (Array.isArray(turn.items))
          for (const value of turn.items) {
            const item = object(value);
            const completed =
              !active ||
              item?.type === 'userMessage' ||
              ['completed', 'failed', 'declined'].includes(String(item?.status));
            this.host.updateItem(turn.id, item, completed, undefined, false);
          }
        if (status === 'failed') this.host.turnFailure(turn.id, turn.error, false);
        // An unknown item makes the restored transcript incomplete. Do not infer
        // an empty stopped response from a turn whose content we could not read.
        if (status === 'interrupted' && !this.host.historyOmitted) this.host.interruptedTurn(turn.id, false);
      }
    this.host.countMessages();
    this.host.snapshot.phase = 'idle';
    delete this.host.snapshot.error;
    this.host.reconcile();
  }

  clearBootstrap(): void {
    this.host.bootstrapPending = false;
    this.host.bootstrapNotifications = [];
    this.host.bootstrapBytes = 0;
  }
  assertBootstrapLive(rpc: CodexTransport): void {
    if (this.host.bootstrapFailure) throw this.host.bootstrapFailure;
    if (
      this.host.disposing ||
      this.host.rpc !== rpc ||
      rpc.closed ||
      this.host.snapshot.phase === 'unavailable'
    ) {
      throw new CodexRpcError(
        this.host.snapshot.error || 'Codex bootstrap ended before hydration; explicitly reopen to reconcile',
        'closed',
        true,
      );
    }
  }
  ingressNotification(method: string, value: unknown): void {
    if (!this.host.bootstrapPending) {
      this.host.notification(method, value);
      return;
    }
    if (method === 'thread/started') return; // Response remains identity authority.
    const params = object(value);
    const expected = this.host.snapshot.nativeSession.sessionId;
    if (typeof params?.threadId !== 'string' || (expected && params.threadId !== expected)) {
      this.host.observe(method, value);
      return;
    }
    const bytes = Buffer.byteLength(JSON.stringify({ method, params }));
    if (
      this.host.bootstrapNotifications.length >= this.host.bootstrapMaxCount ||
      this.host.bootstrapBytes + bytes > this.host.bootstrapMaxBytes
    ) {
      this.host.bootstrapFailure = new CodexRpcError(
        'Codex bootstrap notification budget exceeded; explicitly reopen to reconcile. No input was replayed.',
        'protocol',
        true,
      );
      this.host.unavailable(this.host.bootstrapFailure.message);
      void this.host.rpc?.dispose();
      return;
    }
    this.host.bootstrapNotifications.push({ method, params });
    this.host.bootstrapBytes += bytes;
  }
}
