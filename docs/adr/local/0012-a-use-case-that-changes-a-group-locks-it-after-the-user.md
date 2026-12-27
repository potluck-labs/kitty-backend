# A use case that changes a Group locks it, after the User

Some rules hold for a Group as a whole: at most 50 Members, and no two current Members with matching names. Two joins at once would each load the Group without the other's new Member, and together pass the limit or pick the same name. So every use case that changes a Group loads it with a method of the group repository that locks it, inside `allOrNothing`, and saves the Group it got from that. `lockByInviteCode` is the first such method. It takes a row lock on the Group's row in `groups`, held until the unit of work ends, as local ADR 0008 does for Users. A second request for the same Group waits there, then loads what the first one saved.

What the request named the Group by can change while it waits. So `lockByInviteCode` loads the Group again once it has the lock, and finds nothing if the Group has ended or the code was revoked in the meantime.

A use case that needs both locks takes the User's first, then the Group's. Joining does, because it also counts the Groups the User is in. If one use case took them the other way around, two requests could each hold the lock that the other one waits for. The User's lock stays the first lock of a unit of work, as local ADR 0008 says.

The lock is `FOR NO KEY UPDATE`, so it doesn't hold up a new row whose foreign key names the Group, such as a Transaction.

## Considered Options

- Leaving it to the unique index on Member names, and trying again when it refuses a row. It covers the names but not the limit, and the whole unit of work must run again.
- An advisory lock on the Group's id. It does the same, but the row is there to lock, and nothing else needs a second kind of lock.
- `SERIALIZABLE` transactions, turned down in local ADR 0008 for Users too, because every use case must retry.

## Consequences

- Requests that change one Group run one after the other. Reading a Group takes no lock, so it never waits.
- Making a Group locks only its maker, because no other request can see the new Group before it commits.
- Nothing stops a use case from saving a Group it loaded with `findById`, or from taking the locks in the wrong order. A use case that changes a Group needs an adapter test that runs it at the same time as another one.
