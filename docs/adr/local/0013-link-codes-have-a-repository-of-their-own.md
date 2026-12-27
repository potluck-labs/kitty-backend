# Link codes have a repository of their own

ADR 0007 names Group as the aggregate root of the groups module, with one repository that saves it whole. A Link code belongs to one Group, so by that rule it would be part of the Group, as the Invite code is. But a Group has at most one Invite code that works, and its Members read it again and again. A Link code works for 1 hour and links one chat, and after that it only explains a refusal: `link_code_used` or `link_code_expired`. No read of a Group needs one.

So a Link code is a small object outside the Group aggregate, with its own `LinkCodeRepository`. It names its Group by id.

The rules that need both still hold, because each use case that changes a Link code holds its Group's lock (local ADR 0012) from before it reads the code until the unit of work ends. Issuing a code gets the lock with `lockById`, and linking a chat with `lockByLinkCode`. Both locks are in the group repository, so only one repository locks Groups.

## Considered Options

- Link codes inside the Group. The Group saves whole, with no second repository. But every load of a Group would read codes that only two use cases need, used and expired ones included.
- A lock on the Link code's own row. Issuing a code holds the Group and then cancels the older code, and linking would hold the code and then the Group. Two requests could each hold the lock that the other one waits for.

## Consequences

- A use case that changes a Link code loads the Group first, with a method that locks it, and only then reads the code. A code read before that can be used or cancelled in the meantime. Nothing in the code enforces this order, so such a use case needs an adapter test that runs it at the same time as another one.
- The database keeps the rule that a Group has at most one Link code that is neither used nor cancelled, with a unique index.
