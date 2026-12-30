import type { AdapterOpenInput, SessionSnapshotDto } from '@ashwin-pc/pi-web/harnesses';
import type { AcpTransport } from './transport.js';
import { AcpError, object } from './protocol.js';
import { Projection } from './projection.js';
import { ReplayProjection, replayWitness } from './replay.js';
import { interruptedEvidence, verifyInterrupted, verifyListing } from './interrupted.js';

/** Session history and restoration proof only. The live owner still controls
 * transport lifetime, admission, cancellation, registration and retirement. */
export class AntigravityHistory {
  projection = new Projection();
  restoring?: ReplayProjection;
  private loadSupported = false;
  private replayEligible = true;
  private interrupted = false;
  private trace?: string;
  constructor(private readonly snapshot: SessionSnapshotDto) {}
  invalidateWitness(permanent = false): void {
    delete this.snapshot.nativeSession.replayWitness;
    if (this.snapshot.nativeSession.status === 'resumable') this.snapshot.nativeSession.status = 'live-only';
    if (permanent) this.replayEligible = false;
  }
  refreshWitness(): void {
    this.invalidateWitness();
    const sessionId = this.snapshot.nativeSession.sessionId;
    if (!this.loadSupported || !this.replayEligible || !sessionId) return;
    const witness = replayWitness(this.projection.messages, {
      harnessId: this.snapshot.harnessId,
      sessionId,
      cwd: this.snapshot.cwd,
    });
    if (witness) {
      this.snapshot.nativeSession.replayWitness = this.interrupted ? `interrupted:${witness}` : witness;
      this.snapshot.nativeSession.status = 'resumable';
    }
  }
  async prepare(
    initialized: unknown,
    rpc: AcpTransport,
    cwd: string,
    appRoot: string,
    restore?: AdapterOpenInput['nativeSession'],
    lostPrompt?: string,
  ): Promise<void> {
    this.loadSupported = object(object(initialized)?.agentCapabilities)?.loadSession === true;

    if (restore) {
      if (!this.loadSupported) throw new AcpError('Antigravity load replay is not advertised');
      this.interrupted = !!lostPrompt || !!restore.replayWitness?.startsWith('interrupted:');
      if (this.interrupted) {
        if (!object(object(object(object(initialized)?.agentCapabilities)?.sessionCapabilities)?.list))
          throw new AcpError('No native listing support');
        await verifyListing(rpc, restore.sessionId!, cwd);
        if (lostPrompt) this.trace = await interruptedEvidence(appRoot, restore.sessionId!);
      }
      this.snapshot.nativeSession.sessionId = restore.sessionId;
      this.restoring = new ReplayProjection();
    }
  }
  async finish(
    nativeId: string,
    appRoot: string,
    restore?: AdapterOpenInput['nativeSession'],
    lostPrompt?: string,
  ): Promise<void> {
    if (restore) {
      if (nativeId !== restore.sessionId) throw new AcpError('Foreign ACP replay identity');
      const projection = this.restoring!.finish();
      if (lostPrompt) {
        if (!this.trace || this.trace !== (await interruptedEvidence(appRoot, nativeId)))
          throw new AcpError('Antigravity history changed during recovery');
        verifyInterrupted(this.trace, lostPrompt, projection.messages);
      }
      if (this.interrupted) projection.messages[1]!.interrupted = true;
      this.projection = projection;
      this.restoring = undefined;
      this.refreshWitness();
      if (
        !this.snapshot.nativeSession.replayWitness ||
        (!lostPrompt && this.snapshot.nativeSession.replayWitness !== restore.replayWitness)
      )
        throw new AcpError('Antigravity replay witness mismatch');
    } else this.snapshot.nativeSession.sessionId = nativeId;
  }
}
