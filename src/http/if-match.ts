import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { IfMatchRequired } from './problems.js';

/**
 * The revision number in `If-Match`. Throws `IfMatchRequired` for a request without the header. Nest
 * reads it after the idempotency interceptor, so a retry gets its stored response first. Only for
 * routes whose operation takes `If-Match`, because the request check has held it to the form of an
 * `ETag`, such as `"1"`.
 */
export const IfMatchRevision = createParamDecorator(
  (_data: unknown, context: ExecutionContext): number => {
    const etag = context.switchToHttp().getRequest<Request>().headers['if-match'];
    if (etag === undefined) throw new IfMatchRequired();
    return Number(etag.slice(1, -1));
  },
);
