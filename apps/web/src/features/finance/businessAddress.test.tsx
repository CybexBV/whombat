/**
 * A business's addresses in Settings → Finance (Whombat finance.md): the form shows the first; clearing it saves the
 * business without it and keeps the others as they were.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceAdministration, PostalAddress } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { savedDraft } from './BusinessForm';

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
    const user = userEvent.setup();
    const services = fixtureServices({ finance: 'seeded' });
    const before = (await request(services, f.administrationsGet, { params: { administrationId: HOLD } }))
      .administration as FinanceAdministration;
    await request(services, f.administrationsUpdate, {
      params: { administrationId: HOLD },
      body: { expectedVersion: before.version, changes: { addresses: [FIRST, SECOND] } },
    });
    const sent: unknown[] = [];
    const session = services.client.session;
    const call = session.call.bind(session);
    vi.spyOn(session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === f.administrationsUpdate.id) sent.push(input.body);
      return call(ep, input, options);
    });

    renderApp(`/settings?tab=finance&admin=${HOLD}`, services);
    for (const label of ['Street and number', 'Postcode', 'City'])
      await user.clear(await screen.findByLabelText(label));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ changes: { addresses: [SECOND] } });
  });

  it('leaves out only the first address once it is empty, and one the business already had as it was', () => {
    const draft = (addresses: PostalAddress[]) => ({ addresses }) as Parameters<typeof savedDraft>[0];
    expect(savedDraft(draft([EMPTY, SECOND])).addresses).toEqual([SECOND]);
    expect(savedDraft(draft([EMPTY])).addresses).toEqual([]);
    expect(savedDraft(draft([FIRST, SECOND])).addresses).toEqual([FIRST, SECOND]);
    expect(savedDraft(draft([EMPTY, SECOND]), draft([EMPTY, SECOND])).addresses).toEqual([EMPTY, SECOND]);
  });
});
