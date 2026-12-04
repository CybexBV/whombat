/**
 * The offer after one “Which business?” answer (Whombat finance.md): To do shows it where the answered row was and the
 * document's page where its question was, only when the box says others wait and knows the op, with the box's count;
 * *Yes* sends the same answer once, asks again for what is left past the bound, and *No* only closes it. Facts (which
 * call, which count, which answer), not sentences.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { burrow } from '@whombat/fixtures';
import { FINANCE_SAME_SUPPLIER_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { withSame } from './SameSupplierOffer';

pinMockDate();

const FIN = `/burrows/${burrow.slug}/finance`;
const OFFER = { counterpartyId: 'fcp_fxprint', name: 'Example Print B.V.', waiting: 11 };

/**
 * The fixture world, with the box's offer added to an answer to “Which business?” (`offer: null` adds none) and the
 * yes answered as `done` says.
 */
function open(
  url: string,
  {
    minor,
    offer = OFFER,
    done = [{ done: 11, left: 0 }],
  }: { minor?: number; offer?: typeof OFFER | null; done?: { done: number; left: number }[] } = {},
) {
  const answers = [...done];
  const { fetch, calls } = recordingWorld(
    { finance: 'seeded' },
    async (call: RecordedCall, res: Response) => {
      if (call.method !== 'POST') return res;
      if (call.path.endsWith('/same-supplier')) return jsonAnswer(answers.shift() ?? { done: 0, left: 0 });
      const answered =
        call.path.endsWith('/route') ||
        (call.path.endsWith('/act') && (call.body as { action?: string })?.action === 'private');
      if (!answered || !offer) return res;
      return jsonAnswer({ ...(await res.json()), sameSupplier: offer });
    },
  );
  renderApp(url, mockedServices(fetch, minor === undefined ? {} : { protocolMinor: minor }));
  return { calls, yeses: () => calls.filter((c) => c.path.endsWith('/same-supplier')) };
}

const choice = () => screen.findByRole('region', { name: 'Your choice' });
const offerEl = () => document.querySelector<HTMLElement>('[data-same-supplier]');

/** Answers the first “Which business?” row in To do with its first business; that row's index and the dossier. */
async function answerRow() {
  const user = userEvent.setup();
  const region = await choice();
  const button = await waitFor(() => {
    const b = region.querySelector<HTMLButtonElement>('[data-todo-action="route"]');
    if (!b) throw new Error('no business question yet');
    return b;
  });
  const row = button.closest<HTMLElement>('[data-todo-row]') as HTMLElement;
  const index = [...region.querySelectorAll('[data-todo-row]')].indexOf(row);
  await user.click(button);
  return { user, region, index, business: button.dataset.business, rowKey: row.dataset.todoRow };
}

/** Waits until To do read the list again after the answer: the answered row is gone. */
const answered = (rowKey: string | undefined) =>
  waitFor(() => expect(document.querySelector(`[data-todo-row="${rowKey}"]`)).toBeNull());

describe('To do’s offer after a “Which business?” answer', () => {
  it('asks in the answered row’s place with the box’s count, and Yes sends the same answer once', async () => {
    const { calls, yeses } = open('/finance/todo');
    const { user, region, index, business } = await answerRow();
    const offer = await waitFor(() => {
      const el = offerEl();
      if (!el) throw new Error('no offer yet');
      return el;
    });
    expect(offer.dataset.sameSupplier).toBe(OFFER.counterpartyId);
    // Where the row was: the same place among the section's rows.
    expect([...region.querySelectorAll('[data-todo-row], [data-same-supplier]')].indexOf(offer)).toBe(index);
    const yes = within(offer).getByRole('button', { name: /11/ });
    expect(yes.dataset.sameYes).toBe('11');

    const route = calls.find((c) => c.path.endsWith('/route'));
    await user.click(yes);
    await waitFor(() => expect(offerEl()).toBeNull());
    expect(yeses()).toHaveLength(1);
    const [sent] = yeses();
    expect(sent?.path).toBe(`${FIN}/dossiers/${route?.path.split('/').at(-2)}/same-supplier`);
    expect(sent?.body).toEqual({ answer: { to: 'business', administrationId: business } });
  });

  it('No only closes it', async () => {
    const { yeses } = open('/finance/todo');
    const { user } = await answerRow();
    const offer = await waitFor(() => {
      const el = offerEl();
      if (!el) throw new Error('no offer yet');
      return el;
    });
    await user.click(within(offer).getByRole('button', { name: 'No' }));
    expect(offerEl()).toBeNull();
    expect(yeses()).toHaveLength(0);
  });

  it('shows nothing when no other invoice waits', async () => {
    const { calls } = open('/finance/todo', { offer: null });
    await answered((await answerRow()).rowKey);
    expect(calls.some((c) => c.path.endsWith('/route'))).toBe(true);
    expect(offerEl()).toBeNull();
  });

  it('shows nothing on a box from before the offer', async () => {
    const { calls } = open('/finance/todo', { minor: FINANCE_SAME_SUPPLIER_MINOR - 1 });
    await answered((await answerRow()).rowKey);
    expect(calls.some((c) => c.path.endsWith('/route'))).toBe(true);
    expect(offerEl()).toBeNull();
  });

  it('asks again for the rest when one yes answers fewer than wait', async () => {
    const { yeses } = open('/finance/todo', {
      offer: { ...OFFER, waiting: 205 },
      done: [
        { done: 200, left: 5 },
        { done: 5, left: 0 },
      ],
    });
    const { user } = await answerRow();
    const first = await waitFor(() => {
      const el = offerEl();
      if (!el) throw new Error('no offer yet');
      return el;
    });
    await user.click(within(first).getByRole('button', { name: /205/ }));
    const again = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-same-done="200"]');
      if (!el) throw new Error('not asked again yet');
      return offerEl() as HTMLElement;
    });
    await user.click(within(again).getByRole('button', { name: /5/ }));
    await waitFor(() => expect(offerEl()).toBeNull());
    expect(yeses()).toHaveLength(2);
  });
});

describe('the document page’s offer', () => {
  it('asks where the question was after Private, and Yes calls the others private too', async () => {
    const user = userEvent.setup();
    const { yeses } = open('/finance/documents/fds_fxprint');
    const ask = await waitFor(() => {
      const card = document.querySelector<HTMLElement>('[data-finance-ask]');
      if (!card) throw new Error('no question yet');
      return card;
    });
    await user.click(within(ask).getByRole('radio', { name: /Private, not for a business/ }));
    await user.click(within(ask).getByRole('button', { name: 'Choose' }));
    const offer = await waitFor(() => {
      const el = offerEl();
      if (!el) throw new Error('no offer yet');
      return el;
    });
    await user.click(within(offer).getByRole('button', { name: /11/ }));
    await waitFor(() => expect(offerEl()).toBeNull());
    expect(yeses().map((c) => c.body)).toEqual([{ answer: { to: 'private' } }]);
  });
});

describe('withSame', () => {
  it('puts the offer where the row was, or last once the list is shorter', () => {
    expect(withSame(['a', 'b', 'c'], 'x', 1)).toEqual(['a', 'x', 'b', 'c']);
    expect(withSame(['a'], 'x', 3)).toEqual(['a', 'x']);
    expect(withSame(['a'], null, 0)).toEqual(['a']);
  });
});
