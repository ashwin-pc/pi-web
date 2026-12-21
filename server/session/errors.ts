// Shared HTTP classifications must not load an optional SDK.
export class SessionServiceError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
export class PreviewRequestError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
