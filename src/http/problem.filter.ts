import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { InvalidApiKey, InvalidRequest } from './problems.js';

/** RFC 9457 Problem Details with Kitty's stable `code`, as `channel-api.yaml` writes it. */
export interface Problem {
  type: 'about:blank';
  title: string;
  status: number;
  code: string;
  detail?: string;
}

/**
 * Turns every error into Problem Details, sent as `application/problem+json`: the named errors
 * of the HTTP edge and the domain to their status and `code`, and anything else to a logged 500.
 * It also catches what Nest throws before a route runs, such as a body that is not JSON.
 */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemFilter.name);

  catch(error: unknown, host: ArgumentsHost): void {
    const problem = problemFor(error);
    if (problem.status === 500) {
      // The stack, not the message: a message can quote a value from the request.
      this.logger.error('An unexpected error', {
        error: error instanceof Error ? error.name : typeof error,
        stack: error instanceof Error ? stackFrames(error) : undefined,
      });
    }
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(problem.status)
      .type('application/problem+json')
      .send(JSON.stringify(problem));
  }
}

function problemFor(error: unknown): Problem {
  if (error instanceof InvalidApiKey) {
    return problem(401, 'invalid_api_key', 'The API key is missing or wrong.');
  }
  if (error instanceof InvalidRequest) {
    return { ...invalidRequest(), detail: error.message };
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

/** The stack without its first line, which repeats the message. */
function stackFrames(error: Error): string | undefined {
  return error.stack?.split('\n').slice(1).join('\n');
}
