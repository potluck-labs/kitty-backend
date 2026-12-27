import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { reportError } from '../error-tracker.js';
import { errorName } from '../logging.js';
import {
  ChatNotLinked,
  Conflict,
  type FieldError,
  InviteCodeUnknown,
  LimitReached,
  LinkCodeUnknown,
  NotFound,
  NotPermitted,
  ValidationFailed,
} from '../shared/refusals.js';
import { type HttpResponse, SendResponse, sendResponse } from './http-response.js';
import {
  ActorNotRegistered,
  IdempotencyKeyReused,
  InvalidApiKey,
  InvalidRequest,
  NoticeNotAccepted,
  RequestInProgress,
} from './problems.js';

/** RFC 9457 Problem Details with Kitty's stable `code`, as `channel-api.yaml` writes it. */
export interface Problem {
  type: 'about:blank';
  title: string;
  status: number;
  code: string;
  detail?: string;
  /** With `notice_not_accepted`, the privacy notice version in force. */
  current_version?: number;
  /** With `limit_reached`, the contract's name of the limit. */
  limit?: string;
  /** With `validation_failed`, one item for each field that failed. */
  errors?: readonly FieldError[];
}

/**
 * Turns every error into Problem Details, sent as `application/problem+json`: the named errors
 * of the HTTP edge and the domain to their status and `code`, and anything else to a logged 500.
 * It also catches what Nest throws before a route runs, such as a body that is not JSON, and
 * sends the responses the idempotency interceptor hands it with `SendResponse`.
 */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemFilter.name);

  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (error instanceof SendResponse) {
      sendResponse(response, error.response);
      return;
    }
    const problem = problemResponse(error);
    if (problem.status === 500) {
      // The frames of the stack, not the message: a message can quote a value from the request.
      this.logger.error('An unexpected error', {
        error: errorName(error),
        stack: error instanceof Error ? stackFrames(error) : undefined,
      });
      reportError(error);
    }
    sendResponse(response, problem);
  }
}

/** The Problem Details response for an error, as the `ProblemFilter` sends it. */
export function problemResponse(error: unknown): HttpResponse {
  const problem = problemFor(error);
  return {
    status: problem.status,
    headers: { 'content-type': 'application/problem+json; charset=utf-8' },
    body: JSON.stringify(problem),
  };
}

function problemFor(error: unknown): Problem {
  if (error instanceof InvalidApiKey) {
    return problem(401, 'invalid_api_key', error.message);
  }
  if (error instanceof InvalidRequest) {
    return { ...invalidRequest(), detail: error.message };
  }
  if (error instanceof ActorNotRegistered) {
    return problem(403, 'actor_not_registered', error.message);
  }
  if (error instanceof NoticeNotAccepted) {
    return {
      ...problem(403, 'notice_not_accepted', error.message),
      current_version: error.currentVersion,
    };
  }
  if (error instanceof RequestInProgress) {
    return problem(409, 'request_in_progress', error.message);
  }
  if (error instanceof IdempotencyKeyReused) {
    return problem(422, 'idempotency_key_reused', error.message);
  }
  if (error instanceof NotFound) {
    return problem(404, 'not_found', error.message);
  }
  if (error instanceof InviteCodeUnknown) {
    return problem(404, 'invite_code_unknown', error.message);
  }
  if (error instanceof LinkCodeUnknown) {
    return problem(404, 'link_code_unknown', error.message);
  }
  if (error instanceof ChatNotLinked) {
    return problem(404, 'chat_not_linked', error.message);
  }
  if (error instanceof NotPermitted) {
    return problem(403, 'not_permitted', error.message);
  }
  if (error instanceof LimitReached) {
    return { ...problem(409, error.code, error.message), limit: error.limit };
  }
  if (error instanceof Conflict) {
    return problem(409, error.code, error.message);
  }
  if (error instanceof ValidationFailed) {
    return { ...problem(422, 'validation_failed', error.message), errors: error.errors };
  }
  if (error instanceof HttpException) {
    const status = error.getStatus();
    if (status === 404) return problem(404, 'not_found', 'There is no such route.');
    // Nest refused the request before routing, such as a body that is not JSON. Its message
    // can quote the body, so it is not passed on.
    if (status >= 400 && status < 500) return invalidRequest();
  }
  return problem(500, 'internal_error', 'Something went wrong in the backend.');
}

function invalidRequest(): Problem {
  return problem(400, 'invalid_request', "The request doesn't match the channel API contract.");
}

function problem(status: number, code: string, title: string): Problem {
  return { type: 'about:blank', title, status, code };
}

/**
 * The frames of the stack, without the error's name and message above them. A line of the message
 * can look like a frame, so this finds the frames by where the message ends, not by how they look.
 * It gives none when the stack doesn't begin with the message, such as when the message changed
 * after the stack was written.
 */
function stackFrames({ message, stack = '' }: Error): string | undefined {
  const messageAt = stack.indexOf(`${message}\n    at `);
  // Only the error's name comes before the message, on the same line.
  if (messageAt === -1 || stack.slice(0, messageAt).includes('\n')) return undefined;
  return stack.slice(messageAt + message.length + 1);
}
