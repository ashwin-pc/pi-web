export interface PromptOperation {
  settled: Promise<void>;
  finish(): void;
}
type Failure = (message: string, status: number) => Error;

/** Own host invocations across asynchronous SDK preflight. Never clear queues
 * or fence later user operations: the SDK may already have queued a steer. */
export class PromptLifecycle {
  private readonly operations = new Set<PromptOperation>();
  epoch = 0;
  constructor(private readonly failure: Failure) {}

  begin(): PromptOperation {
    let settle!: () => void;
    const token: PromptOperation = {
      settled: new Promise<void>(resolve => { settle = resolve; }),
      finish: () => { this.operations.delete(token); settle(); },
    };
    this.operations.add(token);
    return token;
  }
  stop() {
    this.epoch++;
  }
  admitted(epoch: number | undefined, queued: boolean) {
    if (epoch !== undefined && epoch !== this.epoch) {
      // Queue mutation precedes the callback on streaming SDK paths. Throw to
      // cancel where possible, but do not claim the queued message was removed.
      throw this.failure(queued ? "Prompt admission unknown after cancellation" : "Prompt canceled before admission", queued ? 503 : 409);
    }
  }
  async settle() {
    await Promise.all([...this.operations].map(token => token.settled));
  }
}

export async function withSettleTimeout(operation: Promise<unknown>, label: string, timeoutMs: number, failure: Failure) {
  let timer!: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(failure(`${label} did not settle`, 503)), timeoutMs);
  });
  try { await Promise.race([operation, timeout]); }
  finally { clearTimeout(timer); }
}
