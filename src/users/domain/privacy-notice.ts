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
