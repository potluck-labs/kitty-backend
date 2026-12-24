/** One version of the privacy notice a person accepts at sign-up. */
export interface PrivacyNotice {
  readonly version: number;
  readonly markdown: string;
}

/** The notice in force is the one with the highest version. */
export function currentNotice(notices: readonly PrivacyNotice[]): PrivacyNotice {
  const [first, ...rest] = notices;
  if (first === undefined) throw new Error('There is no privacy notice.');
  return rest.reduce(
    (current, notice) => (notice.version > current.version ? notice : current),
    first,
  );
}

/**
 * The notice version the User must accept before they act, or undefined when their latest
 * accepted version is the one in force.
 */
export function noticeToAccept(
  notices: readonly PrivacyNotice[],
  acceptedVersions: readonly number[],
): number | undefined {
  const current = currentNotice(notices).version;
  return Math.max(...acceptedVersions) === current ? undefined : current;
}

/** A person may accept only the notice in force, so an older or unknown version is outdated. */
export function isCurrentNotice(notices: readonly PrivacyNotice[], version: number): boolean {
  return currentNotice(notices).version === version;
}
