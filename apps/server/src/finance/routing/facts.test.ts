import type { InvoiceFields, InvoiceParty, JsonObject } from '@whombat/core';
import { emptyInvoiceFields, type RoutingAdministration } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { dossierKindFor, routeFor, routingPool, sourceHints, vatIdTimeline } from './facts';

const HOLDING: RoutingAdministration = {
  id: 'fad_holding00001',
  legalName: 'Voorbeeld Holding B.V.',
  formerNames: [],
  tradeNames: ['Voorbeeld Studio'],
  vatId: 'NL000099998B57',
  registrationId: '00099998',
  addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
};

const TRADING: RoutingAdministration = {
  id: 'fad_trading00001',
  legalName: 'Example Trading B.V.',
  formerNames: [],
  tradeNames: [],
  vatId: 'NL000099981B01',
  registrationId: '00099981',
  addresses: [{ street: 'Handelsweg 5', postcode: '5678 CD', city: 'Amsterdam', country: 'NL' }],
};

const ADMINS = [HOLDING, TRADING];

const party = (overrides: Partial<InvoiceParty> = {}): InvoiceParty => ({
  name: null,
  vatId: null,
  registrationId: null,
  address: null,
  iban: null,
  email: null,
  ...overrides,
});

const SUPPLIER = party({ name: 'Acme Supplies B.V.', vatId: 'NL000099995B12' });

function invoice(
  supplier: Partial<InvoiceParty>,
  buyer: Partial<InvoiceParty>,
  credit = false,
): InvoiceFields {
  return {
    ...emptyInvoiceFields(),
    documentType: credit ? 'credit_note' : 'invoice',
    invoiceNumber: 'INV-1',
    issueDate: '2026-12-01',
    supplier: party(supplier),
    buyer: party(buyer),
  };
}

type Source = { source: string; sourceRef: JsonObject };
const mail = (adminIds?: string[]): Source => ({ source: 'mail', sourceRef: adminIds ? { adminIds } : {} });
const upload = (administrationId?: string): Source => ({
  source: 'upload',
  sourceRef: administrationId ? { purpose: 'dossier', administrationId } : { purpose: 'dossier' },
});

describe('source hints', () => {
  it('lets a mail source restrict where its documents go, and an upload lift that', () => {
    expect(sourceHints([mail([HOLDING.id])])).toEqual({ allowed: [HOLDING.id], preferred: [HOLDING.id] });
    expect(sourceHints([mail([HOLDING.id, TRADING.id])])).toEqual({
      allowed: [HOLDING.id, TRADING.id],
      preferred: [],
    });
    expect(sourceHints([mail()]).allowed).toBeNull();
    expect(sourceHints([mail([HOLDING.id]), upload(TRADING.id)])).toEqual({
      allowed: null,
      preferred: [HOLDING.id, TRADING.id],
    });
    expect(sourceHints([])).toEqual({ allowed: null, preferred: [] });
  });

  it('falls back on every administration when the allowed ones are gone', () => {
    expect(routingPool(ADMINS, { allowed: [TRADING.id], preferred: [] }).map((a) => a.id)).toEqual([
      TRADING.id,
    ]);
    expect(routingPool(ADMINS, { allowed: ['fad_gone0000001'], preferred: [] })).toHaveLength(2);
  });
});

describe('routing', () => {
  it('assigns by the buyer’s VAT id on a purchase, within what the mail source allows', () => {
    const fields = invoice(SUPPLIER, { name: 'Voorbeeld Holding B.V.', vatId: HOLDING.vatId });
    const routing = routeFor('purchase_invoice', fields, ADMINS, { allowed: null, preferred: [] });
    expect(routing).toMatchObject({ decision: 'assigned', candidates: [HOLDING.id], rule: 'buyer_vat_id' });
    const elsewhere = routeFor('purchase_invoice', fields, ADMINS, { allowed: [TRADING.id], preferred: [] });
    expect(elsewhere.decision).toBe('ask');
  });

  it('never counts the supplier block’s VAT id for the buyer', () => {
    const fields = invoice({ name: 'Acme Supplies B.V.', vatId: TRADING.vatId }, { name: 'Somebody' });
    const routing = routeFor('purchase_invoice', fields, ADMINS, { allowed: null, preferred: [] });
    expect(routing.decision).toBe('ask');
  });

  it('lists the administration it was uploaded in first when it asks', () => {
    const fields = invoice(SUPPLIER, {});
    const routing = routeFor('purchase_invoice', fields, ADMINS, { allowed: null, preferred: [TRADING.id] });
    expect(routing.decision).toBe('ask');
    expect(routing.candidates[0]).toBe(TRADING.id);
  });
});

describe('kind', () => {
  const none = { allowed: null, preferred: [] };

  it('is a purchase unless the seller is one of the owner’s businesses', () => {
    expect(dossierKindFor(invoice(SUPPLIER, { vatId: HOLDING.vatId }), ADMINS, none)).toBe(
      'purchase_invoice',
    );
    expect(dossierKindFor(invoice(SUPPLIER, {}), ADMINS, none)).toBe('purchase_invoice');
    expect(dossierKindFor(invoice(SUPPLIER, {}, true), ADMINS, none)).toBe('purchase_credit_note');
    expect(
      dossierKindFor(
        invoice({ name: 'Example Trading B.V.', vatId: TRADING.vatId }, { name: 'A Client' }),
        ADMINS,
        none,
      ),
    ).toBe('sales_invoice');
    expect(dossierKindFor(invoice({ vatId: TRADING.vatId }, { name: 'A Client' }, true), ADMINS, none)).toBe(
      'sales_credit_note',
    );
  });

  it('takes the side from where it was uploaded when one business bills another', () => {
    const fields = invoice({ vatId: TRADING.vatId }, { vatId: HOLDING.vatId });
    expect(dossierKindFor(fields, ADMINS, none)).toBe('purchase_invoice');
    expect(dossierKindFor(fields, ADMINS, { allowed: null, preferred: [TRADING.id] })).toBe('sales_invoice');
    expect(dossierKindFor(fields, ADMINS, { allowed: null, preferred: [HOLDING.id] })).toBe(
      'purchase_invoice',
    );
  });

  it('keeps receipts and unknown documents as they are', () => {
    expect(dossierKindFor({ ...emptyInvoiceFields(), documentType: 'receipt' }, ADMINS, none)).toBe(
      'receipt',
    );
    expect(dossierKindFor(emptyInvoiceFields(), ADMINS, none)).toBe('other');
  });
});

describe('a business that changed its VAT id', () => {
  const OLD = 'NL000099970B01';
  // Holding's VAT id was OLD until 1 December 2026.
  const changed = [{ ...HOLDING, earlierVatIds: [{ vatId: OLD, until: '2026-12-01' }] }, TRADING];
  const buyerOnly = (vatId: string, issueDate: string): InvoiceFields => ({
    ...invoice(SUPPLIER, { vatId }),
    issueDate,
  });

  it('is found by its earlier VAT id on an invoice dated before the change', () => {
    const routing = routeFor('purchase_invoice', buyerOnly(OLD, '2026-11-20'), changed, sourceHints([]));
    expect(routing).toMatchObject({ decision: 'assigned', rule: 'buyer_vat_id', candidates: [HOLDING.id] });
    expect(dossierKindFor(buyerOnly(OLD, '2026-11-20'), changed, sourceHints([]))).toBe('purchase_invoice');
  });

  it('is found by its VAT id of now from the day of the change', () => {
    expect(
      routeFor(
        'purchase_invoice',
        buyerOnly(HOLDING.vatId as string, '2026-12-01'),
        changed,
        sourceHints([]),
      ),
    ).toMatchObject({ decision: 'assigned', candidates: [HOLDING.id] });
    expect(
      routeFor('purchase_invoice', buyerOnly(OLD, '2026-12-02'), changed, sourceHints([])),
    ).toMatchObject({
      decision: 'ask',
    });
  });
});

describe('a VAT id history read by its days', () => {
  const [V1, V2, V3] = ['NL000099950B01', 'NL000099951B01', 'NL000099952B01'];

  it('follows changes saved in the order of their days', () => {
    expect(
      vatIdTimeline([
        { version: 2, effectiveFrom: '2026-03-01', from: V1, to: V2 },
        { version: 3, effectiveFrom: '2026-09-01', from: V2, to: V3 },
      ]),
    ).toEqual([
      { vatId: V1, until: '2026-03-01' },
      { vatId: V2, until: '2026-09-01' },
    ]);
  });

  it('lets a change dated back win from its day, and keeps the first VAT id before every change', () => {
    // Saved on 1 November with that day, then corrected: V3 since 1 June.
    const timeline = vatIdTimeline([
      { version: 3, effectiveFrom: '2026-06-01', from: V2, to: V3 },
      { version: 2, effectiveFrom: '2026-11-01', from: V1, to: V2 },
    ]);
    expect(timeline).toEqual([
      { vatId: V1, until: '2026-06-01' },
      { vatId: V3, until: '2026-11-01' },
    ]);
    const dated = [{ ...HOLDING, vatId: V3, earlierVatIds: timeline }, TRADING];
    const to = (vatId: string, issueDate: string) =>
      routeFor('purchase_invoice', { ...invoice(SUPPLIER, { vatId }), issueDate }, dated, sourceHints([]));
    expect(to(V1, '2026-05-15')).toMatchObject({ decision: 'assigned', candidates: [HOLDING.id] });
    expect(to(V3, '2026-07-15')).toMatchObject({ decision: 'assigned', candidates: [HOLDING.id] });
    expect(to(V1, '2026-07-15').decision).toBe('ask');
    expect(to(V3, '2026-12-01')).toMatchObject({ decision: 'assigned', candidates: [HOLDING.id] });
  });

  it('has nothing without changes', () => {
    expect(vatIdTimeline([])).toEqual([]);
  });
});
