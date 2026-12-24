/**
 * Whether this is the name of a time zone, by the time zone data that `Intl` uses. A UTC offset
 * such as `+01:00` is not, because it doesn't follow summer time.
 */
export function isTimeZoneName(value: string): boolean {
  let resolved: string;
  try {
    resolved = new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone;
  } catch (error) {
    // `Intl` throws it for a time zone it doesn't know.
    if (error instanceof RangeError) return false;
    throw error;
  }
  // `Intl` takes offsets in several forms and resolves each to one that starts with its sign. No
  // name does: `Etc/GMT+1` is a name.
  return !/^[+-]/.test(resolved);
}
