/**
 * Remembers which prompts this server accepted, by the id the browser gave them.
 * A page that was reloaded before its send was answered asks here whether the
 * message arrived, so it restores only text that would otherwise be lost.
 * Receipts live in memory: after a restart the answer is "not accepted".
 */
export function createPromptReceipts(limit = 500) {
  const receipts = new Map<string, Promise<boolean>>();

  /** Runs one submission and records whether it was accepted. */
  async function track<T>(id: string, submit: () => Promise<T>): Promise<T> {
    if (!id) return submit();
    const submission = submit();
    receipts.delete(id);
    receipts.set(id, submission.then(() => true, () => false));
    if (receipts.size > limit) receipts.delete(receipts.keys().next().value!);
    return submission;
  }

  /** Waits for a submission that is still being handled. */
  async function accepted(id: string): Promise<boolean> {
    return await receipts.get(id) ?? false;
  }

  return { track, accepted };
}
