import type {
  InterruptedRecoveryEvidence,
  MessageDto,
} from "@ashwin-pc/pi-web/harnesses";

/** Eligibility is only permission to inspect; native listing, trace and replay
 * must still independently corroborate the lost first execution in start(). */
export function canRecoverInterrupted(
  evidence: Readonly<InterruptedRecoveryEvidence>,
): boolean {
  return (
    evidence.coldOpenStatus === "deferred" &&
    !evidence.hasReplayWitness &&
    !evidence.materializing &&
    evidence.nativeStatus === "unavailable" &&
    evidence.persistence === "persistent" &&
    !!evidence.firstMessage &&
    evidence.firstMessage.length < 240 &&
    evidence.firstSubmissionAccepted &&
    evidence.admissionCount === 1 &&
    !evidence.hasEditReceipts
  );
}

/** Adapter-specific recovered transcript contract, not a universal host shape. */
export function verifyRecoveredMessages(
  messages: readonly MessageDto[],
  firstMessage: string,
): void {
  if (
    messages.length !== 2 ||
    messages[0]?.role !== "user" ||
    messages[0].text !== firstMessage ||
    messages[1]?.role !== "assistant" ||
    !messages[1].interrupted
  ) {
    throw new Error("Missing verified interrupted Antigravity history");
  }
}
