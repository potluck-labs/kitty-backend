import type { Response } from 'express';

/**
 * A whole response, as `idempotent_responses` stores it. The body is the text as sent, so a
 * replay is byte for byte the same.
 */
export interface HttpResponse {
  status: number;
  /**
   * Lowercase header names. Express adds `Content-Length` from the body, and an `ETag` when
   * there is none here.
   */
  headers: Readonly<Record<string, string>>;
  /** Empty for a response with no body. */
  body: string;
}

/** The response's own headers and body. Middleware adds the headers every response gets. */
export function sendResponse(response: Response, { status, headers, body }: HttpResponse): void {
  response.status(status);
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
  response.send(body);
}

/**
 * Thrown by the idempotency interceptor to send a response it already has, a replayed one or a
 * new one it has just stored, as it is. The `ProblemFilter` sends it. Nest would otherwise
 * serialize the handler's value itself, and could send other bytes than the ones stored.
 */
export class SendResponse extends Error {
  constructor(readonly response: HttpResponse) {
    super('A response the idempotency interceptor already has.');
    this.name = 'SendResponse';
  }
}
