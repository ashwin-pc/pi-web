import { randomUUID } from 'node:crypto';
import { SessionServiceError } from './errors.js';
import type { SessionHandle } from './native/adapter.js';
import type { SessionServiceEvent } from './native/dto.js';
import type {
  AdmissionResult,
  NativeBindingPort,
  NativeEventPort,
  NativeInput,
} from './nativeRegistryPorts.js';

interface FollowUps {
  after: string;
  ready: boolean;
  scheduled: boolean;
  items: NativeInput[];
}
interface QueuePort extends Pick<NativeBindingPort, 'serial' | 'binding'>, NativeEventPort {
  currentHandle(id: string): SessionHandle | undefined;
  isQuarantined(id: string): boolean;
  quarantine(id: string): void;
  isStopping(id: string): boolean;
  isSelectionInvalid(id: string): boolean;
  publish(handle: SessionHandle): Promise<void>;
  admit(id: string, input: NativeInput, executionId: string): Promise<AdmissionResult>;
}

/** Owns in-memory follow-ups; every actual send re-enters durable admission. */
export class FollowUpQueue {
  private readonly followUps = new Map<string, FollowUps>();
  constructor(private readonly host: QueuePort) {}
  has(id: string): boolean {
    return this.followUps.has(id);
  }
  count(id: string): number {
    return this.followUps.get(id)?.items.length ?? 0;
  }
  messages(id: string): string[] {
    return this.followUps.get(id)?.items.map((item) => item.message) ?? [];
  }
  clear(): void {
    this.followUps.clear();
  }
  observe(handle: SessionHandle, event: SessionServiceEvent): void {
    const id = handle.sessionId,
      queue = this.followUps.get(id);
    if (event.type === 'execution_terminal' && queue?.after === event.terminal.executionId) {
      if (event.terminal.outcome === 'succeeded') queue.ready = true;
      else this.cancelFollowUps(id);
    }
    if (queue && this.followUps.has(id) && (queue.ready || event.type === 'state')) {
      const phase = handle.state().phase;
      if (phase === 'unavailable' || phase === 'error') this.cancelFollowUps(id);
      else if (queue.ready && phase === 'idle' && !queue.scheduled) this.scheduleNext(handle, queue);
    }
  }
  cancelFollowUps(id: string) {
    const queue = this.followUps.get(id);
    this.followUps.delete(id);
    if (queue?.items.length)
      this.host.emit({
        type: 'error',
        sessionId: id,
        error: `Turn did not finish. ${queue.items.length} queued follow-up(s) were not sent.`,
      });
  }
  private scheduleNext(handle: SessionHandle, queue: FollowUps) {
    const id = handle.sessionId;
    queue.scheduled = true;
    void this.host
      .serial(id, async () => {
        if (this.host.currentHandle(id) !== handle || this.followUps.get(id) !== queue) return;
        if (handle.state().phase !== 'idle') {
          this.cancelFollowUps(id);
          await this.host.publish(handle);
          return;
        }
        const next = queue.items.shift()!;
        const executionId = randomUUID();
        if (!queue.items.length) this.followUps.delete(id);
        else {
          queue.ready = false;
          queue.scheduled = false;
          queue.after = executionId;
        }
        // Re-enter normal admission, not the adapter directly. Never replay an uncertain send.
        await this.host.admit(id, next, executionId);
      })
      .catch(() => {
        if (this.host.closing()) return;
        this.cancelFollowUps(id);
        this.host.emit({
          type: 'error',
          sessionId: id,
          error: 'Could not confirm queued follow-up delivery. Check the conversation before resending.',
        });
        void this.host.publish(handle).catch(() => this.host.quarantine(id));
      });
  }
  async prompt(id: string, input: NativeInput): Promise<{ sessionId: string; admission?: 'confirmed' }> {
    return this.host.serial(id, async () => {
      if (input.expectedExecutionId !== undefined) {
        const h = this.host.currentHandle(id),
          state = h?.state();
        if (
          !h ||
          !state?.activeExecution ||
          state.activeExecution.id !== input.expectedExecutionId ||
          state.phase !== 'running' ||
          this.host.isStopping(id) ||
          this.host.isQuarantined(id) ||
          this.host.isSelectionInvalid(id)
        )
          throw new SessionServiceError(
            'The active turn changed. Review your follow-up before sending.',
            409,
          );
        if (
          input.mode !== 'followUp' ||
          !input.clientMessageId ||
          input.attachments.length ||
          !input.message.trim() ||
          input.message.length > 64000 ||
          input.creationRevision !== undefined ||
          input.waitFor
        )
          throw new SessionServiceError('Only plain-text follow-ups can be queued', 409);
        const queue = this.followUps.get(id) ?? {
          after: input.expectedExecutionId,
          ready: false,
          scheduled: false,
          items: [] as NativeInput[],
        };
        if (queue.after !== input.expectedExecutionId || queue.ready)
          throw new SessionServiceError('The current queue is settling', 409);
        const admissions = this.host.binding(id).admissions;
        if (
          queue.items.some((item) => item.clientMessageId === input.clientMessageId) ||
          admissions?.[input.clientMessageId] === 'accepted'
        )
          return { sessionId: id };
        if (
          admissions &&
          (Object.values(admissions).includes('pending') ||
            Object.keys(admissions).length + queue.items.length >= 4096)
        )
          throw new SessionServiceError('Cannot admit a follow-up in the current session state', 409);
        if (queue.items.length >= 16) throw new SessionServiceError('Follow-up queue is full', 409);
        queue.items.push({ ...input, expectedExecutionId: undefined });
        this.followUps.set(id, queue);
        await this.host.publish(h);
        return { sessionId: id };
      }
      if (this.followUps.has(id)) throw new SessionServiceError('A queued follow-up is pending', 409);
      return this.host.admit(id, input, randomUUID());
    });
  }
}
