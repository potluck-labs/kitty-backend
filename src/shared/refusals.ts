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

/**
 * The request names a Closed Account where only an open one will do. Becomes
 * `409 account_closed`. It isn't in the users module, because a Transaction that names a Closed
 * Account gets it too.
 */
export class AccountClosed extends Conflict {
  constructor() {
    super('account_closed', 'The Account is closed.');
    this.name = 'AccountClosed';
  }
}

/**
 * The User changes a Transaction that is deleted already. Becomes `409 transaction_deleted`, also
 * when they saw another revision than the last one.
 */
export class TransactionDeleted extends Conflict {
  constructor() {
    super('transaction_deleted', 'The Transaction is deleted.');
    this.name = 'TransactionDeleted';
  }
}

/**
 * Something the request names doesn't exist, or the User can't see it. Becomes `404 not_found`.
 * It doesn't say which of the two, because that would tell the User about someone else's data.
 */
export class NotFound extends Error {
  constructor() {
    super("Something the request names doesn't exist, or the User can't see it.");
    this.name = 'NotFound';
  }
}

/**
 * No Group that is still active has the Invite code. Becomes `404 invite_code_unknown`. It says
 * the same for a code that never was one, so nobody learns which codes were real.
 */
export class InviteCodeUnknown extends Error {
  constructor() {
    super('No Group has this Invite code.');
    this.name = 'InviteCodeUnknown';
  }
}

/**
 * No Group that is still active has the Link code, or a newer code cancelled it. Becomes
 * `404 link_code_unknown`. It says the same for a code that never was one, so nobody learns which
 * codes were real.
 */
export class LinkCodeUnknown extends Error {
  constructor() {
    super('No Group has this Link code.');
    this.name = 'LinkCodeUnknown';
  }
}

/** No Group is linked to the chat. Becomes `404 chat_not_linked`. */
export class ChatNotLinked extends Error {
  constructor() {
    super('No Group is linked to this chat.');
    this.name = 'ChatNotLinked';
  }
}

/**
 * The User sees everything the request names, but a rule doesn't let them do this with it. Becomes
 * `403 not_permitted`.
 */
export class NotPermitted extends Error {
  constructor() {
    super("The User isn't allowed to do this.");
    this.name = 'NotPermitted';
  }
}

/**
 * The User changes another revision of a Transaction than the current one. Becomes
 * `412 revision_conflict` with `current_revision`.
 */
export class RevisionConflict extends Error {
  constructor(readonly currentRevision: number) {
    super('The Transaction has another revision now.');
    this.name = 'RevisionConflict';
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
