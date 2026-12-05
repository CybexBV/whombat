/**
 * Who a purchase is from when its text doesn't say (docs/architecture/finance.md, “Who it is from”): To do's row and the
 * document's page show the box's suggestion, from its payment or its mail, and one tap saves it as the owner's own name
 * through the field save; with no suggestion the row asks who it is from; a name the payment filled in is marked so on
 * the page; an older box's page shows none of it. Facts (which call, which name, which marks), not sentences.
 */
import { waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceDossierSummary, FinanceTodoItem, InvoiceFields } from '@whombat/core';
import { FINANCE_SUPPLIER_HINT_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { pinMockDate } from '../../test/clock';
import { recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { type TodoContext, todoRow } from './todoModel';

pinMockDate();

const ctx: TodoContext = {
  t: (key, values) => (values ? `${key} ${JSON.stringify(values)}` : key),
  dayShort: (d) => d,
  money: (c) => String(c),
  period: (p) => p,
  admins: [{ id: 'fad_hold', name: 'Holding', legalName: 'Voorbeeld Holding B.V.', baseCurrency: 'EUR' }],
  assistant: 'Dusty',
};

const dossier: FinanceDossierSummary = {
  id: 'fds_1',
  administrationId: 'fad_hold',
  kind: 'purchase_invoice',
  status: 'needs_review',
  counterpartyName: null,
  invoiceNumber: '26100042',
  issueDate: '2026-08-02',
  totalGross: 6050,
  currency: 'EUR',
  openQuestions: 1,
  openReason: 'check_fields',
} as FinanceDossierSummary;

const ask = (whoFrom?: FinanceTodoItem['whoFrom']): FinanceTodoItem => ({
  key: 'q',
  group: 'look',
  kind: 'question',
  administrationId: 'fad_hold',
  date: '2026-08-02',
  question: {
    id: 'fqs_1',
    dossierId: 'fds_1',
    administrationId: 'fad_hold',
    reason: 'check_fields',
    status: 'open',
    dossierVersion: 1,
    createdAt: '2026-08-02T09:00:00.000Z',
    answeredAt: null,
  },
  dossier,
  bankLine: null,
  proposal: null,
  difference: null,
  checksOk: false,
  suggestedAdministrationId: null,
  duplicateOf: null,
  related: null,
  ...(whoFrom ? { whoFrom } : {}),
});

const PAID = {
  name: 'Fibrelink B.V.',
  counterpartyId: null,
  from: 'payment' as const,
  payment: { bankLineId: 'fbn_1', day: '2026-08-09', amount: -6050, currency: 'EUR' },
  domain: null,
};

describe('To do’s row for a purchase without a supplier', () => {
  it('names the payment’s suggestion in its title and offers it in one tap', () => {
    const row = todoRow(ask({ hint: PAID, onlySupplier: true }), ctx);
    expect(row.title).toContain('fin.who.title');
    expect(row.title).toContain('26100042');
    expect(row.line).toContain('fin.who.paid');
    expect(row.line).toContain('6050');
    expect(row.actions.map((a) => a.kind)).toEqual(['use_supplier', 'open']);
    expect(row.actions[0]).toMatchObject({ dossierId: 'fds_1', name: 'Fibrelink B.V.' });
  });

  it('says where the mail came from for a suggestion from the mail', () => {
    const hint = {
      ...PAID,
      name: 'Fibrelink',
      from: 'mail' as const,
      payment: null,
      domain: 'fibrelink.example',
    };
    const row = todoRow(ask({ hint, onlySupplier: false }), ctx);
    expect(row.line).toContain('fin.who.mail');
    expect(row.line).toContain('fibrelink.example');
    expect(row.actions[0]).toMatchObject({ kind: 'use_supplier', name: 'Fibrelink' });
  });

  it('asks who it is from with no suggestion, and keeps the usual line when more is missing', () => {
    expect(todoRow(ask({ hint: null, onlySupplier: true }), ctx).line).toBe('fin.who.ask');
    expect(todoRow(ask({ hint: null, onlySupplier: false }), ctx).line).toBe('fin.q.check_fields');
    expect(todoRow(ask(), ctx).line).toBe('fin.q.check_fields');
  });
});

function open(url: string, protocolMinor?: number) {
  const { fetch, calls } = recordingWorld({ finance: 'seeded', financeSupplierHint: true });
  renderApp(url, mockedServices(fetch, protocolMinor === undefined ? {} : { protocolMinor }));
  return calls;
}

const savedName = (calls: { method: string; path: string; body: unknown }[], id: string) =>
  calls
    .filter((c) => c.method === 'PATCH' && c.path.endsWith(`/dossiers/${id}/fields`))
    .map((c) => (c.body as { fields: InvoiceFields }).fields.supplier.name);

describe('the suggestion in the app', () => {
  it('saves the payment’s name from To do in one tap', async () => {
    const user = userEvent.setup();
    const calls = open('/finance/todo');
    const yes = await waitFor(() => {
      const b = document.querySelector<HTMLButtonElement>('[data-todo-action="use_supplier"]');
      expect(b).toBeTruthy();
      return b as HTMLButtonElement;
    });
    await user.click(yes);
    await waitFor(() => expect(savedName(calls, 'fds_fxlogo_paid')).toEqual(['Fibrelink B.V.']));
  });

  it('offers it on the document’s page in one tap', async () => {
    const user = userEvent.setup();
    const calls = open('/finance/documents/fds_fxlogo_paid');
    const banner = await waitFor(() => {
      const b = document.querySelector('[data-supplier-hint="payment"]');
      expect(b).toBeTruthy();
      return b as HTMLElement;
    });
    await user.click(banner.querySelector('[data-use-supplier]') as HTMLButtonElement);
    await waitFor(() => expect(savedName(calls, 'fds_fxlogo_paid')).toEqual(['Fibrelink B.V.']));
  });

  it('shows nothing of it on an older box', async () => {
    open('/finance/documents/fds_fxlogo_mail', FINANCE_SUPPLIER_HINT_MINOR - 1);
    await waitFor(() => expect(document.querySelector('[data-finance-dossier]')).toBeTruthy());
    expect(document.querySelector('[data-supplier-hint]')).toBeNull();
  });

  it('marks a name the payment filled in', async () => {
    open('/finance/documents/fds_fxlogo_named');
    await waitFor(() => expect(document.querySelector('[data-source="payment"]')).toBeTruthy());
  });
});
