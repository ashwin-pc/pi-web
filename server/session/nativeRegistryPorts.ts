import type { Binding } from './bindingLedger.js';
import type { SessionAdapter } from './native/adapter.js';
import type { SessionServiceEvent } from './dto.js';

/** The registry is the sole binding/serialization authority. Policy owners get
 * only the operations they need; no controller receives the registry itself. */
export interface NativeBindingPort {
  binding(id: string): Binding;
  adapter(harnessId: string): SessionAdapter;
  persist(change: (rows: Map<string, Binding>) => void): Promise<void>;
  serial<T>(id: string, action: () => Promise<T>): Promise<T>;
}

export interface NativeEventPort {
  closing(): boolean;
  emit(event: SessionServiceEvent): void;
}

export type NativeInput = Omit<import('./dto.js').SessionPromptInput, 'mode'> & { mode?: string };
export type AdmissionResult = { sessionId: string; admission?: 'confirmed' };
