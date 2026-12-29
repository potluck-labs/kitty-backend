/**
 * Compares two items by a text key, to sort them. It compares code units, which no locale changes,
 * so the order is the same everywhere.
 */
export function byKey<T>(keyOf: (item: T) => string): (a: T, b: T) => number {
  return (a, b) => {
    const [first, second] = [keyOf(a), keyOf(b)];
    if (first === second) return 0;
    return first < second ? -1 : 1;
  };
}
