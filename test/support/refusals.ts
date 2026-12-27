/** What the work was refused with. */
export function refusalOf(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => 'It was not refused.',
    (error: unknown) => error,
  );
}
