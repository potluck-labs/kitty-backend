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
