import { describe, expect, it } from 'vitest';
import { GetChat } from '../../src/groups/application/get-chat.js';
import type { Channel } from '../../src/shared/channel.js';
import { ChatNotLinked } from '../../src/shared/refusals.js';
import { InMemoryGroups } from '../support/fakes.js';

/** Reading a chat's Group over the fakes: Flat 3B, which is linked to the chat -1001. */
async function setUp() {
  const groups = new InMemoryGroups();
  await groups.add({
    id: 'flat',
    name: 'Flat 3B',
    ownerUserId: 'ben',
    personalUserId: null,
    inviteCode: 'flat-code',
    chatLinks: [{ channel: 'telegram', chatId: '-1001', title: 'The flat' }],
    members: [{ id: 'ben-in-flat', userId: 'ben', name: 'Ben', nameKey: 'ben' }],
  });
  const getChat = new GetChat(groups);
  return {
    groups,
    get: (chatId: string, channel: Channel = 'telegram') => getChat.execute({ channel, chatId }),
  };
}

describe('reading the Group linked to a chat', () => {
  it('gives its id and name', async () => {
    const { get } = await setUp();

    expect(await get('-1001')).toEqual({ id: 'flat', name: 'Flat 3B' });
  });

  it('refuses a chat with no link with ChatNotLinked', async () => {
    const { get } = await setUp();

    await expect(get('-1002')).rejects.toThrow(ChatNotLinked);
  });

  it('refuses a chat that is linked only in another Channel with ChatNotLinked', async () => {
    const { get } = await setUp();

    // Telegram is the only Channel yet.
    await expect(get('-1001', 'other' as Channel)).rejects.toThrow(ChatNotLinked);
  });

  it('refuses the chat of an ended Group with ChatNotLinked', async () => {
    const { get, groups } = await setUp();
    groups.end('flat');

    await expect(get('-1001')).rejects.toThrow(ChatNotLinked);
  });
});
