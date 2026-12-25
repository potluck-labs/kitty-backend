# Front desks never call each other

The ledger records every kind of Transaction (ADR 0007), and its rules need facts about the sender: their time zone, their Default Account, and which of their Accounts is Closed or Untracked money. So its use cases ask the users front desk for them with `lockSender`. The users module's use cases already call the ledger front desk, to open an Account and to read its balance. The two modules now call each other in both directions, which ADR 0007 allows.

That stays safe under one rule: a front desk never calls or imports another module's front desk. Only a use case does. So no import, no provider, and no call can go around in a circle.

`lockSender` holds the User until the unit of work ends (local ADR 0008), so an Account can't close or be deleted between the check and the Transaction. It returns plain facts. The ledger's domain decides what they mean.

## Considered Options

- The users module records the Transaction and calls the ledger front desk, so calls go one way only. But the use cases of every kind, and `/v1/transactions` with them, would sit in the users module, against the split in ADR 0007.
- The ledger reads the users module's tables. Only statistics may read another module's tables (ADR 0007).

## Consequences

- When a front desk needs something from another module, the use case that calls it asks for that first and passes it in.
- Lint doesn't check this rule. It lets any application file import another module's front desk, and a front desk is an application file.
