import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Message, MessagePage } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { createWebFixtureFetch, FIXTURE_BASE_URL } from '../../app/fixtureFetch';
import { DEFAULT_CHAT_ID } from '../../app/oneFixtures';
import { pinMockDate } from '../../test/clock';
import { mockedServices, renderApp } from '../../test/renderApp';

pinMockDate();

/** The agent's backups note in Chat (`chatChannelFixtures.ts`), here asking a question with quick replies. */
const QUESTION = 'msg_chat-backups';

/** The fixture world, with the backups note asking and `messages.ignore` answered. */
function worldWithQuestion() {
  const world = createWebFixtureFetch();
  const ignored: string[] = [];
  let message: Message | null = null;
  const asking = (m: Message): Message => ({ ...m, suggestions: ['Run it again', 'Leave it'], asks: true });
  const fetch: typeof globalThis.fetch = async (raw, init) => {
    const input = raw instanceof Request ? raw : new URL(String(raw), FIXTURE_BASE_URL).href;
    const req = new Request(input, init);
    const path = new URL(req.url).pathname;
    if (req.method === 'POST' && path.endsWith(`/messages/${QUESTION}/ignore`)) {
      ignored.push(QUESTION);
      const { asks: _asks, ...rest } = message as Message;
      return Response.json({ message: { ...rest, suggestions: [] } });
    }
    const res = await world(input, init);
    if (req.method === 'GET' && path.endsWith(`/messages/${QUESTION}/thread`)) {
      const thread = (await res.json()) as { root: Message };
      message = asking(thread.root);
      return Response.json({ ...thread, root: message });
    }
    if (req.method !== 'GET' || !path.endsWith(`/conversations/${DEFAULT_CHAT_ID}/messages`)) return res;
    const page = (await res.json()) as MessagePage;
    const messages = page.messages.map((m) => {
      if (m.id !== QUESTION) return m;
      message = asking(m);
      return message;
    });
    return Response.json({ ...page, messages });
  };
  return { fetch, ignored };
}

describe('The question card above the reply box', () => {
  it('holds the answers and Ignore, ignores the question once and goes', async () => {
    const { fetch, ignored } = worldWithQuestion();
    renderApp('/chat', mockedServices(fetch));
    await userEvent.setup().click(await screen.findByRole('link', { name: /^Last night’s backups ran/ }));
    const pane = await screen.findByRole('complementary', { name: 'Thread' });
    const card = await within(pane).findByRole('region', { name: /^Question from / });
    // The answers are on the card only, not under the message as well.
    expect(within(pane).getAllByRole('group', { name: 'Quick replies' })).toHaveLength(1);
    const replies = within(card).getByRole('group', { name: 'Quick replies' });
    expect(within(replies).getByRole('button', { name: 'Run it again' })).toBeTruthy();
    const ignore = within(replies).getByRole('button', { name: 'Ignore this question' });

    await userEvent.setup().click(ignore);
    await waitFor(() => expect(within(pane).queryByRole('region', { name: /^Question from / })).toBeNull());
    expect(ignored).toEqual([QUESTION]);
  });
});
