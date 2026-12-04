/**
 * A business recognised by its address (Settings → Finance → one business): on a box that knows it, the form has a
 * switch saved as `matchByAddress` and lets the owner add, change and remove the business's other addresses; the first
 * address stays as the form always handled it. An older box gets neither, and never the field.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceAdministration, PostalAddress } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_ADDRESS_MATCH_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { newBusinessDraft, savedDraft } from './BusinessForm';

const f = api.finance;
const BURROW = 'burrow-hq';
const HOLD = 'fad_fxholding';

pinMockDate();

const FIRST: PostalAddress = {
  street: 'Voorbeeldstraat 1',
  postcode: '1234 AB',
  city: 'Utrecht',
  country: 'NL',
};
const SECOND: PostalAddress = {
  street: 'Voorbeeldlaan 10',
  postcode: '1011 AA',
  city: 'Amsterdam',
  country: 'NL',
};
const THIRD: PostalAddress = {
  street: 'Voorbeeldweg 5',
  postcode: '3511 AB',
  city: 'Utrecht',
  country: 'NL',
};
const EMPTY: PostalAddress = { street: null, postcode: null, city: null, country: 'NL' };

/** The box as `useSessionProtocol()` sees it, at this minor. */
function atMinor(services: AppServices, minor: number): AppServices {
  const session = services.client.session;
  if (!session) return services;
  const state = session.state.bind(session);
  let raw: ReturnType<typeof state> | null = null;
  let wrapped: ReturnType<typeof state> | null = null;
  session.state = () => {
    const now = state();
    if (now === raw && wrapped) return wrapped;
    raw = now;
    wrapped =
      now.status === 'open'
        ? { ...now, info: { ...now.info, protocol: { major: now.info.protocol.major, minor } } }
        : now;
    return wrapped;
  };
  return services;
}

/** The made-up holding's form with these addresses, on a box at this minor, and every change it sends. */
async function formWith(addresses: PostalAddress[], minor = FINANCE_ADDRESS_MATCH_MINOR) {
  const services = fixtureServices({ finance: 'seeded' });
  const got = await services.client.request(f.administrationsGet, {
    params: { burrow: BURROW, administrationId: HOLD },
  } as never);
  if (got.status !== 'ok') throw new Error(got.status);
  const before = (got.data as { administration: FinanceAdministration }).administration;
  await services.client.request(f.administrationsUpdate, {
    params: { burrow: BURROW, administrationId: HOLD },
    body: { expectedVersion: before.version, changes: { addresses } },
  } as never);
  const sent: { changes: Partial<FinanceAdministration> }[] = [];
  const session = services.client.session;
  const call = session.call.bind(session);
  vi.spyOn(session, 'call').mockImplementation(async (ep, input, options) => {
    if (ep.id === f.administrationsUpdate.id) sent.push(input.body as never);
    return call(ep, input, options);
  });
  renderApp(`/settings?tab=finance&admin=${HOLD}`, atMinor(services, minor));
  await screen.findByLabelText('Legal name');
  return sent;
}

const save = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('button', { name: 'Save' }));

/** The other addresses' rows. */
const others = () =>
  within(screen.getByRole('group', { name: 'Other addresses' }))
    .queryAllByRole('group')
    .map((g) => within(g));

describe('recognise a business by its address', () => {
  it('isn’t offered by an older box, and the field is never sent to one', async () => {
    const user = userEvent.setup();
    const sent = await formWith([FIRST, SECOND], FINANCE_ADDRESS_MATCH_MINOR - 1);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Other addresses' })).toBeNull();
    await user.type(screen.getByLabelText('Short name'), 'x');
    await save(user);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.changes).not.toHaveProperty('matchByAddress');
    expect(sent[0]?.changes).not.toHaveProperty('addresses');
  });

  it('saves the switch as matchByAddress', async () => {
    const user = userEvent.setup();
    const sent = await formWith([FIRST]);
    const toggle = screen.getByRole('switch', { name: 'Recognise invoices by address' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    // The help line names the business.
    expect(screen.getByText(/Voorbeeld Holding/, { selector: '[id$="-hint"]' })).toBeTruthy();
    await user.click(toggle);
    await save(user);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.changes).toEqual({ matchByAddress: true });
  });

  it('adds, changes and removes other addresses, leaving the first as it was', async () => {
    const user = userEvent.setup();
    const sent = await formWith([FIRST, SECOND, THIRD]);
    expect(others()).toHaveLength(2);

    // Remove the second, change the third.
    const [second, third] = others();
    await user.click(second?.getByRole('button', { name: 'Remove' }) as HTMLElement);
    expect(others()).toHaveLength(1);
    expect((third?.getByLabelText('City') as HTMLInputElement | undefined)?.value).toBe('Utrecht');
    const city = others()[0]?.getByLabelText('City') as HTMLElement;
    await user.clear(city);
    await user.type(city, ' De Bilt ');

    // Add one, typed with spaces around it.
    await user.click(screen.getByRole('button', { name: 'Add an address' }));
    const added = others()[1];
    await user.type(added?.getByLabelText('Street and number') as HTMLElement, 'Voorbeeldplein  2');
    await user.type(added?.getByLabelText('Postcode') as HTMLElement, '1012 AB');
    await user.type(added?.getByLabelText('City') as HTMLElement, 'Amsterdam');

    await save(user);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.changes.addresses).toEqual([
      FIRST,
      { ...THIRD, city: 'De Bilt' },
      { street: 'Voorbeeldplein 2', postcode: '1012 AB', city: 'Amsterdam', country: 'NL' },
    ]);
  });

  it('offers no more than five addresses in all', async () => {
    const user = userEvent.setup();
    await formWith([FIRST, SECOND, THIRD]);
    await user.click(screen.getByRole('button', { name: 'Add an address' }));
    expect(others()).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: 'Add an address' }));
    expect(others()).toHaveLength(4);
    expect(screen.queryByRole('button', { name: 'Add an address' })).toBeNull();
  });

  it('drops an other address left empty', async () => {
    const user = userEvent.setup();
    const sent = await formWith([FIRST, SECOND]);
    await user.click(screen.getByRole('button', { name: 'Add an address' }));
    await user.click(screen.getByRole('switch', { name: 'Recognise invoices by address' }));
    await save(user);
    await waitFor(() => expect(sent).toHaveLength(1));
    // Nothing but the switch changed: the empty row isn't an address.
    expect(sent[0]?.changes).toEqual({ matchByAddress: true });

    const draft = (addresses: PostalAddress[]) => ({ ...newBusinessDraft('2026-12-03'), addresses });
    expect(savedDraft(draft([FIRST, EMPTY, SECOND])).addresses).toEqual([FIRST, SECOND]);
    expect(savedDraft(draft([FIRST, { ...EMPTY, street: '  ' }])).addresses).toEqual([FIRST]);
    // One the business already had stays as it was.
    expect(savedDraft(draft([FIRST, EMPTY]), draft([FIRST, EMPTY])).addresses).toEqual([FIRST, EMPTY]);
  });
});
