import { SessionServiceError } from './errors.js';
/** No prompt was admitted: preflight failed, or the owner definitively refused it
 * and the pending checkpoint was removed. This says nothing about a preceding rewind.
 * Never use for transport uncertainty or a possibly accepted turn. */
export class PromptNotSubmittedError extends SessionServiceError {
 constructor(message: string, status = 409) { super(message, status); }
}
