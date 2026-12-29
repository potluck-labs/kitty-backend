import {
  createParamDecorator,
  type ExecutionContext,
  Injectable,
  type PipeTransform,
} from '@nestjs/common';
import type { Request } from 'express';
import { IfMatchRequired } from './problems.js';

/** Parses `If-Match` into a revision number (ADR 0007). Throws `IfMatchRequired` without one. */
@Injectable()
class RevisionPipe implements PipeTransform<string | undefined, number> {
  transform(etag: string | undefined): number {
    if (etag === undefined) throw new IfMatchRequired();
    return Number(etag.slice(1, -1));
  }
}

const IfMatchHeader = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string | undefined =>
    context.switchToHttp().getRequest<Request>().headers['if-match'],
);

/**
 * The revision number in `If-Match`. Nest parses it after the idempotency interceptor, so a retry
 * gets its stored response first. Only for routes whose operation takes `If-Match`, because the
 * request check has held it to the form of an `ETag`, such as `"1"`.
 */
export const IfMatchRevision = (): ParameterDecorator => IfMatchHeader(RevisionPipe);
