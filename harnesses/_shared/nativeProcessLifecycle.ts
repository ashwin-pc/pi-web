import type { ChildProcess } from 'node:child_process';
export interface NativeExit { stdoutBytes: number; code?: number | null; signal?: string | null; launchError?: boolean }
type GuardianEvent = {type:'native-exiting'} | ({type:'native-exit'} & NativeExit) | {type:'native-stdio-error'};
/** Private guardian contract only, independent of every agent wire protocol. */
export function decodeGuardianEvent(value: unknown): GuardianEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid native guardian event');
  const row = value as Record<string, unknown>;
  if (row.type === 'native-stdio-error') return {type:'native-stdio-error'};
  if (row.type !== 'native-exiting' && row.type !== 'native-exit') throw new Error('Invalid native guardian event');
  if (row.code !== undefined && row.code !== null && (!Number.isSafeInteger(row.code) || Number(row.code) < 0 || Number(row.code) > 255)) throw new Error('Invalid native exit code');
  if (row.signal !== undefined && row.signal !== null && (typeof row.signal !== 'string' || !/^SIG[A-Z0-9]+$/.test(row.signal))) throw new Error('Invalid native exit signal');
  if (row.launchError !== undefined && typeof row.launchError !== 'boolean') throw new Error('Invalid native launch outcome');
  if (row.type === 'native-exiting') return {type:'native-exiting'};
  if (typeof row.stdoutBytes !== 'number' || !Number.isSafeInteger(row.stdoutBytes) || row.stdoutBytes < 0) throw new Error('Invalid native stdout barrier');
  return {type:'native-exit',stdoutBytes:row.stdoutBytes,code:row.code as number|null|undefined,signal:row.signal as string|null|undefined,launchError:row.launchError as boolean|undefined};
}
/** Lifetime raw-byte counter is deliberately separate from protocol budgets.
 * A deadline is failed drain, never proof that stdout was delivered or parsed. */
export class NativeProcessLifecycle {
  exiting = false;
  private bytes = 0;
  private final?: NativeExit;
  private completed = false;
  private stopped = false;
  private timer?: ReturnType<typeof setTimeout>;
  private resolveExit!: () => void;
  readonly exitObserved = new Promise<void>(resolve => { this.resolveExit = resolve; });
  constructor(private child: ChildProcess, private callbacks: {drained:(exit:NativeExit)=>void;failed:()=>void}, private drainMs=1000) { child.on('message',this.message); }
  private message = (value: unknown): void => {
    if(this.stopped)return;
    try {
      const event=decodeGuardianEvent(value);
      if(event.type==='native-stdio-error')throw new Error('Native forwarding failed');
      if(event.type==='native-exiting') {
        if(this.exiting)throw new Error('Duplicate native exit');
        this.exiting=true;this.resolveExit();
        this.timer=setTimeout(()=>this.failure(),this.drainMs);
      } else {
        if(!this.exiting||this.final)throw new Error('Unordered native barrier');
        this.final=event;this.check();
      }
    } catch {this.failure();}
  };
  received(bytes:number):void {
    if(this.stopped)return;
    this.bytes+=bytes;
    if(!Number.isSafeInteger(this.bytes)||bytes<0||!Number.isSafeInteger(bytes)||this.final&&this.bytes>this.final.stdoutBytes)this.failure();
  }
  afterRead():void {this.check();}
  private check():void {
    if(this.stopped||this.completed||!this.final)return;
    if(this.bytes>this.final.stdoutBytes){this.failure();return;}
    if(this.bytes!==this.final.stdoutBytes)return;
    this.completed=true;clearTimeout(this.timer);
    // The consumer enqueues its parser drain here. No arbitrary delay is used.
    queueMicrotask(()=>{if(!this.stopped)try{this.callbacks.drained(this.final!);}catch{this.failure();}});
  }
  private failure():void {
    if(this.stopped)return;
    this.dispose();this.exiting=true;this.resolveExit();
    try{this.callbacks.failed();}catch{/* consumer failure cannot escape IPC/timer handlers */}
  }
  dispose():void {if(this.stopped)return;this.stopped=true;clearTimeout(this.timer);this.child.off('message',this.message);}
}
