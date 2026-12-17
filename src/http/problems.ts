/** The Authorization header holds no Channel API key the backend knows. Becomes `401 invalid_api_key`. */
export class InvalidApiKey extends Error {
  constructor() {
    super('The API key is missing or wrong.');
    this.name = 'InvalidApiKey';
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
