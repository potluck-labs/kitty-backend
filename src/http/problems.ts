/** The Authorization header holds no Channel API key the backend knows. Becomes `401 invalid_api_key`. */
export class InvalidApiKey extends Error {
  constructor() {
    super('The API key is missing or wrong.');
    this.name = 'InvalidApiKey';
  }
}

/** No User has the `Kitty-Actor` of a route that needs one. Becomes `403 actor_not_registered`. */
export class ActorNotRegistered extends Error {
  constructor() {
    super('No User has this Channel identity.');
    this.name = 'ActorNotRegistered';
  }
}

/**
 * The acting User hasn't accepted the privacy notice in force, on a route not marked with
 * `NoticeExempt`. Becomes `403 notice_not_accepted` with `current_version`.
 */
export class NoticeNotAccepted extends Error {
  constructor(readonly currentVersion: number) {
    super('The User has not accepted the current privacy notice.');
    this.name = 'NoticeNotAccepted';
  }
}

/**
 * The body, parameters, or headers don't match `contracts/channel-api.yaml`, which is a bug in
 * the Channel. Becomes `400 invalid_request`. The message names what is wrong only with the
 * contract's own names, never with a value or a name from the request, because either can be a
 * Telegram id or a name.
 */
export class InvalidRequest extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidRequest';
  }
}

/**
 * A change to a Transaction doesn't say which revision it is for. Becomes
 * `428 if_match_required`, not `400 invalid_request`, because the contract says so.
 */
export class IfMatchRequired extends Error {
  constructor() {
    super('The request has no If-Match.');
    this.name = 'IfMatchRequired';
  }
}

/** A request with this `Idempotency-Key` still runs. Becomes `409 request_in_progress`. */
export class RequestInProgress extends Error {
  constructor() {
    super('A request with this Idempotency-Key is still running.');
    this.name = 'RequestInProgress';
  }
}

/**
 * The `Idempotency-Key` came before with a different request: another method, path,
 * `Kitty-Actor`, or body. Becomes `422 idempotency_key_reused`.
 */
export class IdempotencyKeyReused extends Error {
  constructor() {
    super('The Idempotency-Key came before with a different request.');
    this.name = 'IdempotencyKeyReused';
  }
}
