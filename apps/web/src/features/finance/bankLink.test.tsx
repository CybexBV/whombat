/**
 * The bank link on the web, against the fixture world (Whombat finance.md, “The bank link”): Settings → Finance shows
 * the link and each account it gives, with the disk warning and how to revoke; linking leads with Ponto's own steps
 * and sends the two fields; a refusal keeps the dialog open; To do and the Bank tab say what the link needs; closing a
 * month the link hasn't brought in yet asks first. An older box shows none of it.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@whombat/client';
import { api } from '@whombat/core/contracts';
import { FINANCE_BANK_LINK_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { AppServices } from '../../app/services';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { PONTO_NEW_INTEGRATION } from './bankLinkModel';

const f = api.finance;

type Save = { provider: string; clientId: string; clientSecret: string; linkId?: string };

/** Records each link saved; `refuse` turns it down with that Finance code, as the box would. */
function watchSaves(services: AppServices, refuse?: string): Save[] {
  const saved: Save[] = [];
  const request = services.client.request.bind(services.client);
  services.client.request = (async (at: unknown, call: { body?: Save }) => {
    if (at === f.bankLinkSave && call.body) {
      saved.push(call.body);
      if (refuse)
        throw new ApiError(422, 'bad_request', 'refused', null, 'finance.change', {}, { code: refuse });
    }
    return request(at as never, call as never);
  }) as typeof services.client.request;
  return saved;
}

/** The fixture box as one that speaks an older session minor. */
function withProtocolMinor(services: AppServices, minor: number): AppServices {
  const session = services.client.session;
  if (!session) return services;
  const origState = session.state.bind(session);
  let lastRaw: ReturnType<typeof origState> | null = null;
  let lastWrapped: ReturnType<typeof origState> | null = null;
  session.state = () => {
    const raw = origState();
    if (raw === lastRaw && lastWrapped) return lastWrapped;
    lastRaw = raw;
    lastWrapped =
      raw.status === 'open'
        ? { ...raw, info: { ...raw.info, protocol: { major: raw.info.protocol.major, minor } } }
        : raw;
    return lastWrapped;
  };
  return services;
}

describe('the bank link in Settings → Finance', () => {
  it('shows the link, each account it gives and how to revoke it, gives it a new secret for the same link, and removes it after saying what stays', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const saved = watchSaves(services);
    const user = userEvent.setup();
    renderApp('/settings?tab=finance', services);
    const link = await screen.findByRole('button', { name: /client ID …7f3a/ });
    expect(link.getAttribute('data-bank-link')).toBe('fbl_fxponto');
    const states = [...document.querySelectorAll('[data-bank-link-account]')].map((el) =>
      el.getAttribute('data-bank-link-account'),
    );
    expect(states).toEqual(['current', 'behind', 'not_in_books']);
    expect(document.querySelector('[data-bank-link-consent="ending"]')).toBeTruthy();
    // The fixture box can't tell whether its disk is encrypted, so it warns all the same.
    const disk = document.querySelector('[data-bank-link-disk]');
    expect(disk?.getAttribute('data-bank-link-disk')).toBe('unknown');
    expect(disk?.textContent).toContain('Integrations');
    // Ponto's own mark on the link's row.
    expect(link.querySelector('[data-mark]')?.getAttribute('data-mark')).toContain('ponto');

    await user.click(link);
    let dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'New secret' }));
    dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector('[data-bank-link-setup="secret"]')).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Client ID'), 'client-0001');
    await user.type(within(dialog).getByLabelText('Client secret'), 'secret-0002');
    await user.click(within(dialog).getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.linkId).toBe('fbl_fxponto');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(await screen.findByRole('button', { name: /client ID …0001/ }));
    dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Remove the link' }));
    expect(dialog.querySelector('[data-bank-link-remove-line]')?.textContent).toContain('Integrations');
    await user.click(dialog.querySelector('[data-bank-link-remove="confirm"]') as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-bank-link]')).toBeNull());
  });

  it('leads with Ponto’s steps, then sends the client ID and secret for a read-only link', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const saved = watchSaves(services);
    const user = userEvent.setup();
    renderApp('/settings?tab=finance', services);
    await user.click(await screen.findByRole('button', { name: /Link your bank/ }));
    const dialog = await screen.findByRole('dialog');
    const steps = within(dialog).getByRole('list');
    const id = within(dialog).getByLabelText('Client ID');
    // The steps come before the two fields.
    expect(steps.compareDocumentPosition(id) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(steps).getAllByRole('listitem')).toHaveLength(3);
    const setup = within(dialog).getByRole('link', { name: /Make the integration in Ponto/ });
    expect(setup.getAttribute('href')).toBe(PONTO_NEW_INTEGRATION);
    expect(setup.getAttribute('target')).toBe('_blank');
    expect((within(dialog).getByLabelText('Client secret') as HTMLInputElement).type).toBe('password');

    await user.type(id, ' client-0001 ');
    await user.type(within(dialog).getByLabelText('Client secret'), 'secret-0001');
    await user.click(within(dialog).getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(saved).toEqual([{ provider: 'ponto', clientId: 'client-0001', clientSecret: 'secret-0001' }]);
  });

  it('keeps the dialog open and says why when the integration may pay', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    watchSaves(services, 'bank_link_can_pay');
    const user = userEvent.setup();
    renderApp('/settings?tab=finance', services);
    await user.click(await screen.findByRole('button', { name: /Link your bank/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Client ID'), 'client-0001');
    await user.type(within(dialog).getByLabelText('Client secret'), 'secret-0001');
    await user.click(within(dialog).getByRole('button', { name: 'Link' }));
    expect((await within(dialog).findByRole('alert')).getAttribute('data-refusal')).toBe('bank_link_can_pay');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('isn’t offered by a box older than the bank link', async () => {
    renderApp(
      '/settings?tab=finance',
      withProtocolMinor(fixtureServices({ finance: 'seeded' }), FINANCE_BANK_LINK_MINOR - 1),
    );
    await screen.findByRole('heading', { name: 'Bank accounts' });
    expect(document.querySelector('[data-bank-link-settings]')).toBeNull();
  });
});

describe('what the link needs, in To do and the Bank tab', () => {
  it('puts the consent that ends and the account behind first in To do', async () => {
    renderApp('/finance/todo', fixtureServices({ finance: 'seeded' }));
    const section = await waitFor(() => {
      const el = document.querySelector('[data-todo-group="bank_link"]');
      if (!el) throw new Error('no bank link section yet');
      return el;
    });
    const actions = [...section.querySelectorAll('[data-bank-link-todo]')].map((el) =>
      el.getAttribute('data-bank-link-todo'),
    );
    expect(actions).toEqual(['ponto', 'import']);
    expect(section.textContent).toContain('NL02 RABO');
    // Each row wears the bank's chip, not a payment's.
    const chips = [...section.querySelectorAll('[data-bank-link-todo] > span:first-child')].map(
      (el) => el.textContent,
    );
    expect(chips).toEqual(['Bank', 'Bank']);
    // The link covers both businesses; the statement for Trading's account goes to Trading.
    const importLink = section.querySelector('[data-bank-link-todo="import"] a') as HTMLAnchorElement;
    expect(importLink.getAttribute('href')).toContain('admin=fad_fxtrading');
    // It comes before the other sections.
    const first = document.querySelector('[data-todo-group]');
    expect(first?.getAttribute('data-todo-group')).toBe('bank_link');
  });

  it('leaves it out on an older box', async () => {
    renderApp(
      '/finance/todo',
      withProtocolMinor(fixtureServices({ finance: 'seeded' }), FINANCE_BANK_LINK_MINOR - 1),
    );
    await screen.findAllByRole('heading', { level: 2 });
    expect(document.querySelector('[data-todo-group="bank_link"]')).toBeNull();
  });

  it('says on the Bank tab which account comes in by itself and which is behind', async () => {
    renderApp('/finance/bank', fixtureServices({ finance: 'seeded' }));
    await waitFor(() => expect(document.querySelectorAll('[data-bank-link-line]')).toHaveLength(2));
    const holding = document.querySelector(
      '[data-finance-bank-account="fbk_fxholding"] [data-bank-link-line]',
    );
    const trading = document.querySelector(
      '[data-finance-bank-account="fbk_fxtrading"] [data-bank-link-line]',
    );
    expect(holding?.getAttribute('data-bank-link-line')).toBe('current');
    expect(trading?.getAttribute('data-bank-link-line')).toBe('behind');
  });
});

describe('closing a month the bank link hasn’t brought in yet', () => {
  it('asks first, and closes it anyway only when the owner says so', async () => {
    const services = fixtureServices({ finance: 'seeded' });
    const closes: { evenIfLinkBehind?: boolean }[] = [];
    const request = services.client.request.bind(services.client);
    services.client.request = (async (at: unknown, call: { body?: { evenIfLinkBehind?: boolean } }) => {
      if (at === f.periodsClose) {
        closes.push(call.body ?? {});
        if (!call.body?.evenIfLinkBehind)
          throw new ApiError(
            409,
            'conflict',
            'behind',
            null,
            'finance.periodsClose',
            {},
            { code: 'bank_link_behind_month', through: '2026-11-20' },
          );
      }
      return request(at as never, call as never);
    }) as typeof services.client.request;
    const user = userEvent.setup();
    renderApp('/settings?tab=finance', services);
    await user.click(await screen.findByRole('button', { name: /For your accountant/ }));
    // Months' own Close button for the next month (“Close November”).
    const close = await waitFor(() => {
      const el = [...document.querySelectorAll('button')].find((b) =>
        /^Close \p{Lu}\p{Ll}+$/u.test(b.textContent ?? ''),
      );
      if (!el) throw new Error('no month to close yet');
      return el;
    });
    await user.click(close);
    const ask = await waitFor(() => {
      const el = document.querySelector('[data-close-link-behind]');
      if (!el) throw new Error('not asked yet');
      return el as HTMLElement;
    });
    expect(closes).toEqual([{}]);
    await user.click(within(ask).getByRole('button', { name: 'Close anyway' }));
    await waitFor(() => expect(closes).toHaveLength(2));
    expect(closes[1]).toEqual({ evenIfLinkBehind: true });
    await waitFor(() => expect(document.querySelector('[data-close-link-behind]')).toBeNull());
  });
});
