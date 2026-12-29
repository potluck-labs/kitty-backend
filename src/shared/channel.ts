/** An app a User talks to Kitty through. Telegram is the only Channel in the MVP (ADR 0001). */
export type Channel = 'telegram';

/** Whether both are the same Channel. */
export function isSameChannel(a: Channel, b: Channel): boolean {
  // A string, because the lint rule sees that the only Channel always equals itself.
  const other: string = b;
  return a === other;
}

/** Each Channel's API key. The key a request carries tells the backend which Channel calls. */
export type ChannelApiKeys = Readonly<Record<Channel, string>>;
