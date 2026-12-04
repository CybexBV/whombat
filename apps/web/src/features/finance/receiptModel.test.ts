/**
 * Receipts on the web: what the form sends and what it says about the VAT, the own-money row's buttons and line, and
 * which payments Book all books right after their receipt. Facts (kinds, keys, ids, cents), not sentences.
 */
import type { FinanceItemAsk, FinanceProposal, FinanceTodoItem } from '@whombat/core';
import { emptyInvoiceFields, receiptParts } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { runBookAll } from './bookAll';
import {
  bookAllCount,
  bookAllFollowers,
  changeReceiptForm,
  editorRoles,
  itemAnswerActions,
  itemAnswerBody,
  itemAnswerLabel,
  itemAskLine,
  type ReceiptForm,
  readReceiptForm,
  receiptFormFrom,
  receiptOutcomeKey,
  receiptQuestions,
  waitsOnlyFor,
} from './receiptModel';
import { type TodoContext, todoRow } from './todoModel';

const words = {
  t: (key: string, values?: Record<string, string | number>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  dayShort: (d: string) => d,
  money: (c: number) => String(c),
};

const form = (over: Partial<ReceiptForm> = {}): ReceiptForm => ({
  ...receiptFormFrom({}),
  shop: 'Kantoorhandel Voorbeeld',
  date: '2027-03-05',
  currency: 'EUR',
  total: '48,40',
  rate: '21',
  vat: '8,40',
  shopAddress: true,
  ...over,
});

const ask = (over: Partial<FinanceItemAsk> = {}): FinanceItemAsk => ({
  itemRef: 'cp_1:bon',
  dossierId: 'fds_bon',
  documentKind: 'receipt',
  counterpartyName: 'Bakkerij Voorbeeld',
  invoiceNumber: null,
  documentDate: '2027-03-21',
  dueDate: null,
  open: 1815,
  currency: 'EUR',
  ownMoney: { role: 'current_account', accountCode: '0700', accountName: 'Rekening-courant directie' },
  ownMoneyBlocked: null,
  cashAccount: null,
  canNotReceipt: true,
  fuelVat: null,
  putOff: false,
  ...over,
});

describe('the receipt form', () => {
  it('starts from the bank line it pays: its amount and day', () => {
    const start = receiptFormFrom({
      bankLine: {
        amount: -2420,
        bookingDate: '2027-03-06',
        counterpartyName: 'Tankstation Voorbeeld',
        currency: 'EUR',
      },
    });
    expect(start).toMatchObject({ total: '24.20', date: '2027-03-06', shop: 'Tankstation Voorbeeld' });
    // Without the shop's address its VAT can't be deducted: the owner ticks it when the receipt shows it. The line's
    // euros don't say what the receipt is printed in, nor its rate: the owner picks both.
    expect(start).toMatchObject({
      shopAddress: false,
      abroad: false,
      vatKind: 'amounts',
      rate: null,
      currency: '',
    });
    expect(readReceiptForm({ ...start, rate: '21' }, 1)).toEqual({ ok: false, problem: 'currency' });
    expect(readReceiptForm({ ...start, currency: 'EUR' }, 1)).toEqual({ ok: false, problem: 'rate' });
  });

  it('keeps each printed rate with its own amount, and leaves the rate to the owner when only a total was read', () => {
    const fields = (vat: { rate: string | null; vat: number }[], totalVat: number) => ({
      ...emptyInvoiceFields(),
      currency: 'EUR',
      totalGross: 10900,
      totalVat,
      vat: vat.map((g) => ({ vatCode: null, base: 0, ...g })),
    });
    const nine = receiptFormFrom({ dossier: { fields: fields([{ rate: '9.00', vat: 900 }], 900) } });
    expect(nine).toMatchObject({ rate: '9', vat: '9.00', second: null, currency: 'EUR', total: '109.00' });
    expect(readReceiptForm({ ...nine, shop: 'Bakkerij Voorbeeld', date: '2027-03-05' }, 1)).toMatchObject({
      ok: true,
      receipt: { currency: 'EUR', vat: { kind: 'amounts', parts: [{ rate: '9', vat: 900 }] } },
    });
    const two = receiptFormFrom({
      dossier: {
        fields: fields(
          [
            { rate: '21', vat: 1050 },
            { rate: '9', vat: 450 },
          ],
          1500,
        ),
      },
    });
    expect(two).toMatchObject({ rate: '21', vat: '10.50', second: { rate: '9', vat: '4.50' } });
    const onlyTotal = receiptFormFrom({ dossier: { fields: fields([], 1890) } });
    expect(onlyTotal).toMatchObject({ rate: null, vat: '18.90', second: null });
    expect(readReceiptForm({ ...onlyTotal, shop: 'Winkel Voorbeeld', date: '2027-03-05' }, 1)).toEqual({
      ok: false,
      problem: 'rate',
    });
  });

  it('types amounts in the receipt’s own currency’s decimals', () => {
    const yen = receiptFormFrom({
      dossier: { fields: { ...emptyInvoiceFields(), currency: 'JPY', totalGross: 5500 } },
    });
    expect(yen).toMatchObject({ currency: 'JPY', total: '5500' });
    const read = readReceiptForm(
      { ...yen, shop: 'Shop Example Tokyo', date: '2027-03-05', vatKind: 'none', abroad: true },
      1,
    );
    expect(read.ok && read.receipt).toMatchObject({ currency: 'JPY', total: 5500 });
    const dinar = readReceiptForm(form({ currency: 'KWD', total: '1.250', vatKind: 'none' }), 1);
    expect(dinar.ok && dinar.receipt).toMatchObject({ currency: 'KWD', total: 1250 });
    // Pasted with its currency code, it is the same amount; what can't be read one way is refused.
    for (const total of ['KWD 1.250', '1,250 KWD', 'KWD1.250']) {
      const pasted = readReceiptForm(form({ currency: 'KWD', total, vatKind: 'none' }), 1);
      expect(pasted.ok && pasted.receipt.total, total).toBe(1250);
    }
    const unread = readReceiptForm(form({ currency: 'KWD', total: 'KD 1.250', vatKind: 'none' }), 1);
    expect(unread).toEqual({ ok: false, problem: 'amount' });
  });

  it('sends what was typed, with the seconds it took and only the chosen kind’s questions', () => {
    const read = readReceiptForm(form({ bought: 'food_drink', horeca: true, giftFor: 'staff' }), 75.4);
    expect(read).toEqual({
      ok: true,
      receipt: expect.objectContaining({
        total: 4840,
        vat: { kind: 'amounts', parts: [{ rate: '21', vat: 840 }] },
        bought: 'food_drink',
        horeca: true,
        typingSeconds: 75,
      }),
    });
    if (read.ok) expect(read.receipt.giftFor).toBeUndefined();
    const two = readReceiptForm(form({ second: { rate: '9', vat: '0,50' } }), 4000);
    expect(two.ok && two.receipt.vat).toEqual({
      kind: 'amounts',
      parts: [
        { rate: '21', vat: 840 },
        { rate: '9', vat: 50 },
      ],
    });
    expect(two.ok && two.receipt.typingSeconds).toBe(3600);
  });

  it('says what is missing or doesn’t read as money', () => {
    expect(readReceiptForm(form({ shop: ' ' }), 1)).toEqual({ ok: false, problem: 'missing' });
    expect(readReceiptForm(form({ total: 'twelve' }), 1)).toEqual({ ok: false, problem: 'amount' });
    expect(readReceiptForm(form({ vat: 'x' }), 1)).toEqual({ ok: false, problem: 'amount' });
  });

  it('asks a choice’s own questions', () => {
    expect(receiptQuestions({ bought: 'food_drink', horeca: true })).toMatchObject({
      horeca: true,
      deduct: false,
    });
    expect(receiptQuestions({ bought: 'food_drink', horeca: false })).toMatchObject({ deduct: true });
    expect(receiptQuestions({ bought: 'hotel', horeca: false })).toMatchObject({
      hotel: true,
      giftFor: false,
    });
    expect(receiptQuestions({ bought: 'gift', horeca: false })).toMatchObject({
      giftFor: true,
      deduct: true,
    });
  });

  it('says ahead what happens to the VAT, as the box decides it', () => {
    expect(receiptOutcomeKey(form(), 'returns')).toBe('fin.rc.outcome.yes');
    expect(receiptOutcomeKey(form({ bought: 'food_drink', horeca: true }), 'returns')).toBe(
      'fin.rc.outcome.horeca',
    );
    expect(receiptOutcomeKey(form({ abroad: true }), 'returns')).toBe('fin.rc.outcome.abroad');
    expect(receiptOutcomeKey(form(), 'kor')).toBe('fin.rc.outcome.no_returns');
    expect(receiptOutcomeKey(form({ total: '121,00', vat: '21,00' }), 'returns')).toBe(
      'fin.rc.outcome.over_100',
    );
    expect(receiptOutcomeKey(form({ shop: '' }), 'returns')).toBeNull();
  });

  it('says ahead what the scheme of the receipt’s own day does to its VAT', () => {
    const korSpring = [
      { startsOn: '2027-01-01', endsOn: '2027-03-31', scheme: 'kor' as const },
      { startsOn: '2027-04-01', endsOn: null, scheme: 'standard' as const },
    ];
    expect(receiptOutcomeKey(form(), 'returns', false, korSpring)).toBe('fin.rc.outcome.no_returns');
    expect(receiptOutcomeKey(form({ date: '2027-04-02' }), 'returns', false, korSpring)).toBe(
      'fin.rc.outcome.yes',
    );
  });

  it('starts a shop the receipt places abroad as abroad, and never deducts its VAT as Dutch', () => {
    const fields = (vatId: string | null, country: string | null) => ({
      ...emptyInvoiceFields(),
      currency: 'EUR',
      supplier: {
        ...emptyInvoiceFields().supplier,
        name: 'Boekhandel Voorbeeld',
        vatId,
        address: country ? { street: null, postcode: null, city: null, country } : null,
      },
      totalGross: 6050,
      vat: [{ vatCode: null, rate: '21', base: 5000, vat: 1050 }],
    });
    const belgian = receiptFormFrom({ dossier: { fields: fields('BE0123456789', null) } });
    expect(belgian).toMatchObject({ abroad: true, shopCountry: 'BE' });
    const typedIn = { ...belgian, shop: 'Boekhandel Voorbeeld', date: '2026-03-05', shopAddress: true };
    expect(receiptOutcomeKey(typedIn, 'returns')).toBe('fin.rc.outcome.abroad');
    // Unticked, the receipt still says Belgium: its VAT stays out, and the words say what to correct.
    expect(receiptOutcomeKey({ ...typedIn, abroad: false }, 'returns')).toBe('fin.rc.outcome.shop_abroad');
    expect(receiptFormFrom({ dossier: { fields: fields(null, 'DE') } }).abroad).toBe(true);
    expect(receiptFormFrom({ dossier: { fields: fields('NL000099998B57', null) } }).abroad).toBe(false);
  });
});

describe('a hotel bill in the form', () => {
  // The form as the screen changes it, one field at a time.
  const typedIn = (...patches: Parameters<typeof changeReceiptForm>[1][]) =>
    patches.reduce<ReceiptForm>((f, patch) => changeReceiptForm(f, patch), form({ vatKind: 'rate' }));

  it('starts the room’s rate from the bill’s day, until the owner picks one', () => {
    expect(typedIn({ bought: 'hotel' }, { date: '2025-12-20' }).rate).toBe('9');
    expect(typedIn({ date: '2025-12-20' }, { bought: 'hotel' }).rate).toBe('9');
    expect(typedIn({ bought: 'hotel' }, { date: '2026-01-10' }).rate).toBe('21');
    expect(typedIn({ bought: 'hotel' }, { rate: '21' }, { date: '2025-12-20' }).rate).toBe('21');
  });

  it('wants the food and drink typed or confirmed as none, and books only the room’s VAT', () => {
    const hotel = typedIn({ bought: 'hotel' }, { date: '2026-03-05', total: '72,60' });
    expect(readReceiptForm(hotel, 1)).toEqual({ ok: false, problem: 'food' });
    const food = readReceiptForm(changeReceiptForm(hotel, { hotelFood: '12,10' }), 1);
    expect(food.ok && food.receipt).toMatchObject({ hotelFood: 1210, vat: { kind: 'rate', rate: '21' } });
    // The room's VAT is 21/121 of €60.50, never of the food too.
    const parts = food.ok ? receiptParts(food.receipt) : null;
    expect(parts?.ok && parts.parts.reduce((n, p) => n + p.vat, 0)).toBe(1050);
    const none = readReceiptForm(changeReceiptForm(hotel, { hotelFoodNone: true }), 1);
    expect(none.ok && none.receipt.hotelFood).toBe(0);
    // Typing an amount again takes back the *none*.
    expect(
      changeReceiptForm(changeReceiptForm(hotel, { hotelFoodNone: true }), { hotelFood: '5' }),
    ).toMatchObject({
      hotelFoodNone: false,
      hotelFood: '5',
    });
  });

  it('clears the whole bill’s read VAT when it turns out to be a hotel, so only the room’s is deducted', () => {
    // A €83.40 bill read with two rates: the room's €10.50 at 21% and breakfast's €0.90 at 9%, and €12 city tax.
    const read = receiptFormFrom({
      dossier: {
        fields: {
          ...emptyInvoiceFields(),
          currency: 'EUR',
          issueDate: '2026-03-05',
          supplier: { ...emptyInvoiceFields().supplier, name: 'Hotel Voorbeeld' },
          totalGross: 8340,
          totalVat: 1140,
          vat: [
            { vatCode: 'nl_high', rate: '21', base: 5000, vat: 1050 },
            { vatCode: 'nl_low', rate: '9', base: 1000, vat: 90 },
          ],
        },
      },
    });
    expect(read).toMatchObject({ vat: '10.50', second: { rate: '9', vat: '0.90' } });
    const hotel = changeReceiptForm({ ...read, shopAddress: true }, { bought: 'hotel' });
    // The breakfast's VAT was on the bill, so nothing read stays as the room's: the owner types it.
    expect(hotel).toMatchObject({ vat: '', second: null, rate: '21' });
    expect(readReceiptForm({ ...hotel, hotelFood: '10,90' }, 1)).toEqual({ ok: false, problem: 'amount' });
    const typedRoom = [{ hotelFood: '10,90' }, { vat: '10,50' }].reduce(changeReceiptForm, hotel);
    const sent = readReceiptForm(typedRoom, 1);
    const parts = sent.ok ? receiptParts(sent.receipt) : null;
    expect(parts?.ok && parts.parts.reduce((n, p) => n + (p.rate ? p.vat : 0), 0)).toBe(1050);
    // The room's VAT, typed on the hotel bill, stays when the owner looks at another kind and comes back.
    const back = [{ bought: 'other' as const }, { bought: 'hotel' as const }].reduce(
      changeReceiptForm,
      typedRoom,
    );
    expect(back).toMatchObject({ vat: '10,50', second: null });
  });

  it('clears VAT the owner typed for the whole bill too, and keeps no second rate on a hotel bill', () => {
    const read = receiptFormFrom({
      dossier: {
        fields: {
          ...emptyInvoiceFields(),
          currency: 'EUR',
          issueDate: '2026-03-05',
          supplier: { ...emptyInvoiceFields().supplier, name: 'Hotel Voorbeeld' },
          totalGross: 8340,
          totalVat: 1140,
          vat: [
            { vatCode: 'nl_high', rate: '21', base: 5000, vat: 1050 },
            { vatCode: 'nl_low', rate: '9', base: 1000, vat: 90 },
          ],
        },
      },
    });
    const withFood = (f: ReceiptForm) =>
      changeReceiptForm({ ...f, shopAddress: true }, { hotelFood: '10,90' });
    // Only the first amount retyped before *Hotel*: neither it nor breakfast's €0.90 at 9% is taken as the room's.
    const edited = changeReceiptForm(changeReceiptForm(read, { vat: '10,50' }), { bought: 'hotel' });
    expect(edited).toMatchObject({ vat: '', second: null });
    expect(readReceiptForm(withFood(edited), 1)).toEqual({ ok: false, problem: 'amount' });
    // *Hotel* first, then a second rate added: the room keeps its one rate.
    const room = changeReceiptForm(withFood(changeReceiptForm(read, { bought: 'hotel' })), { vat: '10,50' });
    const added = changeReceiptForm(room, { second: { rate: '9', vat: '0,90' } });
    expect(added.second).toBeNull();
    const sent = readReceiptForm(added, 1);
    expect(sent.ok && sent.receipt.vat).toEqual({ kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] });
    expect(receiptOutcomeKey(added, 'returns')).toBe('fin.rc.outcome.yes');
  });

  it('books a bill that is all food and drink as one part without VAT', () => {
    const all = typedIn({ bought: 'hotel' }, { date: '2026-03-05', total: '30,00', hotelFood: '30,00' });
    const read = readReceiptForm(all, 1);
    const parts = read.ok ? receiptParts(read.receipt) : null;
    expect(parts?.ok && parts.parts).toEqual([{ rate: null, base: 3000, vat: 0 }]);
  });

  it('keeps each rate once: the second follows the first', () => {
    const two = changeReceiptForm(form(), { second: { rate: '9', vat: '0,50' } });
    expect(changeReceiptForm(two, { rate: '9' }).second?.rate).toBe('21');
    expect(changeReceiptForm(two, { second: { rate: '21', vat: '0,50' } }).rate).toBe('9');
    expect(readReceiptForm({ ...two, second: { rate: '21', vat: '0,50' } }, 1)).toEqual({
      ok: false,
      problem: 'same_rate',
    });
  });
});

describe('how an open receipt was paid', () => {
  it('offers own money, the cash box, not a receipt and later; own money twice for fuel', () => {
    expect(itemAnswerActions(ask(), 'fad_hold').map((a) => a.answer)).toEqual([
      'own_money',
      'cash',
      'not_receipt',
      'later',
    ]);
    const fuel = itemAnswerActions(ask({ fuelVat: 1050 }), 'fad_hold');
    expect(fuel.map((a) => [a.answer, a.keepVat ?? false])).toEqual([
      ['own_money', false],
      ['own_money', true],
      ['cash', false],
      ['not_receipt', false],
      ['later', false],
    ]);
    const invoice = itemAnswerActions(
      ask({
        documentKind: 'purchase_invoice',
        canNotReceipt: false,
        ownMoney: null,
        ownMoneyBlocked: 'form_unconfirmed',
      }),
      'fad_hold',
    );
    expect(invoice.map((a) => a.answer)).toEqual(['cash', 'later']);
    expect(itemAnswerLabel(invoice[1] as (typeof invoice)[number])).toBe('fin.item.notPaidYet');
  });

  it('sends the open amount as shown, and says why own money can’t be answered', () => {
    const [own] = itemAnswerActions(ask({ fuelVat: 1050 }), 'fad_hold');
    expect(own && itemAnswerBody(own)).toEqual({
      administrationId: 'fad_hold',
      dossierId: 'fds_bon',
      itemRef: 'cp_1:bon',
      answer: 'own_money',
      open: 1815,
    });
    expect(itemAskLine(ask({ fuelVat: 1050 }), words)).toContain('fin.item.fuelVat');
    expect(itemAskLine(ask({ ownMoney: null, ownMoneyBlocked: 'form_other' }), words)).toContain(
      'fin.item.blocked.form_other',
    );
  });

  it('points to a bank line of the amount instead of asking', () => {
    const ctx: TodoContext = { ...words, period: (p) => p, admins: [], assistant: 'Dusty', receiptsOn: true };
    const paidBy = {
      id: 'fbn_pay',
      administrationId: 'fad_hold',
      bookingDate: '2027-03-22',
      amount: -1815,
      currency: 'EUR',
      counterpartyName: 'Bakkerij Voorbeeld',
      description: null,
    };
    const row = todoRow(
      {
        key: 'i:fds_bon',
        group: 'choice',
        kind: 'item',
        administrationId: 'fad_hold',
        date: '2027-03-21',
        question: null,
        dossier: null,
        bankLine: null,
        proposal: null,
        difference: null,
        checksOk: null,
        suggestedAdministrationId: null,
        duplicateOf: null,
        related: null,
        itemAsk: ask({ paidBy }),
      },
      ctx,
    );
    expect(row.line).toContain('fin.item.paidByLine');
    expect(row.actions.map((a) => a.kind)).toEqual(['add_receipt', 'open']);
    expect(row.actions[0]).toMatchObject({ bankLine: { id: 'fbn_pay' } });

    // An invoice is paid from that line through *Pays an invoice*, with the invoice chosen.
    const invoice = todoRow(
      {
        key: 'i:fds_inv',
        group: 'choice',
        kind: 'item',
        administrationId: 'fad_hold',
        date: '2027-03-01',
        question: null,
        dossier: null,
        bankLine: null,
        proposal: null,
        difference: null,
        checksOk: null,
        suggestedAdministrationId: null,
        duplicateOf: null,
        related: null,
        itemAsk: ask({
          documentKind: 'purchase_invoice',
          dossierId: 'fds_inv',
          itemRef: 'cp_1:F-12',
          canNotReceipt: false,
          paidBy,
        }),
      },
      ctx,
    );
    expect(invoice.line).toContain('fin.item.paidByInvoice');
    expect(invoice.actions.map((a) => a.kind)).toEqual(['pays_item', 'open']);
    expect(invoice.actions[0]).toMatchObject({ bankLine: { id: 'fbn_pay' }, itemRef: 'cp_1:F-12' });
  });

  it('is a To do row of its own, leading to its document', () => {
    const ctx: TodoContext = { ...words, period: (p) => p, admins: [], assistant: 'Dusty', receiptsOn: true };
    const row = todoRow(
      {
        key: 'i:fds_bon',
        group: 'choice',
        kind: 'item',
        administrationId: 'fad_hold',
        date: '2027-03-21',
        question: null,
        dossier: null,
        bankLine: null,
        proposal: null,
        difference: null,
        checksOk: null,
        suggestedAdministrationId: null,
        duplicateOf: null,
        related: null,
        itemAsk: ask(),
      },
      ctx,
    );
    expect(row).toMatchObject({ chip: 'receipt', target: { dossierId: 'fds_bon' }, amount: { cents: 1815 } });
    expect(row.actions.map((a) => (a.kind === 'item_answer' ? a.answer : a.kind))).toEqual([
      'own_money',
      'cash',
      'not_receipt',
      'later',
      'open',
    ]);
  });
});

describe('Book all and a receipt’s payment', () => {
  const draft = (
    id: string,
    reasons: FinanceProposal['lookReasons'],
    over: Partial<FinanceTodoItem> = {},
  ): FinanceTodoItem =>
    ({
      key: `p:${id}`,
      group: 'look',
      kind: 'draft',
      proposal: { id, version: 2, problems: [], lookReasons: reasons, description: `Payment ${id}` },
      ...over,
    }) as unknown as FinanceTodoItem;

  it('books the payments the box names with the receipt, even when they aren’t on a loaded page', () => {
    const ready = draft('fpr_bon', [], {
      group: 'ready',
      bookAfter: [{ id: 'fpr_pay', version: 3, description: 'Betaalautomaat' }],
    });
    const followers = bookAllFollowers([ready]);
    expect(followers.get('fpr_bon')).toEqual([{ id: 'fpr_pay', version: 3, description: 'Betaalautomaat' }]);
    // The same payment loaded in Look too is booked once.
    const item = { itemRef: 'cp_1:bon', side: 'payable' } as const;
    const both = bookAllFollowers([
      ready,
      draft('fpr_pay', [{ code: 'item_not_in_books', ...item, waitsFor: 'fpr_bon' }]),
    ]);
    expect(both.get('fpr_bon')?.map((f) => f.id)).toEqual(['fpr_pay']);
  });

  it('counts the drafts it books: shown only for two or more', () => {
    const followers = new Map([['fpr_bon', [{ id: 'fpr_pay', version: 3, description: 'x' }]]]);
    expect(bookAllCount(['fpr_bon'], followers)).toBe(2);
    expect(bookAllCount(['fpr_other'], followers)).toBe(1);
    expect(bookAllCount(['fpr_a', 'fpr_b'], undefined)).toBe(2);
  });

  it('offers the cash box’s role only to a box that takes receipts', () => {
    expect(editorRoles(['bank', 'cash', 'payables'], false)).toEqual(['bank', 'payables']);
    expect(editorRoles(['bank', 'cash'], true)).toEqual(['bank', 'cash']);
  });

  it('books a payment right after the receipt it alone waits for', () => {
    const item = { itemRef: 'cp_1:bon', side: 'payable' } as const;
    const followers = bookAllFollowers([
      draft('fpr_pay', [{ code: 'item_not_in_books', ...item, waitsFor: 'fpr_bon' }]),
      draft('fpr_other', [
        { code: 'item_not_in_books', ...item, waitsFor: 'fpr_bon' },
        { code: 'vat_unconfirmed' },
      ]),
      draft('fpr_none', [{ code: 'item_not_in_books', ...item }]),
    ]);
    expect(followers.get('fpr_bon')).toEqual([{ id: 'fpr_pay', version: 2, description: 'Payment fpr_pay' }]);
    expect(followers.size).toBe(1);
    expect(waitsOnlyFor(null)).toBeNull();
  });

  it('names a payment that needs a look once its receipt is booked, and goes on to the next draft', async () => {
    const booked: string[] = [];
    const look = new Error('needs a look');
    const out = await runBookAll(
      [
        { key: 'p:fpr_bon', name: 'Bakkerij Voorbeeld', proposal: { id: 'fpr_bon', version: 2 } },
        { key: 'p:fpr_rent', name: 'Huur', proposal: { id: 'fpr_rent', version: 1 } },
      ],
      (id) => (id === 'fpr_bon' ? [{ id: 'fpr_pay', version: 3, description: 'Betaalautomaat' }] : []),
      {
        approve: async (p) => {
          if (p.id === 'fpr_pay') throw look;
          booked.push(p.id);
        },
        lookWords: (error) => (error === look ? 'the VAT rate is unsure' : null),
        words: () => 'refused',
      },
    );
    expect(booked).toEqual(['fpr_bon', 'fpr_rent']);
    expect(out).toEqual({
      booked: 2,
      failed: [],
      skipped: [],
      looked: [{ name: 'Betaalautomaat', reason: 'the VAT rate is unsure' }],
    });
  });
});
