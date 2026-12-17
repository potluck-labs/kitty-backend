/** An app a User talks to Kitty through. Telegram is the only Channel in the MVP (ADR 0001). */
export type Channel = 'telegram';

/** Each Channel's API key. The key a request carries tells the backend which Channel calls. */
export type ChannelApiKeys = Readonly<Record<Channel, string>>;
