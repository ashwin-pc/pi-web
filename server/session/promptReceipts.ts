type Receipt = { submitted: Promise<boolean>; rejected: boolean };

/**
 * Remembers which prompts this server accepted, by the id the browser gave them.
 * A page that was reloaded before its send was answered asks here whether the
 * message arrived, so it restores only text that would otherwise be lost.
 * Receipts live in memory: after a restart the answer is "not accepted".
 */
export function createPromptReceipts(limit = 500) {
  const receipts = new Map<string, Receipt>();

  /** Runs one submission and records whether it was accepted. */
  async function track<T>(id: string, submit: () => Promise<T>): Promise<T> {
    if (!id) return submit();
    let settle!: (accepted: boolean) => void;
    receipts.delete(id);
    receipts.set(id, { submitted: new Promise<boolean>(resolve => { settle = resolve; }), rejected: false });
    if (receipts.size > limit) receipts.delete(receipts.keys().next().value!);
    try {
      const result = await submit();
      settle(true);
      return result;
    } catch (error) {
      settle(false);
      throw error;
    }
  }

  /**
   * Records that the agent turned a prompt down. The HTTP request does not wait
   * for that, so it can come after the submission itself has succeeded.
   */
  function reject(id: string) {
    const receipt = receipts.get(id);
    if (receipt) receipt.rejected = true;
  }

  /** Waits for a submission that is still being handled. */
  async function accepted(id: string): Promise<boolean> {
    const receipt = receipts.get(id);
    return Boolean(receipt && await receipt.submitted && !receipt.rejected);
  }

  return { track, reject, accepted };
}
