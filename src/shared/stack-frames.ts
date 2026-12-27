/** A place in the code as V8 writes it: a file with its full path, or a module of Node. */
const PLACE = String.raw`(?:file:///|node:|/|[A-Za-z]:[\\/]).*:\d+:\d+`;
/** A line for one frame. A function of V8 itself has no place. */
const FRAME = new RegExp(
  String.raw`^ {4}at (?:(?:async )?${PLACE}|.+ \((?:${PLACE}|<anonymous>|index \d+)\))$`,
);

/**
 * The frames of an error's stack, without the name and message above them, or `undefined` when the
 * stack may hold a line of a message too. A message can quote a value from a request, and a line of
 * it can look like a frame, so logs and crash reports take a stack only as this gives it.
 *
 * The stack must begin with a name and the error's message as it is now, since a stack keeps the
 * message it was written with. When the message was cut short after that, the rest of it is still
 * among the frames, so each line there must also look like a frame of V8, with a full path.
 */
export function stackFrames(error: object): string | undefined {
  const { message, stack } = error as { message?: unknown; stack?: unknown };
  if (typeof message !== 'string' || typeof stack !== 'string') return undefined;
  // Such as `TypeError` or `AggregateError [ECONNREFUSED]`.
  const [name] = /^[\w$]+(?: \[\w+\])?/.exec(stack) ?? [];
  if (name === undefined) return undefined;
  // Node writes the colon for some errors with no message too.
  const headers = message === '' ? [`${name}\n`, `${name}: \n`] : [`${name}: ${message}\n`];
  const header = headers.find((text) => stack.startsWith(text));
  if (header === undefined) return undefined;
  const frames = stack.slice(header.length);
  return frames.split('\n').every((line) => FRAME.test(line)) ? frames : undefined;
}
