/** How long a Channel has to deliver a Notification before another pull gets it. */
const LEASE_MILLISECONDS = 5 * 60 * 1000;

/** When a lease made or renewed at `now` runs out. */
export function leaseEnd(now: Date): Date {
  return new Date(now.getTime() + LEASE_MILLISECONDS);
}
