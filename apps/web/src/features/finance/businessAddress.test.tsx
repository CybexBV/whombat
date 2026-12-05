/**
 * A business's addresses in Settings → Finance (Whombat finance.md): the form shows the first; clearing it saves the
 * business without it and keeps the others as they were. A Dutch one is asked as its postcode and house number and
 * the box looks up the rest; typed by hand, its spaces stay.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceAdministration, PostalAddress } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { formKindOf, newBusinessDraft, savedDraft } from './BusinessForm';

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
const EMPTY: PostalAddress = { street: null, postcode: null, city: null, country: 'NL' };

/** An input's value. */
const value = (el: HTMLElement) => (el as HTMLInputElement).value;

/** The form of the made-up holding with these addresses, and every change it sends. */
async function formWith(addresses: PostalAddress[]) {
  const services = fixtureServices({ finance: 'seeded' });
  const before = (await request(services, f.administrationsGet, { params: { administrationId: HOLD } }))
    .administration as FinanceAdministration;
  await request(services, f.administrationsUpdate, {
    params: { administrationId: HOLD },
    body: { expectedVersion: before.version, changes: { addresses } },
  });
  const sent: { changes: Partial<FinanceAdministration> }[] = [];
  const session = services.client.session;
  const call = session.call.bind(session);
  vi.spyOn(session, 'call').mockImplementation(async (ep, input, options) => {
    if (ep.id === f.administrationsUpdate.id) sent.push(input.body as never);
    return call(ep, input, options);
  });
  renderApp(`/settings?tab=finance&admin=${HOLD}`, services);
  return sent;
}

async function request<E extends Parameters<AppServices['client']['request']>[0]>(
  services: AppServices,
  ep: E,
  input: { params?: Record<string, string>; body?: unknown },
) {
  const result = await services.client.request(ep, {
    ...input,
    params: { burrow: BURROW, ...(input.params ?? {}) },
  } as never);
  if (result.status !== 'ok') throw new Error(`${ep.id}: ${result.status}`);
  return result.data as Record<string, unknown>;
}

describe('a business’s addresses', () => {
  it('keeps the other addresses when the first is cleared', async () => {
    const user = userEvent.setup({ delay: null });
    const sent = await formWith([FIRST, SECOND]);
    // The first address's fields come first; the others have their own rows below.
    for (const label of ['Postcode', 'House number'])
      await user.clear((await screen.findAllByLabelText(label))[0] as HTMLElement);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ changes: { addresses: [SECOND] } });
  });

  it('shows a Dutch address as its postcode and house number, and fills in the rest from them', async () => {
    const user = userEvent.setup({ delay: null });
    const sent = await formWith([FIRST]);
    expect(value(await screen.findByLabelText('Postcode'))).toBe('1234 AB');
    expect(value(screen.getByLabelText('House number'))).toBe('1');
    screen.getByText('Voorbeeldstraat 1, 1234 AB Utrecht');
    expect(screen.queryByLabelText('Street and number')).toBeNull();

    await user.clear(screen.getByLabelText('Postcode'));
    await user.type(screen.getByLabelText('Postcode'), '1011aa');
    await user.clear(screen.getByLabelText('House number'));
    await user.type(screen.getByLabelText('House number'), '10');
    await screen.findByText('Voorbeeldlaan 10, 1011 AA Amsterdam');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.changes.addresses).toEqual([
      { street: 'Voorbeeldlaan 10', postcode: '1011 AA', city: 'Amsterdam', country: 'NL' },
    ]);
  });

  it('says when the register has no address there, and lets the owner type it', async () => {
    const user = userEvent.setup({ delay: null });
    await formWith([FIRST]);
    await user.clear(await screen.findByLabelText('Postcode'));
    await user.type(screen.getByLabelText('Postcode'), '9999 ZZ');
    await screen.findByText('There’s no address with this postcode and house number.');
    await user.click(screen.getByRole('button', { name: 'Type the address yourself' }));
    expect(value(screen.getByLabelText('Street and number'))).toBe('');
    expect(value(screen.getByLabelText('Postcode'))).toBe('9999 ZZ');
    screen.getByRole('button', { name: 'Look it up by postcode' });
  });

  it('keeps the spaces typed in the street, the town and the note', async () => {
    const user = userEvent.setup({ delay: null });
    const sent = await formWith([FIRST]);
    await user.click(await screen.findByRole('button', { name: 'Type the address yourself' }));
    await user.clear(screen.getByLabelText('Street and number'));
    await user.type(screen.getByLabelText('Street and number'), ' Lange Voorbeeldlaan 3 ');
    await user.clear(screen.getByLabelText('City'));
    await user.type(screen.getByLabelText('City'), 'Den Haag');
    expect(value(screen.getByLabelText('Street and number'))).toBe(' Lange Voorbeeldlaan 3 ');
    expect(value(screen.getByLabelText('City'))).toBe('Den Haag');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    // Saved without the spaces around it.
    expect(sent[0]?.changes.addresses).toEqual([
      { street: 'Lange Voorbeeldlaan 3', postcode: '1234 AB', city: 'Den Haag', country: 'NL' },
    ]);
  });

  it('leaves out only the first address once it is empty, and one the business already had as it was', () => {
    const draft = (addresses: PostalAddress[]) => ({ ...newBusinessDraft('2026-12-02'), addresses });
    expect(savedDraft(draft([EMPTY, SECOND])).addresses).toEqual([SECOND]);
    expect(savedDraft(draft([EMPTY])).addresses).toEqual([]);
    expect(savedDraft(draft([FIRST, SECOND])).addresses).toEqual([FIRST, SECOND]);
    expect(savedDraft(draft([EMPTY, SECOND]), draft([EMPTY, SECOND])).addresses).toEqual([EMPTY, SECOND]);
  });

  it('saves text without the spaces around it, and leaves a field it didn’t change as it was', () => {
    const before = { ...newBusinessDraft('2026-12-02'), vatTaxNumber: ' kept ' };
    const after = { ...before, officialFilerNote: '  Our accountant files  ', registrationId: '   ' };
    const saved = savedDraft(after, before);
    expect(saved.officialFilerNote).toBe('Our accountant files');
    expect(saved.registrationId).toBeNull();
    expect(saved.vatTaxNumber).toBe(' kept ');
  });
});

describe('a new business', () => {
  it('needs only the legal name: the short name is the legal name without its legal form', async () => {
    const user = userEvent.setup({ delay: null });
    const services = fixtureServices({ finance: 'seeded' });
    const sent: Record<string, unknown>[] = [];
    const session = services.client.session;
    const call = session.call.bind(session);
    vi.spyOn(session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === f.administrationsCreate.id) sent.push(input.body as never);
      return call(ep, input, options);
    });
    renderApp('/settings?tab=finance&admin=new', services);
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    // Only what is missing is named: the books' first day is already there.
    screen.getByText('Fill in the legal name.');
    expect(sent).toHaveLength(0);
    await user.type(screen.getByLabelText('Legal name'), 'Voorbeeld Werk B.V.');
    expect((screen.getByLabelText('Short name') as HTMLInputElement).placeholder).toBe('Voorbeeld Werk');
    // A new business also says its legal form and how it files VAT.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Legal form' }), 'B.V.');
    const filing = within(screen.getByRole('group', { name: 'It files VAT returns' }));
    await user.click(filing.getByRole('button', { name: 'yes' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      legalName: 'Voorbeeld Werk B.V.',
      name: 'Voorbeeld Werk',
      formKind: 'bv',
      vatFiling: 'returns',
    });
  });
});

describe('formKindOf', () => {
  it('reads the kind from the legal form, so the owner chooses it once', () => {
    expect(formKindOf('B.V.')).toBe('bv');
    expect(formKindOf('N.V.')).toBe('bv');
    expect(formKindOf('BV')).toBe('bv');
    expect(formKindOf('Eenmanszaak')).toBe('eenmanszaak');
    expect(formKindOf('V.O.F.')).toBe('other');
    expect(formKindOf('Stichting')).toBe('other');
    expect(formKindOf(null)).toBeNull();
    expect(formKindOf('')).toBeNull();
  });
});
