// The named errors a rule refuses a request with (ADR 0007). The HTTP edge turns each into
// Problem Details. A message never quotes a value or a name, because either can be personal.

/** A domain rule refuses the request. Becomes `409` with the rule's code. */
export class Conflict extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'Conflict';
  }
}

/** The request would go over a limit. Becomes `409 limit_reached` with the contract's `limit`. */
export class LimitReached extends Conflict {
  constructor(readonly limit: string) {
    super('limit_reached', 'The request would go over a limit.');
    this.name = 'LimitReached';
  }
}

/** One request field that failed, with the contract's name for the field and its code. */
export interface FieldError {
  readonly field: string;
  readonly code: string;
}

/** One or more fields are valid JSON but break a rule. Becomes `422 validation_failed`. */
export class ValidationFailed extends Error {
  constructor(readonly errors: readonly [FieldError, ...FieldError[]]) {
    super('One or more fields break a rule.');
    this.name = 'ValidationFailed';
  }
}
