/**
 * Adding a mailbox in Settings → Finance (Whombat finance.md, "Mail intake"): all received mail (suggested) and the
 * inbox come first in the person's words, with a line saying Whombat keeps only invoices from them; ticking several folders saves one source per folder with the same businesses, day and
 * switch, in the order shown; a folder already read on that mailbox shows ticked and can't be picked, so adding never
 * changes a source there is; a refusal keeps the dialog open and the folders saved before it stay.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@whombat/client';
import { api } from '@whombat/core/contracts';
import { MAIL_FOLDER_INBOX, MAIL_FOLDER_RECEIVED } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import type { AppServices } from '../../app/services';
import { pinMockDate } from '../../test/clock';
import { fixtureServices, renderApp } from '../../test/renderApp';

const f = api.finance;
const BURROW = 'burrow-hq';
const HOLD = 'fad_fxholding';
const MAILBOX = 'con_mara';

pinMockDate();

type Upsert = { connectionId: string; folderId: string; administrationIds: string[]; activeFrom: string };

/** Records each mail source saved; `refuse` turns one folder's save down as the box would. */
function watchUpserts(services: AppServices, refuse?: string): Upsert[] {
  const saved: Upsert[] = [];
  const request = services.client.request.bind(services.client);
  services.client.request = (async (at: unknown, call: { body?: Upsert }) => {
    if (at === f.mailSourcesUpsert && call.body) {
      if (call.body.folderId === refuse)
        throw new ApiError(503, 'unavailable', 'try later', null, 'finance.change', {}, {});
      saved.push(call.body);
    }
    return request(at as never, call as never);
  }) as typeof services.client.request;
  return saved;
}

/** Settings → Finance with an Invoices source on Mara's Google mailbox, and the add dialog open on that mailbox. */
async function openAdd(services: AppServices) {
  const user = userEvent.setup();
  const made = await services.client.request(f.mailSourcesUpsert, {
    params: { burrow: BURROW },
    body: {
      connectionId: MAILBOX,
      folderId: 'Label_invoices',
      folderName: 'Invoices',
      administrationIds: [HOLD],
      activeFrom: '2027-01-01',
      enabled: true,
    },
  } as never);
  expect(made.status).toBe('ok');
  renderApp('/settings?tab=finance', services);
  await user.click(await screen.findByRole('button', { name: 'Add a mailbox' }));
  const dialog = await screen.findByRole('dialog');
  await user.selectOptions(within(dialog).getByLabelText('Mailbox'), MAILBOX);
  await within(dialog).findByRole('checkbox', { name: 'Inbox' });
  return { user, dialog };
}

describe('adding a mailbox', () => {
  it('saves one source per folder ticked, and keeps a folder already read out of it', async () => {
    const services = fixtureServices({ finance: 'seeded', connectors: 'connected' });
    const { user, dialog } = await openAdd(services);
    const saved = watchUpserts(services);
    const folders = [...dialog.querySelectorAll('[data-mail-folder]')].map((el) =>
      el.getAttribute('data-mail-folder'),
    );
    expect(folders.slice(0, 2)).toEqual([MAIL_FOLDER_RECEIVED, MAIL_FOLDER_INBOX]);
    expect(
      within(dialog).getByRole('checkbox', { name: 'All received mail (inbox and archive) suggested' }),
    ).toBeTruthy();
    expect(within(dialog).getByText(/keeps only what looks like an invoice/)).toBeTruthy();

    const invoices = within(dialog).getByRole('checkbox', {
      name: 'Invoices Already read',
    }) as HTMLInputElement;
    expect(invoices.checked).toBe(true);
    expect(invoices.disabled).toBe(true);

    await user.click(within(dialog).getByRole('checkbox', { name: 'Receipts' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Inbox' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(saved.map((b) => b.folderId)).toEqual([MAIL_FOLDER_INBOX, 'Label_receipts']);
    for (const b of saved) {
      expect(b.connectionId).toBe(MAILBOX);
      expect(b).not.toHaveProperty('id');
      expect(b.administrationIds).toEqual(saved[0]?.administrationIds);
      expect(b.activeFrom).toBe(saved[0]?.activeFrom);
    }
  });

  it('keeps the dialog open on a refusal, with the folders saved before it read already', async () => {
    const services = fixtureServices({ finance: 'seeded', connectors: 'connected' });
    const { user, dialog } = await openAdd(services);
    const saved = watchUpserts(services, 'Label_receipts');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Inbox' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Receipts' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(saved.map((b) => b.folderId)).toEqual([MAIL_FOLDER_INBOX]);
    const inbox = within(dialog).getByRole('checkbox', { name: 'Inbox Already read' }) as HTMLInputElement;
    expect(inbox.disabled).toBe(true);
  });
});
