export interface PromptOperation {
  settled: Promise<void>;
  finish(): void;
}
export type PromptAdmission = "confirmed" | "unknown";
/** How the SDK dispatched a prompt it accepted. It reports nothing for a prompt it rejects. */
export type PromptDisposition = "handled" | "queued" | "started";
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
  /** Admission is separate from invocation ownership: SDK settled-event deferral
   * returns early, but its callback must still check the captured epoch later. */
  track({ waitForAdmission, cancelStarted }: { waitForAdmission: boolean; cancelStarted(): void }) {
    const epoch = this.epoch;
    let accept!: (admission: PromptAdmission) => void;
    let reject!: (error: unknown) => void;
    const admission = waitForAdmission ? new Promise<PromptAdmission>((resolve, fail) => { accept = resolve; reject = fail; }) : undefined;
    let definitiveRejection = false;
    let queuedCancellation = false;
    let reported = false;
    let finished = false;
    let rejected = false;
    return {
      admission,
      get queuedCancellation() { return queuedCancellation; },
      /** The prompt ended in an error without having been admitted. */
      get rejected() { return rejected; },
      preflightResult: (disposition: PromptDisposition, queued: boolean) => {
        reported = true;
        if (disposition === "started" && epoch !== this.epoch) {
          // The SDK has already marked the run active and reports the start
          // outside its cleanup, so throwing here would leave the session busy
          // for good. Ask it to stop instead: it then ends the run when the run
          // begins, before the first provider request. The prompt is in the
          // transcript by then, so it was admitted.
          cancelStarted();
          if (admission) accept("confirmed");
          return;
        }
        try { this.admitted(epoch, queued); }
        catch (error) {
          queuedCancellation ||= queued;
          definitiveRejection = !queuedCancellation;
          if (admission && definitiveRejection) reject(error);
          throw error;
        }
        if (admission) accept("confirmed");
      },
      finish: (error?: unknown) => {
        if (finished) return;
        finished = true;
        // The SDK reports a disposition for every prompt it accepts, so an
        // error that arrives before any report is a rejection.
        rejected = definitiveRejection || (error !== undefined && !reported);
        if (!admission) return;
        if (rejected) reject(error ?? this.failure("Prompt rejected before admission", 409));
        else accept("unknown");
      },
    };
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
