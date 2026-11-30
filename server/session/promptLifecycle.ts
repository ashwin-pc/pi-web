export interface PromptOperation {
  canceled: boolean;
  admitted: boolean;
  settled: Promise<void>;
  finish(): void;
}
type QueueState = { readonly isIdle?: boolean; pendingMessageCount?: number };
type Failure = (message: string, status: number, recoveryRequired: boolean) => Error;

/** Host prompt ownership outlives visible leases and raw SDK idle: an async
 * preflight can still enqueue after Stop. Never reconcile by clearing queues. */
export class PromptLifecycle {
  private readonly operations = new Set<PromptOperation>();
  epoch = 0;
  private closing = false;
  retirement?: Promise<void>;
  private userQueueAmbiguous = false;
  constructor(private readonly failure: Failure) {}

  begin(): PromptOperation {
    this.assertOpen();
    let settle!: () => void;
    const token: PromptOperation = {
      canceled: false, admitted: false,
      settled: new Promise<void>(resolve => { settle = resolve; }),
      finish: () => { this.operations.delete(token); settle(); },
    };
    this.operations.add(token);
    return token;
  }
  stop() {
    this.epoch++;
    for (const token of this.operations) token.canceled = true;
  }
  admitted(token: PromptOperation | undefined, epoch: number | undefined, queued: boolean) {
    if (epoch !== undefined && epoch !== this.epoch) {
      if (queued) this.userQueueAmbiguous = true;
      throw this.failure("Prompt canceled before admission", queued ? 503 : 409, queued);
    }
    if (token) token.admitted = true;
  }
  requiresRecovery(state: QueueState) {
    const canceled = [...this.operations].some(token => token.canceled && !token.admitted);
    if (!canceled && this.userQueueAmbiguous && state.isIdle === true && state.pendingMessageCount === 0) this.userQueueAmbiguous = false;
    return canceled || this.userQueueAmbiguous;
  }
  private assertOpen() {
    if (this.closing) throw this.failure("Session runtime is closing; wait for settlement or restart the server", 409, true);
  }
  assertPrompt(state: QueueState) {
    this.assertOpen();
    if (this.requiresRecovery(state)) throw this.failure("A canceled prompt is still settling; retry after it finishes or restart the server", 409, true);
  }
  get hasWork() { return this.operations.size > 0; }
  async settle() {
    await Promise.all([...this.operations].map(token => token.settled));
  }
  retire(operation: () => Promise<void>) {
    if (!this.retirement) {
      this.closing = true;
      this.stop();
      const retirement = Promise.resolve().then(operation);
      this.retirement = retirement;
      void retirement.catch(() => { if (this.retirement === retirement) this.retirement = undefined; });
    }
    return this.retirement;
  }
  async wait(operation: Promise<unknown>, label: string, timeoutMs: number) {
    let timer!: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(this.failure(`${label} did not settle; runtime retained. Restart the server to recover.`, 503, true)), timeoutMs);
    });
    try { await Promise.race([operation, timeout]); }
    finally { clearTimeout(timer); }
  }
}
