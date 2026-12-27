import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { CONTRACT, type Contract } from '../contract/contract.js';
import type { Channel } from '../shared/channel.js';
import type { Id } from '../shared/ids.js';
import { UsersFrontDesk } from '../users/application/front-desk.js';
import { channelOf } from './api-key.js';
import { operationOf } from './matched-route.js';
import { ActorNotRegistered, NoticeNotAccepted } from './problems.js';
import { parametersOf } from './request-check.guard.js';

/** The acting Channel identity, from the API key and the `Kitty-Actor` headers. */
export interface ActingIdentity {
  channel: Channel;
  /** `Kitty-Actor`: the Channel's own user id, such as a Telegram user id. */
  channelUserId: string;
  /** `Kitty-Actor-Username`, or undefined when the actor has none. */
  username: string | undefined;
}

const NEEDS_USER = Symbol('NeedsUser');
const NEEDS_USER_IF_ACTOR = Symbol('NeedsUserIfActor');
const NOTICE_EXEMPT = Symbol('NoticeExempt');
const USER = Symbol('User');

type ActorRequest = Request & { [USER]?: Id };

/**
 * Declares that a route acts for a User. The `ActorGuard` then resolves `Kitty-Actor` to that
 * User, and refuses an actor with no User with `403 actor_not_registered`.
 */
export const NeedsUser = (): MethodDecorator & ClassDecorator => SetMetadata(NEEDS_USER, true);

/**
 * Declares that a route acts for a User when the request has `Kitty-Actor`, with the same refusals
 * as `NeedsUser`, and is a Channel call when it has none. Only for routes whose operation takes
 * `Kitty-Actor` but doesn't require it.
 */
export const NeedsUserIfActor = (): MethodDecorator & ClassDecorator =>
  SetMetadata(NEEDS_USER_IF_ACTOR, true);

/**
 * Declares that a route that needs a User never gets `403 notice_not_accepted`, so a User who
 * hasn't accepted the privacy notice in force can still call it: accepting the notice, the
 * export, and Erasure. It matters only on a route marked with `NeedsUser`, because only those get
 * the notice check. A route without `NeedsUser`, such as reading the notice, signing up, or a
 * Channel call, never gets the check, so it doesn't take this mark.
 */
export const NoticeExempt = (): MethodDecorator & ClassDecorator =>
  SetMetadata(NOTICE_EXEMPT, true);

/** The acting Channel identity. Only for routes whose operation requires `Kitty-Actor`. */
export const Actor = createParamDecorator(
  (_data: unknown, context: ExecutionContext): ActingIdentity =>
    actingIdentity(context.switchToHttp().getRequest<Request>()),
);

/** The acting User's id. Only for routes marked with `NeedsUser`. */
export const ActingUser = createParamDecorator((_data: unknown, context: ExecutionContext): Id => {
  const userId = context.switchToHttp().getRequest<ActorRequest>()[USER];
  if (userId === undefined) throw new Error('The route reads the acting User without NeedsUser.');
  return userId;
});

/**
 * The acting User's id, or `null` for a Channel call. Only for routes marked with
 * `NeedsUserIfActor`.
 */
export const ActingUserOrNull = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Id | null => {
    const request = context.switchToHttp().getRequest<ActorRequest>();
    const userId = request[USER];
    // Never taken for a Channel call, which needs no permission.
    if (userId === undefined && hasActor(request)) {
      throw new Error('The route reads the acting User without NeedsUserIfActor.');
    }
    return userId ?? null;
  },
);

/**
 * Keeps the actor's latest username through the users front desk, on every request with
 * `Kitty-Actor` to an operation that takes it. It runs before the request check and checks only
 * the parameters itself, so the headers hold to the contract but the username is kept even when
 * the body breaks it. Running before the route, it also keeps it when the route then fails.
 */
@Injectable()
export class ActorUsernameGuard implements CanActivate {
  constructor(
    private readonly users: UsersFrontDesk,
    @Inject(CONTRACT) private readonly contract: Contract,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const operation = operationOf(this.contract, request);
    // An operation that doesn't take `Kitty-Actor`, such as `GET /health`, ignores it if sent.
    if (operation?.takesActor !== true || typeof request.headers['kitty-actor'] !== 'string') {
      return true;
    }
    // The request check then refuses the request with 400, so nothing is kept from it.
    if (this.contract.checkParameters(operation.operationId, parametersOf(request)).length > 0) {
      return true;
    }
    await this.users.keepActorsUsername(actingIdentity(request));
    return true;
  }
}

/**
 * Resolves `Kitty-Actor` to a User through the users front desk (ADR 0007), so use cases receive
 * a User, not a Channel's id. It runs only on routes marked with `NeedsUser`, after the request
 * check, so the header is there, and on requests with the header to routes marked with
 * `NeedsUserIfActor`. Then, unless the route is marked with `NoticeExempt`, it refuses
 * a User who hasn't accepted the privacy notice in force with `403 notice_not_accepted`. Guards
 * run before the idempotency interceptor, so neither refusal is stored for a retry.
 */
@Injectable()
export class ActorGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly users: UsersFrontDesk,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ActorRequest>();
    const needsUser =
      this.isMarked(NEEDS_USER, context) ||
      (this.isMarked(NEEDS_USER_IF_ACTOR, context) && hasActor(request));
    if (!needsUser) return true;

    const { channel, channelUserId } = actingIdentity(request);
    const userId = await this.users.userIdOf(channel, channelUserId);
    if (userId === undefined) throw new ActorNotRegistered();
    if (!this.isMarked(NOTICE_EXEMPT, context)) {
      const currentVersion = await this.users.noticeToAccept(userId);
      if (currentVersion !== undefined) throw new NoticeNotAccepted(currentVersion);
    }
    request[USER] = userId;
    return true;
  }

  private isMarked(mark: symbol, context: ExecutionContext): boolean {
    return (
      this.reflector.getAllAndOverride<boolean | undefined>(mark, [
        context.getHandler(),
        context.getClass(),
      ]) === true
    );
  }
}

/** Whether the request acts for someone. Without `Kitty-Actor`, it is a Channel call. */
function hasActor(request: Request): boolean {
  return request.headers['kitty-actor'] !== undefined;
}

function actingIdentity(request: Request): ActingIdentity {
  const channelUserId = request.headers['kitty-actor'];
  // The request check refuses a request without it, so this is a bug in the backend.
  if (typeof channelUserId !== 'string') {
    throw new Error('The route reads Kitty-Actor, but its operation does not require it.');
  }
  const username = request.headers['kitty-actor-username'];
  return {
    channel: channelOf(request),
    channelUserId,
    username: typeof username === 'string' ? username : undefined,
  };
}
