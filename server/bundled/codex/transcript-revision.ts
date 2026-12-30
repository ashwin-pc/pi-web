import { randomUUID } from 'node:crypto';

// Process-wide observation ordering also places recovered snapshots after old
// journal entries. This is never persisted as native transcript history.
const scope = randomUUID();
let sequence = 0;
export function nextTranscriptRevision(): { scope: string; sequence: number } {
  return { scope, sequence: ++sequence };
}
