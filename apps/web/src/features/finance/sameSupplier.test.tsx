/**
 * The offer after one “Which business?” answer (Whombat finance.md): To do shows it where the answered row was and the
 * document's page where its question was, only when the box says others wait and knows the op, with the box's count;
 * *Yes* sends the box's offer back once (supplier, answer, the invoices it listed), asks again with the box's next
 * offer for what is left (saying the listed ones were answered when none was done, or that they changed since when it
 * offers them again), keeps the offer with the box's
 * reason when refused or with the plain failure line when it wasn't done, and *No* only closes it. *Private* for the
 * others is offered only with the versions the box showed, which its yes sends back. Facts (which call,
 * which count, which answer, which catalog line), not sentences.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { newId } from '@whombat/core';
import { burrow } from '@whombat/fixtures';
import { FINANCE_SAME_SUPPLIER_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { EN_FINANCE } from '../../i18n/en-finance';
import { EN_FINANCE_SAME_SUPPLIER } from '../../i18n/en-finance-same-supplier';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall, recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { withSame } from './SameSupplierOffer';

pinMockDate();

const FIN = `/burrows/${burrow.slug}/finance`;
const ids = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => `fds_fxsame${String(from + i).padStart(3, '0')}`);
/** The box's offer, but for the answer: each reply names the answer that was given. */
const OFFER = {
  counterpartyId: 'fcp_fxprint',
  name: 'Example Print B.V.',
  dossierIds: ids(11),
  waiting: 11,
};
/** The version of each offered invoice, which a box from minor 108 says and *Private*'s yes needs. */
const VERSIONS = OFFER.dossierIds.map((_, i) => 1 + (i % 3));
type Offer = typeof OFFER & { versions?: number[] };
type Done = { done: number; left: number; next?: Offer };
type Refused = { refused: string };
type Approval = { approval: true };

/** The answer a request to answer one gave: its business, or private. */
function answerOf(call: RecordedCall) {
  const body = call.body as { administrationId?: string };
  return call.path.endsWith('/route')
    ? { to: 'business', administrationId: body.administrationId }
    : { to: 'private' };
}

/**
 * The fixture world, with the box's offer added to an answer to “Which business?” (`offer: null` adds none) and the
 * yes answered as `done` says (a `next` offer carries the answer the first did).
 */
function open(
  url: string,
  {
    minor,
    offer = OFFER,
    done = [{ done: 11, left: 0 }],
  }: { minor?: number; offer?: Offer | null; done?: (Done | Refused | Approval)[] } = {},
) {
  const answers = [...done];
  let given: object | null = null;
  const { fetch, calls } = recordingWorld(
    { finance: 'seeded' },
    async (call: RecordedCall, res: Response) => {
      if (call.method !== 'POST') return res;
      if (call.path.endsWith('/same-supplier')) {
        const next = answers.shift() ?? { done: 0, left: 0 };
        if ('approval' in next)
          return jsonAnswer(
            {
              approvalRequired: true,
              approvalId: newId('approval'),
              approvalNumber: 1,
              eventId: newId('event'),
            },
            202,
          );
        if ('refused' in next)
          return jsonAnswer(
            {
              error: {
                code: 'conflict',
                message: 'Changed.',
                details: { code: 'not_ready', reason: next.refused },
              },
            },
            409,
          );
        return jsonAnswer(next.next ? { ...next, next: { ...next.next, answer: given } } : next);
      }
      const answered =
        call.path.endsWith('/route') ||
        (call.path.endsWith('/act') && (call.body as { action?: string })?.action === 'private');
      if (!answered || !offer) return res;
      given = answerOf(call);
      return jsonAnswer({ ...(await res.json()), sameSupplier: { ...offer, answer: given } });
    },
  );
  renderApp(url, mockedServices(fetch, minor === undefined ? {} : { protocolMinor: minor }));
  return { calls, yeses: () => calls.filter((c) => c.path.endsWith('/same-supplier')) };
}

const choice = () => screen.findByRole('region', { name: 'Questions for you' });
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
    // The offer as the box made it: the supplier, the answer and exactly the invoices it counted.
    expect(sent?.body).toEqual({
      counterpartyId: OFFER.counterpartyId,
      answer: { to: 'business', administrationId: business },
      dossierIds: OFFER.dossierIds,
    });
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

  it('shows nothing on a box from before the offer', async () => {
    const { calls } = open('/finance/todo', { minor: FINANCE_SAME_SUPPLIER_MINOR - 1 });
    await answered((await answerRow()).rowKey);
    expect(calls.some((c) => c.path.endsWith('/route'))).toBe(true);
    expect(offerEl()).toBeNull();
  });

  it('asks again for the rest when one yes answers fewer than wait', async () => {
    const rest = { ...OFFER, dossierIds: ids(5, 200), waiting: 5 };
    const { yeses } = open('/finance/todo', {
      offer: { ...OFFER, dossierIds: ids(200), waiting: 205 },
      done: [
        { done: 200, left: 5, next: rest },
        { done: 5, left: 0 },
      ],
    });
    const { user } = await answerRow();
    const first = await waitFor(() => {
      const el = offerEl();
      if (!el) throw new Error('no offer yet');
      return el;
    });
    await user.click(within(first).getByRole('button', { name: /200/ }));
    const again = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-same-done="200"]');
      if (!el) throw new Error('not asked again yet');
      return offerEl() as HTMLElement;
    });
    await user.click(within(again).getByRole('button', { name: /5/ }));
    await waitFor(() => expect(offerEl()).toBeNull());
    // The second yes answers only what the box's next offer listed.
    const lists = yeses().map((c) => (c.body as { dossierIds: string[] }).dossierIds);
    expect(lists.map((l) => l.length)).toEqual([200, 5]);
    expect(lists[1]).toEqual(rest.dossierIds);
  });

  it('says the listed ones were answered, never “done for 0”, and asks about one that arrived since', async () => {
    const late = { ...OFFER, dossierIds: ids(1, 300), waiting: 1 };
    const { yeses } = open('/finance/todo', {
      done: [
        { done: 0, left: 1, next: late },
        { done: 1, left: 0 },
      ],
    });
    const { user } = await answerRow();
    const first = await waitFor(() => {
      const el = offerEl();
      if (!el) throw new Error('no offer yet');
      return el;
    });
    await user.click(within(first).getByRole('button', { name: /11/ }));
    const line = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-same-done="0"]');
      if (!el) throw new Error('not asked again yet');
      return el;
    });
    expect(line.textContent).toBe(EN_FINANCE_SAME_SUPPLIER['fin.same.none']);
    const again = offerEl() as HTMLElement;
    const yes = again.querySelector<HTMLButtonElement>('[data-same-yes]') as HTMLButtonElement;
    expect(yes.dataset.sameYes).toBe('1');
    await user.click(yes);
    await waitFor(() => expect(offerEl()).toBeNull());
    expect(yeses().map((c) => (c.body as { dossierIds: string[] }).dossierIds)).toEqual([
      OFFER.dossierIds,
      late.dossierIds,
    ]);
  });

  it('says the listed ones changed since when the yes left them all and they are offered again', async () => {
    const changed = { ...OFFER, dossierIds: OFFER.dossierIds.slice(0, 2), waiting: 2 };
    open('/finance/todo', { done: [{ done: 0, left: 2, next: changed }] });
    const { user } = await answerRow();
    const first = await waitFor(() => {
      const el = offerEl();
      if (!el) throw new Error('no offer yet');
      return el;
    });
    await user.click(within(first).getByRole('button', { name: /11/ }));
    const line = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-same-done="0"]');
      if (!el) throw new Error('not asked again yet');
      return el;
    });
    expect(line.textContent).toBe(EN_FINANCE_SAME_SUPPLIER['fin.same.changed'].other);
    expect(
      (offerEl() as HTMLElement).querySelector<HTMLButtonElement>('[data-same-yes]')?.dataset.sameYes,
    ).toBe('2');
  });

  it('keeps the offer with the plain failure line when the yes wasn’t done', async () => {
    open('/finance/todo', { done: [{ approval: true }] });
    const { user } = await answerRow();
    const offer = await waitFor(() => {
      const el = offerEl();
      if (!el) throw new Error('no offer yet');
      return el;
    });
    await user.click(within(offer).getByRole('button', { name: /11/ }));
    const error = await waitFor(() => {
      const el = offer.querySelector<HTMLElement>('[data-same-error]');
      if (!el) throw new Error('no refusal yet');
      return el;
    });
    expect(error.textContent).toBe(EN_FINANCE['fin.err.failed']);
    expect(offerEl()).not.toBeNull();
  });

  it('says so and stays when the box refuses a yes to an invoice that changed since', async () => {
    const { yeses } = open('/finance/todo', { done: [{ refused: 'same_supplier_changed' }] });
    const { user } = await answerRow();
    const offer = await waitFor(() => {
      const el = offerEl();
      if (!el) throw new Error('no offer yet');
      return el;
    });
    await user.click(within(offer).getByRole('button', { name: /11/ }));
    await waitFor(() => expect(offer.querySelector('[data-same-error]')).not.toBeNull());
    expect(yeses()).toHaveLength(1);
    expect(offerEl()).not.toBeNull();
  });
});

describe('the document page’s offer', () => {
  it('asks where the question was after Private, and Yes calls the others private too', async () => {
    const user = userEvent.setup();
    const { yeses } = open('/finance/documents/fds_fxprint', { offer: { ...OFFER, versions: VERSIONS } });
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
    // At the versions the offer showed: one read again since stays as it is.
    expect(yeses().map((c) => c.body)).toEqual([
      {
        counterpartyId: OFFER.counterpartyId,
        answer: { to: 'private' },
        dossierIds: OFFER.dossierIds,
        versions: VERSIONS,
      },
    ]);
  });

  it('offers no Private for the others when the box doesn’t say which versions it showed', async () => {
    const user = userEvent.setup();
    const { calls, yeses } = open('/finance/documents/fds_fxprint');
    const ask = await waitFor(() => {
      const card = document.querySelector<HTMLElement>('[data-finance-ask]');
      if (!card) throw new Error('no question yet');
      return card;
    });
    await user.click(within(ask).getByRole('radio', { name: /Private, not for a business/ }));
    await user.click(within(ask).getByRole('button', { name: 'Choose' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/act'))).toBe(true));
    await waitFor(() => expect(document.querySelector('[data-finance-ask]')).toBeNull());
    expect(offerEl()).toBeNull();
    expect(yeses()).toHaveLength(0);
  });
});

describe('withSame', () => {
  it('puts the offer where the row was, or last once the list is shorter', () => {
    expect(withSame(['a', 'b', 'c'], 'x', 1)).toEqual(['a', 'x', 'b', 'c']);
    expect(withSame(['a'], 'x', 3)).toEqual(['a', 'x']);
    expect(withSame(['a'], null, 0)).toEqual(['a']);
  });
});
