import { expect, it } from 'vitest';
import type { InterruptedRecoveryEvidence, MessageDto } from '../../server/harnesses/index.js';
import { canRecoverInterrupted, verifyRecoveredMessages } from '../../examples/pi-web-harnesses/antigravity/recovery.js';

const eligible: InterruptedRecoveryEvidence = {
 coldOpenStatus: 'deferred', nativeStatus: 'unavailable', persistence: 'persistent',
 hasReplayWitness: false, materializing: false, firstMessage: 'Inspect the example',
 firstSubmissionAccepted: true, admissionCount: 1, hasEditReceipts: false,
};
it('accepts only the narrowly corroboratable lost first admission', () => {
 expect(canRecoverInterrupted(Object.freeze(eligible))).toBe(true);
});
it.each([
 {coldOpenStatus: undefined}, {coldOpenStatus: 'supported'}, {nativeStatus: 'resumable'},
 {persistence: 'ephemeral'}, {hasReplayWitness: true}, {materializing: true},
 {firstMessage: undefined}, {firstMessage: ''}, {firstMessage: 'x'.repeat(240)},
 {firstSubmissionAccepted: false}, {admissionCount: 0}, {admissionCount: 2},
 {hasEditReceipts: true},
])('refuses ineligible host evidence %j', patch => {
 expect(canRecoverInterrupted({...eligible, ...patch})).toBe(false);
});
it('owns the exact interrupted two-message proof in the adapter', () => {
 const messages = [{role:'user',text:eligible.firstMessage}, {role:'assistant',interrupted:true}] as MessageDto[];
 expect(() => verifyRecoveredMessages(messages, eligible.firstMessage!)).not.toThrow();
 for (const invalid of [[], messages.slice(0,1), [...messages, messages[1]], [{...messages[0],text:'foreign'},messages[1]], [messages[0], {...messages[1],interrupted:false}], [messages[0],{...messages[1],role:'user'}]]) {
  expect(() => verifyRecoveredMessages(invalid as MessageDto[], eligible.firstMessage!)).toThrow(/verified interrupted/);
 }
});
