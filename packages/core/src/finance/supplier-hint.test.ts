import { describe, expect, it } from 'vitest';
import {
  domainLabel,
  nameAgrees,
  type SupplierHintDocument,
  type SupplierHintLine,
  type SupplierHintOther,
  type SupplierHintWorld,
  senderDomain,
  supplierHint,
  supplierHintEvidence,
} from './supplier-hint.js';

const ADMIN = 'fad_a';
const FIBRE_IBAN = 'NL20INGB0001234567';

const doc = (over: Partial<SupplierHintDocument> = {}): SupplierHintDocument => ({
  id: 'fds_1',
  kind: 'purchase_invoice',
  administrationId: ADMIN,
  supplierName: null,
  invoiceNumber: '26100042',
  total: 30128,
  currency: 'EUR',
  issueDate: '2027-03-24',
  senders: [],
  fileNames: [],
  ...over,
});

const line = (over: Partial<SupplierHintLine> = {}): SupplierHintLine => ({
  id: 'fbl_1',
  administrationId: ADMIN,
  bookingDate: '2027-03-26',
  amount: -30128,
  currency: 'EUR',
  counterpartyName: 'Fibrelink',
  counterpartyIban: FIBRE_IBAN,
  description: 'PAPERCLIP/26100042',
  endToEndId: 'PAPERCLIP-26100042',
  ...over,
});

const other = (over: Partial<SupplierHintOther> = {}): SupplierHintOther => ({
  id: 'fds_2',
  kind: 'purchase_invoice',
  administrationId: ADMIN,
  supplierName: null,
  invoiceNumber: '26100042',
  total: 30128,
  currency: 'EUR',
  issueDate: '2027-03-24',
  ...over,
});

const world = (over: Partial<SupplierHintWorld> = {}): SupplierHintWorld => ({
  lines: [line()],
  others: [],
  parties: [],
  ownNames: ['Paperclip Supplies B.V.'],
  ownIbans: ['NL44RABO0123456789'],
  senderParties: {},
  ...over,
});

const MAIL = { senders: ['administratie@fibrelink.example'] };
const FILE = { fileNames: ['26100042 factuur Fibrelink 12300001 maart 2027.pdf'] };

describe('supplierHint: the payment', () => {
  it('is sure when the account belongs to exactly one known supplier', () => {
    const hint = supplierHint(
      doc(),
      world({ parties: [{ id: 'fcp_1', name: 'Fibrelink B.V.', ibans: [FIBRE_IBAN] }] }),
    );
    expect(hint).toMatchObject({
      certainty: 'sure',
      name: 'Fibrelink B.V.',
      counterpartyId: 'fcp_1',
      from: 'payment',
    });
    expect(hint?.payment).toMatchObject({ bankLineId: 'fbl_1', day: '2027-03-26', amount: -30128 });
  });

  it('is sure when the payee agrees with the sender’s domain', () => {
    const hint = supplierHint(doc(MAIL), world());
    expect(hint).toMatchObject({ certainty: 'sure', name: 'Fibrelink', from: 'payment' });
    expect(hint?.domain).toBe('fibrelink.example');
  });

  it('is sure when the payee agrees with a whole word of the file name', () => {
    const hint = supplierHint(doc(FILE), world());
    expect(hint).toMatchObject({ certainty: 'sure', name: 'Fibrelink' });
    expect(hint?.fileName).toContain('Fibrelink');
  });

  it('suggests the payee when the payment is all there is', () => {
    expect(supplierHint(doc(), world())).toMatchObject({ certainty: 'suggestion', name: 'Fibrelink' });
  });

  it('never names a supplier by the amount alone', () => {
    const hint = supplierHint(
      doc(),
      world({ lines: [line({ description: 'Abonnement', endToEndId: null })] }),
    );
    expect(hint).toBeNull();
  });

  it('needs the full number as whole words, at least 5 characters', () => {
    expect(
      supplierHint(doc(), world({ lines: [line({ description: 'X261000421', endToEndId: null })] })),
    ).toBeNull();
    expect(
      supplierHint(doc({ invoiceNumber: '4211' }), world({ lines: [line({ description: 'REF 4211' })] })),
    ).toBeNull();
  });

  it('weighs only a line of the same business, the right way, the exact amount and inside the window', () => {
    expect(supplierHint(doc(), world({ lines: [line({ administrationId: 'fad_b' })] }))).toBeNull();
    expect(supplierHint(doc(), world({ lines: [line({ amount: 30128 })] }))).toBeNull();
    expect(supplierHint(doc(), world({ lines: [line({ amount: -30127 })] }))).toBeNull();
    expect(supplierHint(doc(), world({ lines: [line({ bookingDate: '2027-06-30' })] }))).toBeNull();
    expect(supplierHint(doc(), world({ lines: [line({ currency: 'USD' })] }))).toBeNull();
  });

  it('takes money in for a credit note', () => {
    const hint = supplierHint(
      doc({ kind: 'purchase_credit_note' }),
      world({ lines: [line({ amount: 30128 })] }),
    );
    expect(hint).toMatchObject({ certainty: 'suggestion', name: 'Fibrelink' });
  });

  it('says nothing for a document still waiting for its business', () => {
    expect(supplierHint(doc({ administrationId: null, ...MAIL }), world())).toMatchObject({
      from: 'mail',
      certainty: 'suggestion',
    });
    expect(supplierHint(doc({ administrationId: null }), world())).toBeNull();
  });

  it('gives nothing sure when two lines fit', () => {
    const hint = supplierHint(doc(MAIL), world({ lines: [line(), line({ id: 'fbl_2' })] }));
    expect(hint?.certainty).not.toBe('sure');
    expect(hint?.from).toBe('mail');
  });

  it('counts this invoice’s other copies without a supplier as one invoice', () => {
    const hint = supplierHint(doc(MAIL), world({ others: [other()] }));
    expect(hint).toMatchObject({ certainty: 'sure', name: 'Fibrelink' });
  });

  it('gives nothing when the line could pay another invoice', () => {
    const hint = supplierHint(
      doc(),
      world({ others: [other({ invoiceNumber: '26100042', issueDate: '2027-02-24' })] }),
    );
    expect(hint).toBeNull();
  });

  it('gives nothing when the same invoice is another supplier’s', () => {
    expect(
      supplierHint(doc(MAIL), world({ others: [other({ supplierName: 'Elsewhere Media' })] })),
    ).toBeNull();
    expect(
      supplierHint(doc(MAIL), world({ others: [other({ supplierName: 'Fibrelink B.V.' })] })),
    ).toMatchObject({
      certainty: 'sure',
    });
  });

  it('never names a payee a provider collected for, a collector, the owner or the tax office', () => {
    const named = (over: Partial<SupplierHintLine>) =>
      supplierHint(doc(FILE), world({ lines: [line(over)] }))?.from ?? null;
    expect(named({ counterpartyName: 'Fibrelink via Stichting Mollie Payments' })).not.toBe('payment');
    expect(named({ counterpartyName: 'Voorbeeld Factoring B.V.' })).not.toBe('payment');
    expect(named({ counterpartyName: 'Paperclip Supplies BV' })).not.toBe('payment');
    expect(named({ counterpartyIban: 'NL44RABO0123456789' })).not.toBe('payment');
    expect(named({ counterpartyName: 'Belastingdienst', counterpartyIban: 'NL04RABO0200112244' })).not.toBe(
      'payment',
    );
  });

  it('gives nothing when the account’s holder and the payee disagree', () => {
    const hint = supplierHint(
      doc(),
      world({ parties: [{ id: 'fcp_9', name: 'Elsewhere Media', ibans: [FIBRE_IBAN] }] }),
    );
    expect(hint).toBeNull();
  });

  it('gives nothing when an account is held by two suppliers and nothing else agrees', () => {
    const hint = supplierHint(
      doc(),
      world({
        lines: [line({ counterpartyName: null })],
        parties: [
          { id: 'fcp_1', name: 'Fibrelink', ibans: [FIBRE_IBAN] },
          { id: 'fcp_2', name: 'Elsewhere Media', ibans: [FIBRE_IBAN] },
        ],
      }),
    );
    expect(hint).toBeNull();
  });
});

describe('supplierHint: the mail', () => {
  it('is sure by the sender’s own history when its domain agrees', () => {
    const fibre = { id: 'fcp_1', name: 'Fibrelink B.V.', ibans: [] };
    const hint = supplierHint(
      doc({ administrationId: null, ...MAIL }),
      world({ senderParties: { 'administratie@fibrelink.example': [fibre] } }),
    );
    expect(hint).toMatchObject({
      certainty: 'sure',
      name: 'Fibrelink B.V.',
      from: 'mail',
      counterpartyId: 'fcp_1',
    });
  });

  it('is no more than a suggestion when the history names two suppliers', () => {
    const hint = supplierHint(
      doc({ administrationId: null, ...MAIL }),
      world({
        senderParties: {
          'administratie@fibrelink.example': [
            { id: 'fcp_1', name: 'Fibrelink B.V.', ibans: [] },
            { id: 'fcp_2', name: 'Fibrelink Zakelijk', ibans: [] },
          ],
        },
      }),
    );
    expect(hint?.certainty).toBe('suggestion');
  });

  it('suggests the domain alone, spelled as the file name writes it', () => {
    expect(supplierHint(doc({ administrationId: null, ...MAIL }), world())).toMatchObject({
      certainty: 'suggestion',
      name: 'Fibrelink',
      domain: 'fibrelink.example',
    });
    expect(
      supplierHint(doc({ administrationId: null, senders: ['billing@lake-side.example'] }), world()),
    ).toMatchObject({ name: 'Lake Side' });
  });

  it('suggests a known supplier a file-name word names, alone or with the domain', () => {
    const parties = [{ id: 'fcp_1', name: 'Fibrelink B.V.', ibans: [] }];
    expect(supplierHint(doc({ administrationId: null, ...FILE }), world({ parties }))).toMatchObject({
      certainty: 'suggestion',
      name: 'Fibrelink B.V.',
      counterpartyId: 'fcp_1',
    });
    expect(supplierHint(doc({ administrationId: null, ...FILE, ...MAIL }), world({ parties }))).toMatchObject(
      {
        certainty: 'suggestion',
        name: 'Fibrelink B.V.',
      },
    );
    // A file-name word nobody is known by says nothing alone.
    expect(supplierHint(doc({ administrationId: null, ...FILE }), world())).toBeNull();
  });

  it('never reads free mail, a platform or the owner’s own domain, nor the owner’s name in a file name', () => {
    const none = (senders: string[], fileNames: string[] = []) =>
      supplierHint(doc({ administrationId: null, senders, fileNames }), world());
    expect(none(['someone@gmail.com'])).toBeNull();
    expect(none(['someone@hotmail.nl'])).toBeNull();
    expect(none(['facturen@moneybird.nl'])).toBeNull();
    expect(none(['invoice+statements@stripe.com'])).toBeNull();
    expect(none(['john@paperclip.example'])).toBeNull();
    expect(
      supplierHint(
        doc({ administrationId: null, fileNames: ['Paperclip factuur.pdf'] }),
        world({ parties: [{ id: 'fcp_1', name: 'Paperclip', ibans: [] }] }),
      ),
    ).toBeNull();
  });

  it('gives nothing when the domain and a file-name word name two suppliers', () => {
    const parties = [{ id: 'fcp_2', name: 'Elsewhere Media', ibans: [] }];
    const hint = supplierHint(
      doc({ administrationId: null, ...MAIL, fileNames: ['Elsewhere factuur.pdf'] }),
      world({ parties }),
    );
    expect(hint).toBeNull();
  });

  it('gives nothing when the payment and the mail name two known suppliers', () => {
    const parties = [{ id: 'fcp_2', name: 'Elsewhere Media', ibans: [] }];
    const hint = supplierHint(doc({ senders: ['billing@elsewhere.example'] }), world({ parties }));
    expect(hint).toBeNull();
  });
});

describe('supplierHint: what it applies to', () => {
  it('leaves a document that has a supplier, or isn’t bought, alone', () => {
    expect(supplierHint(doc({ supplierName: 'Fibrelink' }), world())).toBeNull();
    expect(supplierHint(doc({ kind: 'sales_invoice' }), world())).toBeNull();
    expect(supplierHint(doc({ kind: 'other' }), world())).toBeNull();
  });

  it('reads a receipt’s payment too', () => {
    expect(supplierHint(doc({ kind: 'receipt', ...MAIL }), world())).toMatchObject({ certainty: 'sure' });
  });
});

describe('supplierHint’s words', () => {
  it('reads the domain’s own label', () => {
    expect(senderDomain('Administratie <administratie@tools.fibrelink.example>')).toBe(
      'tools.fibrelink.example',
    );
    expect(domainLabel('tools.fibrelink.example')).toBe('fibrelink');
    expect(domainLabel('fibrelink.co.uk')).toBe('fibrelink');
    expect(senderDomain('nobody')).toBeNull();
  });

  it('agrees on the whole name or a word that says whose it is', () => {
    expect(nameAgrees('Fibrelink B.V.', 'fibrelink')).toBe(true);
    expect(nameAgrees('Lake Side Fibre', 'lakesidefibre')).toBe(true);
    expect(nameAgrees('Fibrelink Nederland', 'nederland')).toBe(false);
    expect(nameAgrees('Fibrelink', 'fi')).toBe(false);
  });

  it('keeps the payment’s evidence without its account', () => {
    const hint = supplierHint(doc(MAIL), world());
    expect(hint && supplierHintEvidence(hint)).toBe(
      'Fibrelink · 2027-03-26 · PAPERCLIP/26100042 PAPERCLIP-26100042',
    );
    expect(hint && supplierHintEvidence(hint)).not.toContain(FIBRE_IBAN);
  });
});
