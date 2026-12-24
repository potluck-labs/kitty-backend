# A use case that changes a User locks them first

The user repository saves a User whole (ADR 0007), so a save writes back everything the use case loaded. Without a lock, two requests from one User would load the same User, and the second save would undo the first one's change. Two requests could also break a rule on what a User has, such as at most 20 Accounts. So every use case that changes a User loads them with `lockById`, inside `allOrNothing`, and saves the User it got from that. `lockById` takes a row lock on the User's row in `users`, held until the unit of work ends. A second request for the same User waits there, then loads what the first one saved. `save` can then write plain values, with no rule for each field on what may have changed since.

`KeepUsername` runs on every request with an actor, and almost always finds nothing to change. So it loads the User without the lock, stops if the username is the same, and only otherwise locks them, loads them again, and works from that.

A username is the one exception. Saving another User can clear it, and that takes the advisory lock on the username instead (local ADR 0004). So `save` still writes only the usernames that changed since the User was loaded.

The User's row lock is the first lock a unit of work takes, before the advisory lock on a username. A request that waits for it holds nothing that another request waits for, so it can't be part of a deadlock. The lock is `FOR NO KEY UPDATE`, so it doesn't hold up a new row whose foreign key names the User.

## Considered Options

- Comparing each field with what was loaded, and writing only what changed. It needs no lock, but every field needs its own rule, and it doesn't protect a rule on what the User has as a whole.
- A version number on `users` that a save checks. Nothing waits, but every use case must retry, and a request that did nothing wrong could fail.
- `SERIALIZABLE` transactions. The database finds every conflict, but every use case must retry here too.

## Consequences

- Requests that change one User run one after the other. Requests from different Users don't wait for each other here.
- Nothing stops a use case from saving a User it loaded with `findById`. A use case that changes a User needs an adapter test that runs it at the same time as another one.
- Sign-up takes no lock, because no other request can see the new User before it commits.
