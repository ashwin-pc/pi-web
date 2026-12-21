import { SessionServiceError } from './errors.js';
/** A proven refusal before any prompt admission checkpoint or native prompt call.
 * Never use for transport uncertainty, persisted prompt admission, or a possibly accepted turn. */
export class PromptNotSubmittedError extends SessionServiceError {
 constructor(message: string, status = 409) { super(message, status); }
}
