/**
 * A known security problem's card (Whombat security-watch.md): its buttons send what they say, for exactly the findings
 * they are about, and a member only reads it. What the card says in each state is the shared view's
 * (`@whombat/client`, `securityCardView`).
 */
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SecurityCard } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { Providers } from '../../app/providers';
import { mockedServices } from '../../test/renderApp';
import { CARD_STATES } from './cardStates';
import { SecurityCardContainer } from './SecurityCard';

const CHAT = 'cnv_dm-dusty';

/** Draws the card in the app's providers, and what its presses sent. */
function draw(card: SecurityCard, member = false) {
  const inner = createWebFixtureFetch();
  const sent: { path: string; body: unknown }[] = [];
  const services = mockedServices(async (input, init) => {
    const req =
      input instanceof Request ? input : new Request(new URL(String(input), 'http://whombat.test'), init);
    const path = new URL(req.url).pathname.replace(/^\/api\/v1\/burrows\/[^/]+/, '');
    if (req.method !== 'POST' || !/^\/(security|conversations)\//.test(path)) return inner(req);
    sent.push({ path, body: await req.clone().json() });
    if (path === '/security/update')
      return Response.json({ conversationId: CHAT, threadRootId: 'msg_security' });
    return new Response(null, { status: 503 });
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <SecurityCardContainer
          burrow="burrow-hq"
          card={card}
          messageId="msg_security"
          conversationId={CHAT}
          inThread
          member={member}
        />
      ),
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(
    <Providers services={services}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return sent;
}

describe('a security card', () => {
  it('updates what Whombat can, and asks how for the rest', async () => {
    const user = userEvent.setup();
    const card = CARD_STATES['security-several'] as SecurityCard;
    const sent = draw(card);
    await user.click(await screen.findByRole('button', { name: 'Update 2 of 3' }));
    await waitFor(() =>
      expect(sent).toEqual([
        { path: '/security/update', body: { findingIds: ['sec_chromium', 'sec_spiceterm'] } },
      ]),
    );
    await user.click(screen.getByRole('button', { name: 'How do I update the rest?' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({
      path: `/conversations/${CHAT}/messages`,
      body: { text: expect.stringContaining('Linux kernel'), threadRootId: 'msg_security' },
    });
  });

  it('offers no update while its maker has none, and asks what to do until then', async () => {
    const user = userEvent.setup();
    const sent = draw(CARD_STATES['security-waiting'] as SecurityCard);
    await user.click(await screen.findByRole('button', { name: 'What can I do until then?' }));
    expect(screen.queryByRole('button', { name: 'Update now' })).toBeNull();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toMatchObject({ text: expect.stringContaining('flaresolverr on nas-01') });
  });

  it('ignores the one it is about', async () => {
    const user = userEvent.setup();
    const sent = draw(CARD_STATES.security as SecurityCard);
    await user.click(await screen.findByRole('button', { name: 'Ignore' }));
    await waitFor(() =>
      expect(sent).toEqual([{ path: '/security/sec_chromium/ignore', body: { ignored: true } }]),
    );
  });

  it('says how far behind it is and how many problems there are, and gives a member no buttons', async () => {
    draw(CARD_STATES.security as SecurityCard, true);
    expect(await screen.findByRole('img', { name: /152\.0\.7977\.82.*156\.0\.8078\.159.*4/ })).toBeTruthy();
    expect(screen.getByText('400+ known problems')).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
