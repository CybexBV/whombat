/**
 * *Add the invoice* on a payment whose invoice is missing (Whombat finance.md, “Payment groups and rules”): the card
 * lists the documents already in Finance that could be it, asks which when two could be and never picks one itself;
 * an e-invoice goes up as an invoice in the payment's business and is followed in the same card, its booked item paid
 * only on the owner's press; a photo is typed as a receipt there. Facts (which call, which body, which marker), not
 * sentences.
 */
import { waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FinanceUploadOptions } from '@whombat/client/finance/react';
import type { BankPayItemChoice } from '@whombat/core';
import { FINANCE_PAYMENT_RULES_MINOR } from '@whombat/protocol/session';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { EN_FINANCE } from '../../i18n/en-finance';
import { pinMockDate } from '../../test/clock';
import { jsonAnswer, type RecordedCall } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';
import { openTodoFolds } from './todoTestKit';

pinMockDate();
beforeEach(() => openTodoFolds());

const sent = vi.hoisted(() => ({
  uploads: [] as { name: string; options: FinanceUploadOptions }[],
  /** The invoice's dossier as the box reads it now; null while intake hasn't made it. */
  dossier: null as null | { status: string },
}));

vi.mock('@whombat/client/finance/react', async (original) => {
  const actual = await original<typeof import('@whombat/client/finance/react')>();
  return {
    ...actual,
    useFinanceUpload: () => ({
      upload: async (source: { name: string }, options: FinanceUploadOptions) => {
        sent.uploads.push({ name: source.name, options });
        return { uploadId: 'fup_inv_1', documentId: 'fdc_inv_1', duplicate: false };
      },
    }),
    // The real hooks always run (their order stays), with what the box says of the invoice in their place.
    useFinanceDocument: (input: Parameters<typeof actual.useFinanceDocument>[0]) => {
      const read = actual.useFinanceDocument(null);
      return input
        ? { ...read, data: { document: null, sources: [], dossierIds: sent.dossier ? ['fds_inv_new'] : [] } }
        : read;
    },
    useFinanceDossier: (input: Parameters<typeof actual.useFinanceDossier>[0], options: unknown) => {
      const ours = input?.params.dossierId === 'fds_inv_new';
      const read = actual.useFinanceDossier(ours ? null : input, options as never);
      if (!ours || !sent.dossier) return read;
      return {
        ...read,
        data: {
          dossier: {
            id: 'fds_inv_new',
            status: sent.dossier.status,
            duplicateOf: null,
            fields: {
              supplier: { name: 'Voorbeeld Hosting B.V.' },
              invoiceNumber: 'VH-2026-0412',
              paymentReference: null,
              totalGross: 4_840,
              amountDue: null,
              currency: 'EUR',
            },
          },
        },
      };
    },
  };
});

afterEach(() => {
  sent.uploads.length = 0;
  sent.dossier = null;
});

const choice = (over: Partial<BankPayItemChoice>): BankPayItemChoice => ({
  itemRef: 'item:1',
  side: 'payable',
  counterpartyId: null,
  counterpartyName: 'Voorbeeld Hosting B.V.',
  invoiceNumber: null,
  dossierId: null,
  documentKind: 'purchase_invoice',
  documentDate: '2026-11-02',
  entryDate: '2026-11-02',
  dueDate: null,
  journalOpen: -4_840,
  open: -4_840,
  applied: 4_840,
  overpayment: 0,
  documentCount: 1,
  takenByDraft: null,
  lookReasons: [],
  readyNotes: [],
  ...over,
});

/** The fixture world with its payment rules, the payment's open items as `items` gives them, recording each change. */
function open(items: () => BankPayItemChoice[]) {
  const world = createWebFixtureFetch({ finance: 'seeded', financePaymentRules: true });
  const calls: RecordedCall[] = [];
  const payReads: URL[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const parsed = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = input instanceof Request ? input : new Request(parsed, init);
    const pay = parsed.pathname.match(/\/bank\/lines\/([^/]+)\/pay-items$/);
    if (req.method === 'GET' && pay) {
      payReads.push(parsed);
      const list = items();
      return jsonAnswer({
        bankLineId: pay[1],
        currency: 'EUR',
        currentDraft: null,
        items: list,
        total: list.length,
      });
    }
    if (req.method !== 'GET') {
      const text = await req.clone().text();
      calls.push({
        method: req.method,
        path: parsed.pathname.replace('/api/v1', ''),
        body: text ? JSON.parse(text) : undefined,
      });
      if (parsed.pathname.endsWith('/pay-item')) return jsonAnswer({}, 409);
    }
    return world(req);
  });
  const { services } = renderApp(
    '/finance/todo',
    mockedServices(fetch, { protocolMinor: FINANCE_PAYMENT_RULES_MINOR }),
  );
  // What `finance.changed` does on the box once the invoice changes: every Finance read is read again.
  const changed = () => services.queryClient.invalidateQueries();
  return { calls, payReads, changed };
}

/** Opens *Add the invoice* on the hosting payment whose invoice is missing. */
async function addInvoice(user: ReturnType<typeof userEvent.setup>) {
  const row = await waitFor(() => {
    const el = [...document.querySelectorAll<HTMLElement>('[data-todo-row]')].find((r) =>
      r.textContent?.includes('No invoice from Voorbeeld Hosting'),
    );
    if (!el) throw new Error('no asking row yet');
    return el;
  });
  await user.click(within(row).getByRole('button', { name: EN_FINANCE['fin.pr.addInvoice'] }));
  await waitFor(() => expect(document.querySelector('[data-receipt-file]')).not.toBeNull());
}

const fileInput = () => document.querySelector('[data-receipt-file]') as HTMLInputElement;

describe('Add the invoice on a payment', () => {
  it('lists what could be it first, asks which of two alike, and leaves out another supplier’s', async () => {
    const user = userEvent.setup();
    const { calls, payReads } = open(() => [
      choice({ itemRef: 'item:a', invoiceNumber: 'VH-1001' }),
      choice({ itemRef: 'item:b', invoiceNumber: 'VH-1002' }),
      choice({ itemRef: 'item:other', counterpartyName: 'Ander Bedrijf B.V.' }),
    ]);
    await addInvoice(user);
    await waitFor(() => expect(document.querySelectorAll('[data-receipt-pick]')).toHaveLength(2));
    // Any open item, not only receipts of the amount.
    expect(payReads.at(-1)?.searchParams.has('receipts')).toBe(false);
    const picks = [...document.querySelectorAll<HTMLElement>('[data-receipt-pick]')].map(
      (b) => b.dataset.receiptPick,
    );
    expect(picks).toEqual(['item:a', 'item:b']);
    expect(document.body.textContent).toContain(EN_FINANCE['fin.inv.which']);
    // Nothing is paired until the owner presses one.
    expect(calls.filter((c) => c.path.endsWith('/pay-item'))).toHaveLength(0);
    await user.click(document.querySelector('[data-receipt-pick="item:b"]') as HTMLElement);
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/pay-item'))).toHaveLength(1));
    expect(calls.find((c) => c.path.endsWith('/pay-item'))?.body).toMatchObject({ itemRef: 'item:b' });
  });

  it('sends an e-invoice as an invoice in the payment’s business and pays it only when the owner says so', async () => {
    const user = userEvent.setup();
    const own = choice({ itemRef: 'item:new', dossierId: 'fds_inv_new', invoiceNumber: 'VH-2026-0412' });
    const { calls, changed } = open(() => (sent.dossier?.status === 'booked' ? [own] : []));
    await addInvoice(user);
    expect(fileInput().accept).toContain('.xml');
    await user.upload(
      fileInput(),
      new File(['<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"/>'], 'factuur.xml', {
        type: 'application/xml',
      }),
    );
    await waitFor(() => expect(sent.uploads).toHaveLength(1));
    expect(sent.uploads[0]?.options.purpose).toBe('dossier');
    expect(sent.uploads[0]?.options.administrationId).toMatch(/^fad_/);
    // Followed in the same card while Whombat reads it: no receipt form to type.
    await waitFor(() =>
      expect(document.querySelector('[data-invoice-added]')?.getAttribute('data-invoice-added')).toBe(
        'reading',
      ),
    );
    expect(document.querySelector('#fin-rc-shop')).toBeNull();

    // Read, it waits for the owner's approval, with the way to it.
    sent.dossier = { status: 'needs_review' };
    await changed();
    await waitFor(() =>
      expect(document.querySelector('[data-invoice-added]')?.getAttribute('data-invoice-added')).toBe(
        'approve',
      ),
    );
    expect(document.querySelector('[data-invoice-read]')?.textContent).toContain('VH-2026-0412');
    const link = document.querySelector<HTMLAnchorElement>('[data-invoice-added] a[href*="fds_inv_new"]');
    expect(link?.href).toContain('payment=fbn_');
    expect(link?.href).toContain('admin=fad_');
    expect(sent.uploads).toHaveLength(1);

    // Booked: the payment's tap, and only on the owner's press.
    sent.dossier = { status: 'booked' };
    await changed();
    const pays = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-invoice-pays]');
      if (!el) throw new Error('no tap yet');
      return el;
    });
    expect(calls.filter((c) => c.path.endsWith('/pay-item'))).toHaveLength(0);
    await user.click(pays);
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/pay-item'))).toHaveLength(1));
    expect(calls.find((c) => c.path.endsWith('/pay-item'))?.body).toMatchObject({ itemRef: 'item:new' });
  });

  it('types a photo as a receipt in the same card, and refuses a file that is neither', async () => {
    const user = userEvent.setup({ applyAccept: false });
    open(() => []);
    await addInvoice(user);
    await user.upload(fileInput(), new File(['x'], 'notes.txt', { type: 'text/plain' }));
    await waitFor(() => expect(document.querySelector('[data-receipt-file-problem]')).not.toBeNull());
    expect(sent.uploads).toHaveLength(0);
    await user.upload(
      fileInput(),
      new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'bon.jpg', { type: 'image/jpeg' }),
    );
    await waitFor(() => expect(document.querySelector('#fin-rc-shop')).not.toBeNull());
    expect(document.querySelector('[data-invoice-added]')).toBeNull();
  });
});
