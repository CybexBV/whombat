/**
 * A Finance question in the owner's Chat (Whombat finance.md, “The web app”): the card reads the question live from
 * To do by its key and draws it with To do's own card and answers, its documents open their original in place without
 * leaving Chat, and once To do no longer holds the question it says it is answered and keeps its documents. Facts
 * (which call, which body, which key, where the app is), not sentences.
 */
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceQuestionCard } from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import { FINANCE_QUESTION_CARD } from '../../app/financeFixtureAssistant';
import { DEFAULT_CHAT_ID } from '../../app/oneFixtures';
import { Providers } from '../../app/providers';
import { pinMockDate } from '../../test/clock';
import { recordingWorld } from '../../test/recordingWorld';
import { mockedServices } from '../../test/renderApp';
import { MessageCard } from '../cards/MessageCard';

pinMockDate();

const FIN = `/burrows/${burrow.slug}/finance`;
const HOLD = 'fad_fxholding';
const TRADE = 'fad_fxtrading';
const SAM = 'addressee:sam de vries|1234AB 12';
const BILLS = ['fds_fxhome1', 'fds_fxhome2', 'fds_fxhome3'];

/** The card on a message in Mara's Chat, in the seeded Finance world with its “Which business?” groups. */
function open(card: FinanceQuestionCard = FINANCE_QUESTION_CARD) {
  const { fetch, calls } = recordingWorld({ finance: 'seeded', financeGroups: true });
  const history = createMemoryHistory({ initialEntries: ['/chat'] });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <MessageCard
          burrow={burrow.slug}
          card={card}
          messageId="msg_question"
          conversationId={DEFAULT_CHAT_ID}
        />
      ),
    }),
    history,
    notFoundMode: 'root',
  });
  render(
    <Providers services={mockedServices(fetch)}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return {
    calls,
    groupCalls: () => calls.filter((c) => c.path === `${FIN}/dossiers/answer-group`),
    where: () => history.location.pathname,
  };
}

const cardIn = (state: string) =>
  waitFor(
    () => {
      const el = document.querySelector<HTMLElement>(
        `[data-card="finance_question"][data-question-state="${state}"]`,
      );
      if (!el) throw new Error(`no ${state} card yet`);
      return el;
    },
    { timeout: 5000 },
  );

const docsOf = (scope: ParentNode) =>
  [...scope.querySelectorAll<HTMLElement>('[data-question-doc]')].map((d) => d.dataset.questionDoc);

describe('A Finance question in Chat', () => {
  it('draws To do’s group card with its documents and To do’s own answers', async () => {
    open();
    const card = await cardIn('live');
    expect(card.dataset.questionEntry).toBe(`business_group:${SAM}`);
    const group = card.querySelector<HTMLElement>(`[data-business-group="${SAM}"]`);
    expect(group).not.toBeNull();
    // The group lists its documents itself; they aren't listed twice.
    expect(
      [...card.querySelectorAll<HTMLElement>('[data-group-item]')].map((i) => i.dataset.groupItem),
    ).toEqual(BILLS);
    expect(docsOf(card)).toEqual([]);
    expect(
      [...card.querySelectorAll<HTMLElement>('[data-group-business]')].map((b) => b.dataset.groupBusiness),
    ).toEqual([TRADE, HOLD]);
    expect(card.querySelector('[data-group-private]')).not.toBeNull();
  });

  it('saves a business as To do does, then says it is answered and keeps the documents', async () => {
    const user = userEvent.setup();
    const { groupCalls } = open();
    const card = await cardIn('live');
    await user.click(card.querySelector<HTMLElement>(`[data-group-business="${HOLD}"]`) as HTMLElement);
    await waitFor(() => expect(groupCalls()).toHaveLength(1));
    expect(groupCalls()[0]?.body).toEqual({
      by: 'addressee',
      key: SAM,
      answer: { to: 'business', administrationId: HOLD },
      dossiers: BILLS.map((id) => ({ id, version: 1 })),
    });
    const answered = await cardIn('answered');
    expect(answered.querySelector('[data-question-answered]')).not.toBeNull();
    await waitFor(() => expect(docsOf(answered)).toEqual(BILLS));
  });

  it('opens a document’s original in place, without leaving Chat', async () => {
    const user = userEvent.setup();
    const { where } = open();
    const card = await cardIn('live');
    const first = card.querySelector<HTMLElement>(`[data-group-item="${BILLS[0]}"] a`) as HTMLElement;
    await user.click(first);
    const peek = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(`[data-question-peek="${BILLS[0]}"]`);
      if (!el) throw new Error('not open yet');
      return el;
    });
    await waitFor(() => expect(peek.querySelector('[data-finance-original]')).not.toBeNull());
    expect(where()).toBe('/chat');
  });

  it('says a question To do no longer holds is answered, its documents still opening', async () => {
    const user = userEvent.setup();
    open({ ...FINANCE_QUESTION_CARD, entry: 'business_group:addressee:nobody|0000XX 1' });
    const card = await cardIn('answered');
    expect(card.querySelector('[data-question-answered]')).not.toBeNull();
    // No answers on an answered card.
    expect(card.querySelector('[data-group-business], [data-todo-action]')).toBeNull();
    await waitFor(() => expect(docsOf(card)).toEqual(BILLS));
    await user.click(
      card.querySelector<HTMLElement>(`[data-question-doc="${BILLS[2]}"] button`) as HTMLElement,
    );
    await waitFor(() => expect(document.querySelector(`[data-question-peek="${BILLS[2]}"]`)).not.toBeNull());
  });
});
