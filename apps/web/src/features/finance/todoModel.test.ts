/**
 * To do's rows worked out from the box's items (Whombat finance.md): the kind chip, where the title leads and the
 * buttons each row offers, and the header picker's rules. Facts (kinds, targets, ids), not sentences.
 */
import type {
  FinanceAccountantFinding,
  FinanceAdministration,
  FinanceBankLine,
  FinanceItemAsk,
  FinanceProposal,
  FinanceTodoItem,
  SamePurchaseReason,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { keptSearch, pickerRules, shownBusiness } from './FinanceHeader';
import {
  type BankLineFacts,
  bankLineActions,
  purchasePairBody,
  reviewButtons,
  rowButtons,
  type TodoAction,
  type TodoContext,
  todoRow,
} from './todoModel';

const admins = [
  { id: 'fad_hold', name: 'Voorbeeld Holding', legalName: 'Voorbeeld Holding B.V.', baseCurrency: 'EUR' },
  { id: 'fad_trade', name: 'Example Trading', legalName: 'Example Trading B.V.', baseCurrency: 'EUR' },
];

const ctx: TodoContext = {
  t: (key, values) => (values ? `${key} ${JSON.stringify(values)}` : key),
  dayShort: (d) => d,
  money: (c) => String(c),
  period: (p) => p,
  admins,
  assistant: 'Dusty',
};

function item(fields: Partial<FinanceTodoItem>): FinanceTodoItem {
  return {
    key: 'k',
    group: 'look',
    kind: 'question',
    administrationId: 'fad_hold',
    date: '2027-04-09',
    question: null,
    dossier: null,
    bankLine: null,
    proposal: null,
    difference: null,
    checksOk: null,
    suggestedAdministrationId: null,
    duplicateOf: null,
    related: null,
    ...fields,
  };
}

const dossier = {
  id: 'fds_1',
  administrationId: null,
  kind: 'purchase_invoice' as const,
  status: 'needs_review' as const,
  counterpartyName: 'Acme Supplies B.V.',
  invoiceNumber: '2027-0412',
  issueDate: '2027-04-09',
  totalGross: 139150,
  currency: 'EUR',
  openQuestions: 1,
  createdAt: '2027-04-09T09:00:00Z',
};

const line = (over: Partial<FinanceBankLine> = {}): FinanceBankLine => ({
  id: 'fbn_1',
  administrationId: 'fad_hold',
  bankAccountId: 'fbk_1',
  statementId: 'fsm_1',
  bookingDate: '2027-04-10',
  valueDate: null,
  amount: -139150,
  currency: 'EUR',
  counterpartyName: 'Acme Supplies B.V.',
  counterpartyIban: null,
  description: 'Transfer',
  endToEndId: null,
  status: 'new',
  proposalId: null,
  ...over,
});

const question = (reason: 'choose_administration' | 'possible_duplicate' | 'amounts_mismatch') => ({
  id: 'fqs_1',
  dossierId: 'fds_1',
  administrationId: null,
  bankLineId: null,
  reason,
  status: 'open' as const,
  dossierVersion: 1,
  createdAt: '2027-04-09T09:00:00Z',
  answeredAt: null,
});

describe('a To do row', () => {
  it('answers which business with a button per business, the suggested one marked', () => {
    const row = todoRow(
      item({
        group: 'choice',
        question: question('choose_administration'),
        dossier,
        suggestedAdministrationId: 'fad_trade',
      }),
      ctx,
    );
    expect(row.chip).toBe('invoice');
    expect(row.target).toEqual({ dossierId: 'fds_1' });
    expect(row.actions.map((a) => (a.kind === 'route' ? [a.administrationId, a.suggested] : a.kind))).toEqual(
      [['fad_trade', true], ['fad_hold', false], 'not_invoice'],
    );
  });

  it('leaves out a business that stopped before the invoice’s day', () => {
    const ask = item({ group: 'choice', question: question('choose_administration'), dossier });
    const stopped = { ...ctx, admins: [{ ...admins[0], endedOn: '2026-12-31' }, admins[1]] } as TodoContext;
    const routes = (c: TodoContext, d = dossier) =>
      todoRow({ ...ask, dossier: d }, c).actions.flatMap((a) =>
        a.kind === 'route' ? [a.administrationId] : [],
      );
    expect(routes(stopped)).toEqual(['fad_trade']);
    // An invoice from before the stop can still be for it.
    expect(routes(stopped, { ...dossier, issueDate: '2026-11-02' })).toEqual(['fad_trade', 'fad_hold']);
  });

  it('offers Private after the businesses on a box that takes it', () => {
    const ask = item({ group: 'choice', question: question('choose_administration'), dossier });
    expect(todoRow(ask, ctx).actions.some((a) => a.kind === 'private')).toBe(false);
    const row = todoRow(ask, { ...ctx, privateOn: true });
    expect(row.actions.map((a) => a.kind)).toEqual(['route', 'route', 'private', 'not_invoice']);
    // A bought invoice's menu says what Private does to the supplier's later mail before the press.
    expect(row.actions.at(-2)).toEqual({ kind: 'private', dossierId: 'fds_1', laterNote: true });
    // With the version To do showed, Private sends that one back: a document changed since refuses it.
    const shown = todoRow({ ...ask, dossier: { ...dossier, version: 4 } }, { ...ctx, privateOn: true });
    expect(shown.actions.at(-2)).toEqual({
      kind: 'private',
      dossierId: 'fds_1',
      version: 4,
      laterNote: true,
    });
    // A sale leaves no supplier alone, so it has no note.
    const sale = todoRow(
      { ...ask, dossier: { ...dossier, kind: 'sales_invoice' } },
      { ...ctx, privateOn: true },
    );
    expect(sale.actions.at(-2)).toEqual({ kind: 'private', dossierId: 'fds_1' });
    // Nor does an invoice whose supplier wasn't read: there is no supplier to leave alone.
    const unread = todoRow(
      { ...ask, dossier: { ...dossier, counterpartyName: null } },
      { ...ctx, privateOn: true },
    );
    expect(unread.actions.at(-2)).toEqual({ kind: 'private', dossierId: 'fds_1' });
  });

  it('puts a waiting document aside as no invoice from its row, where it may be none', () => {
    const staged = { ...dossier, administrationId: null, counterpartyName: null, invoiceNumber: null };
    for (const reason of ['check_fields', 'unreadable'] as const) {
      const row = todoRow(
        item({
          administrationId: null,
          question: { ...question('amounts_mismatch'), reason },
          dossier: staged,
        }),
        ctx,
      );
      expect(row.actions, reason).toEqual([
        { kind: 'not_invoice', dossierId: 'fds_1' },
        { kind: 'open', target: { dossierId: 'fds_1' } },
      ]);
    }
    // A question about an invoice's own amounts doesn't ask whether it is one.
    const sums = todoRow(item({ question: question('amounts_mismatch'), dossier }), ctx);
    expect(sums.actions.map((a) => a.kind)).toEqual(['open']);
  });

  it('answers a possible copy with the dossier it may copy, or opens it when none is named', () => {
    const copy = todoRow(
      item({
        group: 'choice',
        question: question('possible_duplicate'),
        dossier,
        duplicateOf: { ...dossier, id: 'fds_0' },
      }),
      ctx,
    );
    // One kind and one number can't both stay: the box refuses *No, keep both*, so Open (to correct the number).
    expect(copy.actions).toEqual([
      { kind: 'duplicate', dossierId: 'fds_1', of: 'fds_0' },
      { kind: 'open', target: { dossierId: 'fds_1' } },
    ]);
    expect(copy.line).toContain('fin.todo.dupLine ');
    const receipt = todoRow(
      item({
        group: 'choice',
        question: question('possible_duplicate'),
        dossier: { ...dossier, kind: 'receipt' },
        duplicateOf: { ...dossier, id: 'fds_0' },
      }),
      ctx,
    );
    expect(receipt.actions.map((a) => a.kind)).toEqual(['duplicate', 'not_duplicate']);
    // Once the other one is no invoice of its own, the box takes *No, keep both* again.
    for (const status of ['not_invoice', 'duplicate'] as const) {
      const gone = todoRow(
        item({
          group: 'choice',
          question: question('possible_duplicate'),
          dossier,
          duplicateOf: { ...dossier, id: 'fds_0', status },
        }),
        ctx,
      );
      expect(gone.actions.map((a) => a.kind)).toEqual(['duplicate', 'not_duplicate']);
    }
    const numberlessCopy = todoRow(
      item({
        group: 'choice',
        question: question('possible_duplicate'),
        dossier: { ...dossier, kind: 'receipt', invoiceNumber: null },
        duplicateOf: { ...dossier, id: 'fds_0' },
      }),
      ctx,
    );
    expect(numberlessCopy.line).toContain('fin.todo.dupLineNoNumber');
    const unnamed = todoRow(
      item({ group: 'choice', question: question('possible_duplicate'), dossier }),
      ctx,
    );
    expect(unnamed.actions.map((a) => a.kind)).toEqual(['open']);
  });

  it('says what differs when a possible copy has the same number but another amount or day', () => {
    type Facts = Partial<Omit<typeof dossier, 'totalGross' | 'invoiceNumber'>> & {
      totalGross?: number | null;
      invoiceNumber?: string | null;
    };
    const ask = (copy: Facts, original: Facts = {}) =>
      todoRow(
        item({
          group: 'choice',
          question: question('possible_duplicate'),
          dossier: { ...dossier, ...copy },
          duplicateOf: { ...dossier, id: 'fds_0', issueDate: '2027-04-07', ...original },
        }),
        ctx,
      ).line;
    const otherAmount = ask({ totalGross: 354 }, { totalGross: 18000 });
    expect(otherAmount).toContain('fin.todo.dupLineOtherAmount');
    expect(otherAmount).toContain('"amount":"354"');
    expect(otherAmount).toContain('"other":"18000"');
    expect(otherAmount).toContain('"day":"2027-04-07"');
    expect(ask({ currency: 'USD' })).toContain('fin.todo.dupLineOtherAmount');
    expect(ask({ issueDate: '2027-04-09' })).toContain('fin.todo.dupLineOtherDay');
    expect(ask({ issueDate: '2027-04-07' })).toContain('fin.todo.dupLine ');
    expect(ask({ totalGross: null })).toContain('fin.todo.dupLineNumber');
    expect(ask({ issueDate: '2027-04-07' }, { invoiceNumber: null })).toContain('fin.todo.dupLineNoNumber');
    // Without a number on one, the amount and day are what matched: once they differ, nothing more is said.
    expect(ask({}, { invoiceNumber: null })).toContain('fin.todo.dupLineMaybe');
  });

  it('says only that it may be a copy, and offers No, keep both, once the number or supplier differs', () => {
    const ask = (copy: Partial<typeof dossier>, original: Partial<typeof dossier> = {}) =>
      todoRow(
        item({
          group: 'choice',
          question: question('possible_duplicate'),
          dossier: { ...dossier, ...copy },
          duplicateOf: { ...dossier, id: 'fds_0', ...original },
        }),
        ctx,
      );
    // The original's number was corrected after the copy was held.
    const renumbered = ask({}, { invoiceNumber: '2027-0413' });
    expect(renumbered.line).toContain('fin.todo.dupLineMaybe');
    expect(renumbered.actions.map((a) => a.kind)).toEqual(['duplicate', 'not_duplicate']);
    // Its supplier was corrected: by name, whitespace and case aside.
    const otherSupplier = ask({}, { counterpartyName: 'Example Tools B.V.' });
    expect(otherSupplier.line).toContain('fin.todo.dupLineMaybe');
    expect(otherSupplier.actions.map((a) => a.kind)).toEqual(['duplicate', 'not_duplicate']);
    const sameSupplier = ask({ counterpartyName: '  acme supplies  b.v.' });
    expect(sameSupplier.line).toContain('fin.todo.dupLine ');
    expect(sameSupplier.actions.map((a) => a.kind)).toEqual(['duplicate', 'open']);
  });

  it('offers No, keep both for one kind and number only when the two are in different businesses', () => {
    const ask = (copy: string | null, original: string | null) =>
      todoRow(
        item({
          group: 'choice',
          question: question('possible_duplicate'),
          dossier: { ...dossier, administrationId: copy },
          duplicateOf: { ...dossier, id: 'fds_0', administrationId: original },
        }),
        ctx,
      ).actions.map((a) => a.kind);
    expect(ask('fad_hold', 'fad_trade')).toEqual(['duplicate', 'not_duplicate']);
    expect(ask('fad_hold', 'fad_hold')).toEqual(['duplicate', 'open']);
    expect(ask(null, 'fad_hold')).toEqual(['duplicate', 'open']);
    expect(ask('fad_hold', null)).toEqual(['duplicate', 'open']);
  });

  it('offers a bank line without a match a booking or not, and one whose invoice waits only that invoice', () => {
    const plain = todoRow(item({ group: 'choice', kind: 'bank_line', bankLine: line() }), ctx);
    expect(plain.chip).toBe('bank');
    expect(plain.actions.map((a) => a.kind)).toEqual(['propose', 'ignore']);
    expect(plain.amount).toEqual({ cents: -139150, currency: 'EUR' });
    const waiting = todoRow(
      item({ kind: 'bank_line', bankLine: line(), related: { dossier, bankLine: null } }),
      ctx,
    );
    expect(waiting.target).toEqual({ dossierId: 'fds_1' });
    expect(waiting.actions).toEqual([{ kind: 'open', target: { dossierId: 'fds_1' } }]);
    // A line in another currency is booked at a rate, which the Bank tab asks for.
    const foreign = todoRow(
      item({ group: 'choice', kind: 'bank_line', bankLine: line({ currency: 'USD' }) }),
      ctx,
    );
    expect(foreign.actions.map((a) => a.kind)).toEqual(['open', 'ignore']);
  });

  it('books a ready draft in one press, and says which invoice a payment settles', () => {
    const proposal = {
      id: 'fpp_1',
      version: 3,
      administrationId: 'fad_hold',
      invoiceNumber: '2027-0412',
      madeBy: 'rule',
      lines: [],
      problems: [],
      entryDate: '2027-04-10',
      description: 'Acme',
    } as unknown as FinanceProposal;
    const row = todoRow(item({ group: 'ready', kind: 'draft', bankLine: line(), proposal }), ctx);
    expect(row.actions).toEqual([{ kind: 'book', proposal: { id: 'fpp_1', version: 3 } }]);
    expect(row.line).toContain('fin.todo.paysInvoice');
    expect(row.line).toContain('2027-0412');
    // A ~ key on a payment draft is never displayed as an invoice number.
    const tildePayment = todoRow(
      item({
        group: 'ready',
        kind: 'draft',
        bankLine: line({ description: 'Coffee Corner PIN' }),
        proposal: {
          ...proposal,
          invoiceNumber: null,
          madeBy: 'person',
          lines: [{ accountCode: '1600', debit: 139150, credit: 0, itemRef: 'fcp_1:~fds_rcpt1' }],
        } as unknown as FinanceProposal,
      }),
      ctx,
    );
    expect(tildePayment.line).not.toContain('~fds_rcpt1');
    expect(tildePayment.line).not.toContain('fin.todo.paysInvoice');
    const held = todoRow(
      item({
        group: 'look',
        kind: 'draft',
        proposal: { ...proposal, problems: ['unbalanced'], invoiceNumber: null },
      }),
      ctx,
    );
    expect(held.chip).toBe('booking');
    expect(held.target).toEqual({ tab: 'reports', search: { admin: 'fad_hold', report: 'bookings' } });
    expect(held.line).toContain('fin.problem.unbalanced');
  });

  it('offers Add receipt beside Pays an invoice on a ready payment, and names a paid-how answer’s draft', () => {
    const proposal = {
      id: 'fpp_fee',
      version: 1,
      administrationId: 'fad_hold',
      invoiceNumber: null,
      madeBy: 'rule',
      lines: [],
      problems: [],
      entryDate: '2027-04-10',
      description: 'Bank fee',
    } as unknown as FinanceProposal;
    const on = { ...ctx, paysItemOn: true, receiptsOn: true };
    const ready = todoRow(
      item({ group: 'ready', kind: 'draft', bankLine: line({ canPaysItem: true }), proposal }),
      on,
    );
    expect(ready.actions.map((a) => a.kind)).toEqual(['pays_item', 'add_receipt', 'book']);
    const memorial = todoRow(
      item({
        group: 'ready',
        kind: 'draft',
        draftAccount: { code: '0700', name: 'Rekening-courant directie' },
        proposal: {
          ...proposal,
          id: 'fpp_own',
          madeBy: 'person',
          edited: false,
          origin: { kind: 'item_answer', answer: 'own_money' },
        } as unknown as FinanceProposal,
      }),
      on,
    );
    expect(memorial.line).toContain('fin.todo.origin.item_answer.own_money');
    expect(memorial.line).toContain('Rekening-courant directie');
    expect(memorial.line).not.toContain('fin.todo.madeBy');
  });

  it('offers *Looks right* on a receipt to check unless the box wants it typed first', () => {
    const on = { ...ctx, receiptsOn: true };
    const receipt = { ...dossier, kind: 'receipt' as const, invoiceNumber: null, openQuestions: 0 };
    const kinds = (d: typeof receipt & { typeFirst?: boolean }) =>
      todoRow(item({ group: 'choice', kind: 'dossier', dossier: d }), on).actions.map((a) => a.kind);
    // The owner's own upload nobody typed: only typing checks it.
    expect(kinds({ ...receipt, typeFirst: true })).toEqual(['type_receipt', 'open']);
    // One that came by mail: either.
    expect(kinds(receipt)).toEqual(['type_receipt', 'ready', 'open']);
  });

  it('shows live look reasons on look drafts, keeping Book usable only for non-refusal notes', () => {
    const base = {
      id: 'fpp_2',
      version: 1,
      administrationId: 'fad_hold',
      invoiceNumber: '2027-0412',
      madeBy: 'rule',
      lines: [],
      problems: [],
      entryDate: '2027-04-10',
      description: 'Acme',
    } as unknown as FinanceProposal;

    const refused = todoRow(
      item({
        group: 'look',
        kind: 'draft',
        bankLine: line(),
        proposal: {
          ...base,
          refuses: true,
          lookReasons: [{ code: 'item_not_in_books', itemRef: 'fcp_1:2027-0412', side: 'payable' }],
        },
      }),
      ctx,
    );
    expect(refused.line).toContain('fin.look.item_not_in_books');
    expect(refused.actions.map((a) => a.kind)).toEqual(['open']);

    const reserved = todoRow(
      item({
        group: 'look',
        kind: 'draft',
        bankLine: line(),
        proposal: {
          ...base,
          refuses: false,
          lookReasons: [
            {
              code: 'another_draft_first',
              itemRef: 'fcp_1:2027-0412',
              side: 'payable',
              byProposalId: 'fpp_old',
              byEntryDate: '2027-04-08',
            },
          ],
        },
      }),
      ctx,
    );
    expect(reserved.line).toContain('fin.look.another_draft_first');
    expect(reserved.actions.map((a) => a.kind)).toEqual(['book', 'open']);
  });

  it('asks when a document arrived on its own line, opening the document, rather than naming a failed check', () => {
    const waiting = todoRow(
      item({
        group: 'look',
        kind: 'draft',
        dossier,
        proposal: {
          id: 'fpp_a',
          version: 1,
          administrationId: 'fad_hold',
          invoiceNumber: '2027-0412',
          madeBy: 'rule',
          lines: [],
          problems: [],
          entryDate: '2027-07-02',
          description: 'Acme',
          refuses: true,
        } as unknown as FinanceProposal,
        waitsOn: 'arrival',
      }),
      ctx,
    );
    expect(waiting.line).toBe('fin.todo.arrival');
    expect(waiting.actions).toEqual([{ kind: 'open', target: { dossierId: 'fds_1' } }]);
  });

  it('says a stopped business’s draft waits for routing, offering no Book', () => {
    const stopped = todoRow(
      item({
        group: 'look',
        kind: 'draft',
        dossier,
        proposal: {
          id: 'fpp_s',
          version: 1,
          administrationId: 'fad_hold',
          invoiceNumber: '2027-0412',
          madeBy: 'rule',
          lines: [],
          problems: [],
          entryDate: '2027-07-02',
          description: 'Acme',
          refuses: true,
          lookReasons: [{ code: 'business_stopped' }],
        } as unknown as FinanceProposal,
      }),
      ctx,
    );
    expect(stopped.line).toContain('fin.look.business_stopped');
    expect(stopped.actions.map((a) => a.kind)).not.toContain('book');
  });

  it('says Finance still looks up when a mailed document came in, asking the owner nothing', () => {
    const waiting = todoRow(
      item({
        group: 'look',
        kind: 'draft',
        dossier,
        proposal: {
          id: 'fpp_a',
          version: 1,
          administrationId: 'fad_hold',
          invoiceNumber: '2027-0412',
          madeBy: 'rule',
          lines: [],
          problems: [],
          entryDate: '2027-07-02',
          description: 'Acme',
          refuses: true,
        } as unknown as FinanceProposal,
        waitsOn: 'arrival_lookup',
      }),
      ctx,
    );
    expect(waiting.line).toBe('fin.todo.arrivalLookup');
    expect(waiting.actions).toEqual([{ kind: 'open', target: { dossierId: 'fds_1' } }]);
  });

  it('holds a draft the double check names with its two answers, even beside a problem', () => {
    const pair: SamePurchaseReason = {
      code: 'same_purchase',
      dossierId: 'fds_9',
      dossierVersion: 4,
      documentKind: 'receipt',
      counterpartyName: 'Corner Shop',
      invoiceNumber: null,
      documentDate: '2027-04-08',
      documentBooked: false,
      bankLineId: 'fbn_1',
      lineDate: '2027-04-10',
      amount: -139150,
      currency: 'EUR',
      costProposalId: 'fpp_cost',
      costVersion: 2,
      costPosted: false,
      canSame: true,
    };
    const base = {
      id: 'fpp_9',
      version: 1,
      administrationId: 'fad_hold',
      invoiceNumber: null,
      madeBy: 'rule',
      lines: [],
      problems: [],
      entryDate: '2027-04-10',
      description: 'Corner Shop',
      refuses: true,
      lookReasons: [pair],
    } as unknown as FinanceProposal;
    const held = todoRow(item({ group: 'look', kind: 'draft', bankLine: line(), proposal: base }), ctx);
    expect(held.line).toContain('fin.look.same_purchase');
    // The day is the screen's own format, never the raw date.
    const dayCtx = { ...ctx, dayShort: (d: string) => `day:${d}` };
    expect(
      todoRow(item({ group: 'look', kind: 'draft', bankLine: line(), proposal: base }), dayCtx).line,
    ).toContain('day:2027-04-10');
    expect(held.actions.map((a) => (a.kind === 'purchase_pair' ? a.answer : a.kind))).toEqual([
      'different',
      'same',
      'open',
    ]);
    const same = held.actions.find((a) => a.kind === 'purchase_pair' && a.answer === 'same');
    if (same?.kind !== 'purchase_pair') throw new Error('no Same purchase');
    expect(purchasePairBody(same)).toEqual({
      administrationId: 'fad_hold',
      dossierId: 'fds_9',
      dossierVersion: 4,
      bankLineId: 'fbn_1',
      cost: { proposalId: 'fpp_cost', version: 2 },
      answer: 'same',
    });

    // A booking Same purchase can't undo offers only Different purchase.
    const byHand = todoRow(
      item({
        group: 'look',
        kind: 'draft',
        bankLine: line(),
        proposal: { ...base, lookReasons: [{ ...pair, canSame: false }] },
      }),
      ctx,
    );
    expect(
      byHand.actions
        .filter((a) => a.kind === 'purchase_pair')
        .map((a) => a.kind === 'purchase_pair' && a.answer),
    ).toEqual(['different']);
    expect(byHand.line).toContain('fin.look.same_purchase.byHand');

    // A receipt's draft that still needs its account shows the hold and its buttons too.
    const withProblem = todoRow(
      item({
        group: 'look',
        kind: 'draft',
        proposal: { ...base, problems: ['choose_account'] },
      }),
      ctx,
    );
    expect(withProblem.line).toContain('fin.problem.choose_account');
    expect(withProblem.line).toContain('fin.look.same_purchase');
    expect(withProblem.actions.filter((a) => a.kind === 'purchase_pair')).toHaveLength(2);
  });

  it('reads origin subtitles while unedited, “changed by hand” once edited, and keeps legacy below minor 36', () => {
    const base = {
      id: 'fpp_3',
      version: 1,
      administrationId: 'fad_hold',
      invoiceNumber: null,
      madeBy: 'rule',
      lines: [],
      problems: [],
      entryDate: '2027-04-10',
      description: 'Fee',
      origin: { kind: 'answer', answer: 'vat' },
      edited: false,
    } as unknown as FinanceProposal;

    const answered = todoRow(
      item({
        group: 'ready',
        kind: 'draft',
        bankLine: line(),
        proposal: base,
        draftAccount: { code: '4610', name: 'Bank costs' },
      }),
      ctx,
    );
    expect(answered.line).toContain('fin.todo.origin.account');
    expect(answered.line).toContain('Bank costs');
    expect(answered.line).not.toContain('fin.todo.everyMonth');

    const edited = todoRow(
      item({
        group: 'ready',
        kind: 'draft',
        bankLine: line(),
        proposal: { ...base, edited: true, version: 2 },
      }),
      ctx,
    );
    expect(edited.line).toContain('fin.todo.origin.edited');

    const legacy = todoRow(item({ group: 'ready', kind: 'draft', bankLine: line(), proposal: base }), {
      ...ctx,
      guardsOn: false,
    });
    expect(legacy.line).toContain('fin.todo.everyMonth');
  });

  it('uses server draftAccount on dossier drafts without loading a chart, and handles bank-line notes', () => {
    const dossierDraft = todoRow(
      item({
        group: 'ready',
        kind: 'draft',
        dossier,
        proposal: {
          id: 'fpp_d',
          version: 1,
          administrationId: 'fad_hold',
          invoiceNumber: '2027-0412',
          madeBy: 'rule',
          lines: [],
          problems: [],
          entryDate: '2027-04-10',
          description: 'Acme',
        } as unknown as FinanceProposal,
        draftAccount: { code: '4500', name: 'Office costs' },
      }),
      ctx,
    );
    expect(dossierDraft.line).toContain('Office costs');

    const beforeStart = todoRow(
      item({
        group: 'look',
        kind: 'bank_line',
        bankLine: line({ notes: [{ code: 'before_start', canChangeStartDate: true }] }),
      }),
      ctx,
    );
    expect(beforeStart.line).toContain('fin.lineNote.before_start.canChange');
    expect(beforeStart.actions.map((a) => a.kind)).toEqual(['ignore']);

    const closed = todoRow(
      item({
        group: 'look',
        kind: 'bank_line',
        bankLine: line({ notes: [{ code: 'closed_period' }] }),
      }),
      ctx,
    );
    expect(closed.line).toContain('fin.lineNote.closed_period');
    expect(closed.actions.map((a) => a.kind)).toEqual(['open']);

    const settledOut = todoRow(
      item({
        group: 'choice',
        kind: 'bank_line',
        bankLine: line({ amount: -5000, notes: [{ code: 'settled_reference', itemRef: 'fcp_1:2027-001' }] }),
      }),
      ctx,
    );
    expect(settledOut.line).toContain('fin.lineNote.settled_out');
    expect(settledOut.actions.map((a) => a.kind)).toEqual(['propose', 'ignore']);

    const batchIn = todoRow(
      item({
        group: 'choice',
        kind: 'bank_line',
        bankLine: line({
          amount: 5000,
          notes: [
            { code: 'settled_reference', itemRef: 'fcp_1:2027-002' },
            { code: 'batch_line', transactionCount: 3 },
          ],
        }),
      }),
      ctx,
    );
    expect(batchIn.line).toContain('fin.lineNote.settled_in');
    expect(batchIn.line).toContain('fin.lineNote.batch_line');
    expect(batchIn.line).toContain('3');
  });

  it('opens a difference beside the accountant’s figures for its period', () => {
    const row = todoRow(
      item({
        kind: 'difference',
        difference: {
          id: 'fdf_1',
          administrationId: 'fad_hold',
          period: '2027-Q1',
          scope: 'vat_rubric',
          key: '5b',
          ours: 132300,
          theirs: 136800,
          status: 'open',
          explanation: null,
          explainedAt: null,
        },
      }),
      ctx,
    );
    expect(row.chip).toBe('accountant');
    expect(row.amount?.cents).toBe(-4500);
    expect(row.target).toEqual({
      tab: 'reports',
      search: { admin: 'fad_hold', report: 'compare', period: '2027-Q1' },
    });
  });

  it('shows the real reason and settling action for a ready dossier without a draft, and keeps today’s line for an older box', () => {
    const readyDossier = (noDraftReason?: FinanceTodoItem['noDraftReason']) =>
      todoRow(
        item({
          group: 'look',
          kind: 'dossier',
          administrationId: 'fad_hold',
          checksOk: true,
          dossier: { ...dossier, id: 'fds_ready_1', status: 'ready', openQuestions: 0 },
          ...(noDraftReason ? { noDraftReason } : {}),
        }),
        ctx,
      );

    // Older box (no `noDraftReason` sent): falls back to today's line.
    const older = readyDossier();
    expect(older.line).toBe('fin.todo.checkFails');
    expect(older.actions.map((a) => a.kind)).toEqual(['open']);

    // Waiting for ECB exchange rate.
    const ecb = readyDossier({ code: 'fx_rate', currency: 'USD', baseCurrency: 'EUR', wantsEcb: true });
    expect(ecb.line).toContain('fin.todo.noDraft.fxEcb');
    expect(ecb.line).toContain('USD');
    expect(ecb.line).toContain('EUR');
    expect(ecb.actions.map((a) => a.kind)).toEqual(['open']);

    // Needs manual exchange rate.
    const manualFx = readyDossier({ code: 'fx_rate', currency: 'ARS', baseCurrency: 'EUR' });
    expect(manualFx.line).toContain('fin.todo.noDraft.fxRate');
    expect(manualFx.line).toContain('ARS');
    expect(manualFx.actions.map((a) => a.kind)).toEqual(['open']);

    // Automatic rate too small / too large.
    expect(
      readyDossier({ code: 'fx_rate', currency: 'KRW', baseCurrency: 'EUR', rateProblem: 'too_small' }).line,
    ).toBe('fin.todo.noDraft.fxTooSmall');
    expect(
      readyDossier({ code: 'fx_rate', currency: 'USD', baseCurrency: 'EUR', rateProblem: 'too_large' }).line,
    ).toBe('fin.todo.noDraft.fxTooLarge');

    // Missing account role offers Settings link beside Open.
    const missingRole = readyDossier({ code: 'missing_role', role: 'payables' });
    expect(missingRole.line).toContain('fin.todo.noDraft.missingRole');
    expect(missingRole.line).toContain('fin.acc.role.payables');
    expect(missingRole.actions).toEqual([
      { kind: 'settings', administrationId: 'fad_hold' },
      { kind: 'open', target: { dossierId: 'fds_ready_1' } },
    ]);

    // Rejected draft, reversed booking, and waiting draft offer Propose a booking beside Open.
    for (const [code, key] of [
      ['rejected', 'fin.todo.noDraft.rejected'],
      ['reversed', 'fin.todo.noDraft.reversed'],
      ['drafting', 'fin.todo.noDraft.drafting'],
    ] as const) {
      const r = readyDossier({ code });
      expect(r.line).toBe(key);
      expect(r.actions).toEqual([
        { kind: 'propose_dossier', dossierId: 'fds_ready_1' },
        { kind: 'open', target: { dossierId: 'fds_ready_1' } },
      ]);
    }

    // Other ready-without-draft reasons open the document page.
    for (const [code, key] of [
      ['credit_link', 'fin.todo.noDraft.creditLink'],
      ['kind', 'fin.todo.noDraft.kind'],
      ['amounts', 'fin.todo.noDraft.amounts'],
      ['issue_date', 'fin.todo.noDraft.issueDate'],
      ['ai_unconfirmed', 'fin.todo.noDraft.aiUnconfirmed'],
    ] as const) {
      const r = readyDossier({ code });
      expect(r.line).toBe(key);
      expect(r.actions.map((a) => a.kind)).toEqual(['open']);
    }

    // Foreign receipt with a suggested ECB or bank-line rate gets a one-tap use_rate action first.
    const receiptDossier = {
      ...dossier,
      id: 'fds_rc_fx',
      kind: 'receipt' as const,
      status: 'ready' as const,
      currency: 'USD',
      totalGross: 2000,
    };
    const ecbSuggested = todoRow(
      item({
        group: 'look',
        kind: 'dossier',
        administrationId: 'fad_hold',
        dossier: receiptDossier,
        noDraftReason: { code: 'fx_rate', currency: 'USD', baseCurrency: 'EUR', wantsEcb: false },
        suggestedRate: { source: 'ecb', currency: 'USD', rate: '0.87', date: '2026-11-02' },
      }),
      { ...ctx, receiptsOn: true, ratesBeforeStartOn: true },
    );
    expect(ecbSuggested.line).toContain('fin.todo.noDraft.fxRateSuggest');
    expect(ecbSuggested.actions.map((a) => a.kind)).toEqual(['use_rate', 'open']);
    expect(ecbSuggested.actions[0]).toMatchObject({
      kind: 'use_rate',
      dossierId: 'fds_rc_fx',
      baseCurrency: 'EUR',
      suggestedRate: { source: 'ecb', rate: '0.87', date: '2026-11-02' },
    });

    const bankSuggested = todoRow(
      item({
        group: 'look',
        kind: 'dossier',
        administrationId: 'fad_hold',
        dossier: receiptDossier,
        noDraftReason: { code: 'fx_rate', currency: 'USD', baseCurrency: 'EUR', wantsEcb: false },
        suggestedRate: {
          source: 'bank_line',
          currency: 'USD',
          rate: '0.92',
          bankAmount: 1840,
          bankLineId: 'fbn_eur',
        },
      }),
      { ...ctx, receiptsOn: true, ratesBeforeStartOn: true },
    );
    expect(bankSuggested.line).toContain('fin.dos.fx.bankTook');
    expect(bankSuggested.line).toContain('1840');
    expect(bankSuggested.actions.map((a) => a.kind)).toEqual(['use_rate', 'open']);

    // A payment that waits under the receipt is still said beside the one-tap rate.
    const withPayment = todoRow(
      item({
        group: 'look',
        kind: 'dossier',
        administrationId: 'fad_hold',
        dossier: receiptDossier,
        noDraftReason: { code: 'fx_rate', currency: 'USD', baseCurrency: 'EUR', wantsEcb: false },
        suggestedRate: { source: 'ecb', currency: 'USD', rate: '0.87', date: '2026-11-02' },
        paymentsHere: 1,
      }),
      { ...ctx, receiptsOn: true, ratesBeforeStartOn: true },
    );
    expect(withPayment.paymentsHere).toBe(1);
    expect(withPayment.line).toContain('fin.todo.paymentsHere');
    expect(withPayment.actions.map((a) => a.kind)).toEqual(['use_rate', 'open']);

    // Older box (ratesBeforeStartOn: false): omits the suggestion action.
    const olderReceipt = todoRow(
      item({
        group: 'look',
        kind: 'dossier',
        administrationId: 'fad_hold',
        dossier: receiptDossier,
        noDraftReason: { code: 'fx_rate', currency: 'USD', baseCurrency: 'EUR', wantsEcb: false },
        suggestedRate: { source: 'ecb', currency: 'USD', rate: '0.87', date: '2026-11-02' },
      }),
      { ...ctx, receiptsOn: true, ratesBeforeStartOn: false },
    );
    expect(olderReceipt.actions.map((a) => a.kind)).not.toContain('use_rate');
  });
});

describe('a payment and the one invoice it pays', () => {
  const invoiceDraft = {
    id: 'fpp_inv',
    version: 2,
    administrationId: 'fad_hold',
    dossierId: 'fds_1',
    bankLineId: null,
    invoiceNumber: '2027-0412',
    madeBy: 'rule',
    lines: [],
    problems: [],
    entryDate: '2027-04-09',
    description: 'Acme',
  } as unknown as FinanceProposal;
  const draftPair = {
    bankLine: line(),
    dossier: { ...dossier, administrationId: 'fad_hold', status: 'proposed' as const },
    proposal: { id: 'fpp_inv', version: 2 },
    item: null,
  };
  const bookPair = {
    kind: 'book_pair',
    bankLineId: 'fbn_1',
    proposal: { id: 'fpp_inv', expectedVersion: 2 },
    item: null,
  };

  it('books a ready invoice draft with its payment in one tap, Book staying beside it', () => {
    const row = todoRow(
      item({ group: 'ready', kind: 'draft', dossier, proposal: invoiceDraft, pair: draftPair }),
      ctx,
    );
    expect(row.actions).toEqual([bookPair, { kind: 'book', proposal: { id: 'fpp_inv', version: 2 } }]);
    expect(row.line).toContain('fin.todo.pairPaid');
  });

  it('offers the same tap on the payment’s row instead of “book this document first”', () => {
    const row = todoRow(
      item({
        kind: 'bank_line',
        bankLine: line({ canPaysItem: true }),
        related: { dossier, bankLine: null },
        pair: draftPair,
      }),
      { ...ctx, paysItemOn: true },
    );
    expect(row.actions.map((a) => a.kind)).toEqual(['book_pair', 'open']);
    expect(row.actions[0]).toEqual(bookPair);
    expect(row.line).toContain('fin.todo.pairDraft');
    expect(row.line).toContain('2027-0412');
  });

  it('books the payment of a booked invoice first among the line’s answers, naming its number', () => {
    const row = todoRow(
      item({
        group: 'choice',
        kind: 'bank_line',
        bankLine: line({ canPaysItem: true }),
        pair: {
          bankLine: line(),
          dossier: null,
          proposal: null,
          item: { itemRef: 'fcp_1:2027-0412', side: 'payable', open: 139150 },
        },
      }),
      { ...ctx, paysItemOn: true },
    );
    expect(row.actions[0]).toEqual({
      kind: 'book_pair',
      bankLineId: 'fbn_1',
      proposal: null,
      item: { itemRef: 'fcp_1:2027-0412', side: 'payable', open: 139150 },
    });
    expect(row.actions.map((a) => a.kind)).toContain('pays_item');
    expect(row.line).toContain('fin.todo.pairItem');
    expect(row.line).toContain('2027-0412');
  });

  it('books and opens the booked invoice a payment pays, not an older one of the same amount', () => {
    const booked = { ...dossier, id: 'fds_booked', invoiceNumber: '2027-0499', status: 'booked' as const };
    const row = todoRow(
      item({
        group: 'choice',
        kind: 'bank_line',
        bankLine: line({ canPaysItem: true }),
        related: { dossier, bankLine: null },
        pair: {
          bankLine: line(),
          dossier: booked,
          proposal: null,
          item: { itemRef: 'fcp_1:2027-0499', side: 'payable', open: 139150 },
        },
      }),
      { ...ctx, paysItemOn: true },
    );
    expect(row.actions[0]?.kind).toBe('book_pair');
    expect(row.line).toContain('fin.todo.pairItem');
    expect(row.line).not.toContain('fin.todo.probably');
    expect(row.target).toEqual({ dossierId: 'fds_booked' });
  });

  it('says a payment pays an invoice when the invoice has no number to name', () => {
    const row = todoRow(
      item({
        group: 'choice',
        kind: 'bank_line',
        bankLine: line({ canPaysItem: true }),
        pair: {
          bankLine: line(),
          dossier: null,
          proposal: null,
          item: { itemRef: 'fcp_1:~a1b2c3', side: 'payable', open: 139150 },
        },
      }),
      { ...ctx, paysItemOn: true },
    );
    expect(row.line).toContain('fin.todo.pairItemUnnamed');
  });

  it('says a payment pays an invoice ready to book when the invoice has no number, never naming its party as one', () => {
    const row = todoRow(
      item({
        kind: 'bank_line',
        bankLine: line({ canPaysItem: true }),
        pair: { ...draftPair, dossier: { ...draftPair.dossier, invoiceNumber: null } },
      }),
      { ...ctx, paysItemOn: true },
    );
    expect(row.line).toContain('fin.todo.pairDraftUnnamed');
  });

  it('keeps a payment of an imported invoice off an older document of the same amount', () => {
    const row = todoRow(
      item({
        group: 'choice',
        kind: 'bank_line',
        bankLine: line({ canPaysItem: true }),
        related: { dossier, bankLine: null },
        pair: {
          bankLine: line(),
          dossier: null,
          proposal: null,
          item: { itemRef: 'fcp_1:OB-2026-17', side: 'payable', open: 139150 },
        },
      }),
      { ...ctx, paysItemOn: true },
    );
    expect(row.target).toMatchObject({ tab: 'bank' });
    expect(row.actions.find((a) => a.kind === 'pays_item')).toMatchObject({ relatedDossier: null });
  });

  it('says on “Which business?” whose account paid, without a “Probably” for the same business', () => {
    const row = todoRow(
      item({
        group: 'choice',
        question: question('choose_administration'),
        dossier,
        suggestedAdministrationId: 'fad_trade',
        paidFrom: { administrationId: 'fad_trade', bankLine: line({ administrationId: 'fad_trade' }) },
      }),
      ctx,
    );
    expect(row.line).toContain('fin.todo.paidFrom');
    expect(row.line).toContain('Example Trading');
    expect(row.line).not.toContain('fin.todo.probably');
    expect(row.actions.find((a) => a.kind === 'route' && a.suggested)).toMatchObject({
      administrationId: 'fad_trade',
    });
    // Money that came in was paid into the business's account.
    const sale = todoRow(
      item({
        group: 'choice',
        question: question('choose_administration'),
        dossier,
        paidFrom: {
          administrationId: 'fad_trade',
          bankLine: line({ administrationId: 'fad_trade', amount: 139150 }),
        },
      }),
      ctx,
    );
    expect(sale.line).toContain('fin.todo.paidInto');
  });
});

describe('a booked invoice and the one payment that waits under it', () => {
  /** A made-up card payment in the shape the bank writes it, without a name of its own. */
  const cardWords =
    'VOORBEELD PRINT UTRECHT NLD 08-04-2027 10:42 TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001 TRANSACTION NO.: I1';
  const paidBy = {
    id: 'fbn_card',
    administrationId: 'fad_hold',
    bookingDate: '2027-04-10',
    amount: -139150,
    currency: 'EUR',
    counterpartyName: null,
    description: cardWords,
  };
  const ask = (over: Partial<FinanceItemAsk> = {}): FinanceItemAsk => ({
    itemRef: 'cp_1:2027-0412',
    dossierId: 'fds_1',
    documentKind: 'purchase_invoice',
    counterpartyName: 'Voorbeeld Print B.V.',
    invoiceNumber: '2027-0412',
    documentDate: '2027-04-01',
    dueDate: '2027-04-15',
    open: 139150,
    currency: 'EUR',
    ownMoney: null,
    ownMoneyBlocked: null,
    cashAccount: null,
    canNotReceipt: false,
    fuelVat: null,
    putOff: false,
    paidBy,
    ...over,
  });
  const itemPair = {
    bankLine: line({ id: 'fbn_card', counterpartyName: null, description: cardWords }),
    dossier: null,
    proposal: null,
    item: { itemRef: 'cp_1:2027-0412', side: 'payable' as const, open: 139150 },
  };
  const askRow = (fields: Partial<FinanceTodoItem>) =>
    todoRow(item({ key: 'i:fds_1', group: 'choice', kind: 'item', itemAsk: ask(), ...fields }), ctx);

  it('books it in one press, named by the card’s day, the picker beside it', () => {
    const row = askRow({ pair: itemPair, paymentsHere: 1 });
    expect(row.actions.map((a) => a.kind)).toEqual(['book_pair', 'pays_item', 'open']);
    expect(row.actions[0]).toEqual({
      kind: 'book_pair',
      bankLineId: 'fbn_card',
      proposal: null,
      item: itemPair.item,
    });
    expect(row.line).toContain('fin.item.paidByCardOn');
    expect(row.line).toContain('2027-04-08');
    // The row names its one payment itself: no “its payment is here too” after it.
    expect(row.line).not.toContain('fin.todo.paymentsHere');
    expect(row.paymentsHere).toBe(1);
  });

  it('names a transfer by its booking day, and a receipt gets no picker', () => {
    const transfer = {
      ...paidBy,
      counterpartyName: 'Voorbeeld Print B.V.',
      description: 'Factuur 2027-0412',
    };
    const row = askRow({
      itemAsk: ask({ documentKind: 'receipt', paidBy: transfer }),
      pair: { ...itemPair, bankLine: line({ id: 'fbn_card' }) },
    });
    expect(row.line).toContain('fin.item.paidOn');
    expect(row.line).toContain('2027-04-10');
    expect(row.actions.map((a) => a.kind)).toEqual(['book_pair', 'open']);
  });

  it('keeps the picker alone when the payment isn’t certain, as an older box sends it', () => {
    const row = askRow({ paymentsHere: 1 });
    expect(row.actions.map((a) => a.kind)).toEqual(['pays_item', 'open']);
    expect(row.line).toContain('fin.item.paidByInvoice');
  });

  it('names a nameless card payment’s row by the shop its words name', () => {
    const row = todoRow(
      item({
        kind: 'bank_line',
        group: 'choice',
        bankLine: line({ counterpartyName: null, description: cardWords }),
      }),
      ctx,
    );
    expect(row.title).toContain('VOORBEELD PRINT UTRECHT');
    expect(row.title).not.toContain('fin.bank.unknownWho');
  });
});

describe('the header’s picker', () => {
  const list = admins as unknown as FinanceAdministration[];

  it('offers every business together except where one is always shown, and staging only on To do and Documents', () => {
    expect(pickerRules('overview')).toEqual({ all: true, staging: false });
    expect(pickerRules('todo')).toEqual({ all: true, staging: true });
    expect(pickerRules('documents')).toEqual({ all: true, staging: true });
    expect(pickerRules('bank')).toEqual({ all: true, staging: false });
    expect(pickerRules('reports')).toEqual({ all: false, staging: false });
    expect(pickerRules('import')).toEqual({ all: false, staging: false });
  });

  it('shows the chosen business on Reports, else the list’s first', () => {
    expect(shownBusiness(list, 'fad_hold')?.id).toBe('fad_hold');
    expect(shownBusiness(list, undefined)?.id).toBe(list[0]?.id);
    expect(shownBusiness(list, 'staging')?.id).toBe(list[0]?.id);
    expect(shownBusiness([], undefined)).toBeNull();
  });

  it('keeps the business across tabs, and what waits for one only where it is offered', () => {
    expect(keptSearch('bank', { admin: 'fad_hold', reason: 'unreadable' })).toEqual({ admin: 'fad_hold' });
    expect(keptSearch('documents', { admin: 'staging' })).toEqual({ admin: 'staging' });
    expect(keptSearch('overview', { admin: 'staging' })).toEqual({});
  });
});

describe('one main button per row', () => {
  const kinds = (b: ReturnType<typeof rowButtons>) => ({
    primary: b.primary?.kind ?? null,
    more: b.more.map((a) => a.kind),
  });
  const open: TodoAction = { kind: 'open', target: { dossierId: 'fds_1' } };
  const route = (administrationId: string, suggested = false): TodoAction => ({
    kind: 'route',
    dossierId: 'fds_1',
    administrationId,
    label: administrationId,
    suggested,
  });

  it('makes the likely business the main button, else one Choose… with every business', () => {
    const likely = rowButtons([
      route('fad_hold'),
      route('fad_trade', true),
      { kind: 'private', dossierId: 'fds_1' },
    ]);
    expect(likely.primary).toMatchObject({ kind: 'route', administrationId: 'fad_trade' });
    expect(kinds(likely).more).toEqual(['route', 'private']);
    const none = rowButtons([route('fad_hold'), route('fad_trade'), open]);
    expect(none.primary).toMatchObject({ kind: 'choose', routes: [{ administrationId: 'fad_hold' }, {}] });
    expect(kinds(none).more).toEqual(['open']);
  });

  it('puts the strongest answer first, “What was this for?” before Pays an invoice, Open before Not to book', () => {
    const bank = line();
    expect(
      kinds(
        rowButtons([
          { kind: 'quick_answer', bankLine: bank },
          { kind: 'book', proposal: { id: 'fpr_1', version: 1 } },
          open,
        ]),
      ),
    ).toEqual({ primary: 'book', more: ['quick_answer', 'open'] });
    expect(
      kinds(
        rowButtons([
          { kind: 'pays_item', bankLine: bank },
          { kind: 'quick_answer', bankLine: bank },
          { kind: 'ignore', bankLineId: bank.id },
        ]),
      ).primary,
    ).toBe('quick_answer');
    expect(kinds(rowButtons([{ kind: 'ignore', bankLineId: bank.id }, open]))).toEqual({
      primary: 'open',
      more: ['ignore'],
    });
    expect(rowButtons([])).toEqual({ primary: null, more: [] });
  });
});

describe('a payment on the Bank tab', () => {
  const facts = (over: Partial<BankLineFacts> = {}): BankLineFacts => ({
    line: line({ canAnswer: true, canPaysItem: true }),
    proposal: null,
    invoice: null,
    suspense: 'for_accountant',
    business: 'Voorbeeld Holding',
    ready: false,
    choices: true,
    canOwnTransfer: true,
    ownTransferNote: false,
    alreadyBookedNote: false,
    blocked: false,
    paysItemOn: true,
    answersOn: true,
    receiptsOn: true,
    ...over,
  });
  const draft = { id: 'fpr_1', version: 2, status: 'draft' } as FinanceProposal;

  it('takes To do’s answers, with the Bank tab’s ways out under ⋯', () => {
    const b = rowButtons(bankLineActions(facts()));
    expect(b.primary?.kind).toBe('quick_answer');
    expect(b.more.map((a) => a.kind)).toEqual([
      'pays_item',
      'add_receipt',
      'suspense_answer',
      'propose',
      'own_transfer',
      'ignore',
    ]);
  });

  it('books a ready draft in one press, its other ways out under ⋯ when it needs them', () => {
    const ready = facts({ proposal: draft, ready: true, choices: false, line: line() });
    expect(rowButtons(bankLineActions(ready))).toEqual({
      primary: { kind: 'book', proposal: { id: 'fpr_1', version: 2 } },
      more: [],
    });
    const refused = rowButtons(bankLineActions({ ...ready, choices: true }));
    expect(refused.primary?.kind).toBe('book');
    expect(refused.more.map((a) => a.kind)).toEqual(['own_transfer', 'edit_draft', 'reject', 'ignore']);
  });

  it('offers only Not to book first on a transfer booked already, and Restore once left out', () => {
    const booked = bankLineActions(facts({ alreadyBookedNote: true, line: line() }));
    expect(booked.map((a) => a.kind)).toEqual(['ignore', 'own_transfer', 'propose']);
    expect(bankLineActions(facts({ line: line({ status: 'ignored' }) }))).toEqual([
      { kind: 'restore', bankLineId: 'fbn_1' },
    ]);
    // Before the books: nothing to book with, only Not to book.
    expect(
      bankLineActions(facts({ blocked: true, canOwnTransfer: false, line: line() })).map((a) => a.kind),
    ).toEqual(['ignore']);
  });
});

describe('a payment that waits for its invoice', () => {
  const waiting = item({
    group: 'choice',
    kind: 'bank_line',
    bankLine: line({ canAnswer: true, canPaysItem: true }),
    paymentHint: {
      bankLineId: 'fbn_1',
      last: null,
      rule: null,
      invoice: { name: 'Voorbeeld Hosting B.V.', asksOn: '2027-04-24' },
    },
  });
  const on = { ...ctx, answersOn: true, paysItemOn: true, receiptsOn: true, today: '2027-05-01' };

  it('keeps Add the invoice as the main button, and There is no invoice under ⋯', () => {
    const { primary, more } = rowButtons(todoRow(waiting, on).actions);
    expect(primary).toMatchObject({ kind: 'add_receipt', label: 'fin.pr.addInvoice' });
    expect(more).toContainEqual(expect.objectContaining({ kind: 'quick_answer', label: 'fin.pr.noInvoice' }));
  });

  it('still answers “What was this for?” first on a payment that only might pay an invoice', () => {
    const bank = line();
    expect(
      rowButtons([
        { kind: 'add_receipt', bankLine: bank },
        { kind: 'quick_answer', bankLine: bank },
      ]).primary?.kind,
    ).toBe('quick_answer');
  });
});

describe('a row as one card of the walk', () => {
  const bank = line();
  const open: TodoAction = { kind: 'open', target: { tab: 'bank', search: {} } };
  const kinds = (b: ReturnType<typeof reviewButtons>) => ({
    big: b.big.map((a) => a.kind),
    more: b.more.map((a) => a.kind),
  });

  it('shows the main answer and at most two others big, and puts the ones that set aside under More answers', () => {
    const b = reviewButtons([
      { kind: 'pays_item', bankLine: bank },
      { kind: 'add_receipt', bankLine: bank },
      { kind: 'quick_answer', bankLine: bank },
      { kind: 'suspense_answer', bankLineId: bank.id, answer: 'for_accountant', expectedDraft: null },
      { kind: 'ignore', bankLineId: bank.id },
      open,
    ]);
    expect(kinds(b)).toEqual({
      big: ['quick_answer', 'pays_item', 'add_receipt'],
      more: ['suspense_answer', 'ignore'],
    });
  });

  it('never shows Reject, Not an invoice or Private big beside the main answer', () => {
    const b = reviewButtons([
      { kind: 'book', proposal: { id: 'fpr_1', version: 1 } },
      { kind: 'reject', proposal: { id: 'fpr_1', version: 1 } },
      { kind: 'not_invoice', dossierId: 'fds_1' },
      { kind: 'private', dossierId: 'fds_1' },
      open,
    ]);
    expect(kinds(b)).toEqual({ big: ['book'], more: ['reject', 'not_invoice', 'private'] });
  });

  it('shows the businesses big when none is the likely one, up to three', () => {
    const route = (administrationId: string): TodoAction => ({
      kind: 'route',
      dossierId: 'fds_1',
      administrationId,
      label: administrationId,
      suggested: false,
    });
    const b = reviewButtons([
      route('fad_a'),
      route('fad_b'),
      route('fad_c'),
      route('fad_d'),
      { kind: 'private', dossierId: 'fds_1' },
    ]);
    expect(b.big.map((a) => (a.kind === 'route' ? a.administrationId : a.kind))).toEqual([
      'fad_a',
      'fad_b',
      'fad_c',
    ]);
    expect(kinds(b).more).toEqual(['route', 'private']);
  });
});

describe('a difference with the accountant, in plain words', () => {
  const difference = (scope: 'account' | 'vat_rubric', key: string) =>
    item({
      kind: 'difference',
      difference: {
        id: 'fdf_1',
        administrationId: 'fad_hold',
        period: '2027-Q1',
        scope,
        key,
        ours: 132300,
        theirs: 136800,
        status: 'open',
        explanation: null,
        explainedAt: null,
      },
    });

  it('names a box of the VAT return by its line on the return, without its number', () => {
    const row = todoRow(difference('vat_rubric', '5b'), ctx);
    expect(row.line).toContain('fin.rub.5b');
    expect(row.line).not.toContain('"key"');
    expect(row.line).not.toContain('fin.todo.diff.vat_rubric');
    const turnover = todoRow(difference('vat_rubric', '1a.base'), ctx);
    expect(turnover.line).toContain('fin.rub.1a');
    expect(turnover.line).toContain('fin.rep.col.turnover');
  });

  it('names an account by its plain name once the chart is read, and never by its number while numbers are off', () => {
    const named = todoRow(difference('account', '1520'), {
      ...ctx,
      account: (_admin, code) => (code === '1520' ? { name: 'VAT to claim back', type: 'asset' } : null),
      accountName: (a) => `plain:${a.name}`,
    });
    expect(named.line).toContain('plain:VAT to claim back');
    expect(named.line).not.toContain('1520');
    const unread = todoRow(difference('account', '1520'), { ...ctx, accountNumbers: false });
    expect(unread.line).not.toContain('1520');
    expect(unread.line).toContain('fin.todo.diff.category');
    // With account numbers on, the number may show.
    const numbers = todoRow(difference('account', '1520'), { ...ctx, accountNumbers: true });
    expect(numbers.line).toContain('1520');
  });

  it('says which side each row is, so an account and its line on the return don’t read as one row twice', () => {
    const books = todoRow(difference('account', '1520'), {
      ...ctx,
      account: () => ({ name: 'VAT to claim back', type: 'asset' }),
    });
    expect(books.line).toContain('fin.todo.diff.books');
    expect(books.line).not.toContain('fin.todo.diff.return');
    const vatReturn = todoRow(difference('vat_rubric', '5b'), ctx);
    expect(vatReturn.line).toContain('fin.todo.diff.return');
    expect(vatReturn.line).toContain('fin.rub.5b');
    expect(vatReturn.line).not.toContain('fin.todo.diff.books');
  });
});

describe('a finding of the accountant’s documents', () => {
  const finding: FinanceAccountantFinding = {
    key: 'vat_differs:2026-Q1',
    administrationId: 'fad_hold',
    kind: 'vat_differs',
    topic: 'vat',
    period: { from: '2026-01-01', to: '2026-03-31' },
    periodKey: '2026-Q1',
    fiscalYear: null,
    ours: 136100,
    theirs: 131600,
    difference: 4500,
    currency: 'EUR',
    rows: [],
    fileIds: ['faf_q1'],
    groupId: null,
    suggestion: 'use_reference_vat',
    digest: 'd1',
    state: 'open',
  };
  const row = (over: Partial<FinanceAccountantFinding> = {}) =>
    todoRow(item({ kind: 'accountant', accountantFinding: { ...finding, ...over } }), ctx);

  it('offers its suggestion first, putting it away in the menu, and opens its document', () => {
    const r = row();
    expect(r.chip).toBe('accountant');
    expect(r.amount).toEqual({ cents: 4500, currency: 'EUR' });
    expect(r.target).toEqual({
      tab: 'reports',
      search: { admin: 'fad_hold', report: 'from_accountant', file: 'faf_q1' },
    });
    const { primary, more } = rowButtons(row({ suggestion: 'add_tax_assessment' }).actions);
    expect(primary?.kind).toBe('accountant_apply');
    expect(more.map((a) => a.kind)).toEqual(['accountant_dismiss', 'open']);
  });

  it('opens the document to take the accountant’s VAT figures, where replacing the kept ones is explained', () => {
    const { primary, more } = rowButtons(row().actions);
    expect(primary?.kind).toBe('open');
    expect(more.map((a) => a.kind)).toEqual(['accountant_dismiss']);
  });

  it('opens before putting away when it only asks the owner to look', () => {
    const { primary, more } = rowButtons(row({ suggestion: null, difference: null }).actions);
    expect(primary?.kind).toBe('open');
    expect(more.map((a) => a.kind)).toEqual(['accountant_dismiss']);
    expect(row({ difference: null }).amount).toBeNull();
  });

  it('offers no press once done', () => {
    expect(row({ state: 'done' }).actions.map((a) => a.kind)).toEqual(['open']);
  });

  it('opens the return of a dividend tax payment that differs, and its payment from the menu', () => {
    const paid = {
      key: 'dividend_tax_paid_differs:2026-01-15',
      kind: 'dividend_tax_paid_differs' as const,
      topic: 'dividend_tax' as const,
      period: { from: '2026-01-15', to: '2026-01-15' },
      periodKey: null,
      fiscalYear: 2026,
      ours: 120000,
      theirs: 150000,
      difference: -30000,
      fileIds: ['faf_div'],
      bankLineIds: ['fbn_div1', 'fbn_div2'],
      suggestion: null,
    };
    const r = row(paid);
    expect(r.title).toContain('fin.acd.find.dividend_tax_paid_differs');
    expect(r.line).toContain('fin.acd.paid');
    expect(r.amount).toEqual({ cents: -30000, currency: 'EUR' });
    expect(r.target).toEqual({
      tab: 'reports',
      search: { admin: 'fad_hold', report: 'from_accountant', file: 'faf_div' },
    });
    const { primary, more } = rowButtons(r.actions);
    expect(primary).toMatchObject({ kind: 'open', target: r.target });
    expect(more).toEqual([
      expect.objectContaining({ kind: 'accountant_dismiss' }),
      {
        kind: 'open',
        target: { tab: 'bank', search: { admin: 'fad_hold', payment: 'fbn_div1' } },
        what: 'payment',
      },
    ]);
    // The walk keeps the payment under More answers, never as its main button.
    const walk = reviewButtons(r.actions);
    expect(walk.big).toEqual([]);
    expect(walk.more.map((a) => (a.kind === 'open' ? `open:${a.what}` : a.kind))).toEqual([
      'accountant_dismiss',
      'open:payment',
    ]);
    // No payment found: only the return to open.
    const { bankLineIds: _lines, ...noPayment } = paid;
    const unpaid = row({ ...noPayment, kind: 'dividend_tax_unpaid', ours: 0, difference: -150000 });
    expect(unpaid.actions.map((a) => a.kind)).toEqual(['accountant_dismiss', 'open']);
  });
});
