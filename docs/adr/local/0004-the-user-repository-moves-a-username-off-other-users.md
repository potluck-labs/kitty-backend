# The user repository moves a username off other Users

A username names one Channel identity at a time in each Channel, ignoring case. When a User's username is stored, the Channel identity that had it before, which belongs to another User, must lose it. ADR 0007 has each repository save its aggregate whole and keeps rules in the domain, but no single User can see who else has a username. So `KyselyUserRepository` enforces this rule, as a deliberate exception: `add` and `save` take a transaction-level advisory lock on the Channel and the lower-case username, clear it from every other Channel identity in that Channel, and then store it, all in the caller's unit of work. A unique index on `channel` and `lower(username)` backs this up. `save` writes only the usernames that changed since `findById` loaded the User, so a save that changes something else can't take back a username someone has taken since.

## Considered Options

- A use case that loads the other User and saves them too. Two Users' saves would race on the same username, and something would still need a lock.
- Refusing a username another identity has. Telegram lets a username move to someone else, so the backend must follow it.

## Consequences

- Saving one User can write to another User's Channel identity row. Nothing else in the users module does that.
- Each repository fake must keep the same rule, or unit tests stop matching the adapter.
