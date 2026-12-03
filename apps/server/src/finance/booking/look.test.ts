import type { DraftLookReasonCode } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { otherOwnAccount } from '../bank/own-accounts';
import {
  bankDraftItemSettlements,
  checkBankDraftItem,
  checkBankLineFits,
  checkCreditLinkFits,
  checkDossierFits,
} from '../ledger/fits';
import { checkLineLinksPure } from '../ledger/links';
import { isBankBooking } from '../ledger/problems';
import { isManualHandWork } from './drafts';
import {
  evaluateDraftLook,
  filterDraftLookReasons,
  type LookBankAccount,
  type LookBankLine,
  type LookDraft,
  type LookJournalItem,
  type LookSnapshot,
} from './look';
import { itemReservationKey, reserveOpenItems } from './reservations';

const BURROW = 'brw_test';
const ADMIN = 'fad_a';
const OTHER_ADMIN = 'fad_b';
const CP_1 = 'fcp_1';
const CP_2 = 'fcp_2';
const BANK_ACC = 'fba_1';
const LINE_1 = 'fbl_1';
const DOSSIER_1 = 'fds_1';
const DOC_1 = 'fdoc_1';

function line(overrides: Partial<LookDraft['lines'][number]> = {}): LookDraft['lines'][number] {
  return {
    accountCode: '1100',
    debit: 0,
    credit: 0,
    description: 'Payment',
    vatCode: null,
    vatRate: null,
    vatBase: null,
    sourceCurrency: null,
    sourceAmount: null,
    fxRate: null,
    fxSource: null,
    counterpartyId: null,
    itemRef: null,
    documentId: null,
    bankLineId: null,
    ...overrides,
  };
}

function bankAccount(overrides: Partial<LookBankAccount> = {}): LookBankAccount {
  return {
    id: BANK_ACC,
    adminId: ADMIN,
    iban: 'NL01BANK0123456789',
    name: 'Main bank',
    currency: 'EUR',
    accountId: 'fac_bank',
    accountCode: '1100',
    accountType: 'asset',
    accountRole: 'bank',
    hasStatements: true,
    ...overrides,
  };
}

function bankLine(overrides: Partial<LookBankLine> = {}): LookBankLine {
  return {
    id: LINE_1,
    adminId: ADMIN,
    bankAccountId: BANK_ACC,
    bookingDate: '2026-04-10',
    amount: -10_000,
    currency: 'EUR',
    counterpartyName: 'Supplier One',
    counterpartyIban: 'NL02BANK0987654321',
    description: 'INV-100',
    endToEndId: null,
    transactionCount: 1,
    status: 'proposed',
    proposalId: 'fpr_1',
    ...overrides,
  };
}

function bankDraft(overrides: Partial<LookDraft> = {}): LookDraft {
  return {
    id: 'fpr_1',
    burrowId: BURROW,
    adminId: ADMIN,
    dossierId: null,
    bankLineId: LINE_1,
    kind: 'payment',
    status: 'draft',
    version: 1,
    entryDate: '2026-04-10',
    counterpartyId: CP_1,
    invoiceNumber: 'INV-100',
    lines: [
      line({ accountCode: '1100', credit: 10_000, bankLineId: LINE_1 }),
      line({ accountCode: '1600', debit: 10_000, counterpartyId: CP_1, itemRef: `${CP_1}:INV-100` }),
    ],
    madeBy: 'rule',
    origin: { kind: 'match' },
    edited: false,
    linesBy: 'rule',
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<LookSnapshot> = {}): LookSnapshot {
  const acc = bankAccount();
  const bl = bankLine();
  const itemKey = itemReservationKey(ADMIN, 'payable', `${CP_1}:INV-100`);
  const defaultItem: LookJournalItem = {
    adminId: ADMIN,
    side: 'payable',
    itemRef: `${CP_1}:INV-100`,
    open: 10_000,
    counterpartyId: CP_1,
    documentCount: 1,
  };
  return {
    baseCurrencyByAdmin: new Map([
      [ADMIN, 'EUR'],
      [OTHER_ADMIN, 'EUR'],
    ]),
    accountRolesByAdmin: new Map([
      [
        ADMIN,
        new Map<string, string | null>([
          ['1100', 'bank'],
          ['1300', 'receivables'],
          ['1600', 'payables'],
          ['4900', 'bank_costs'],
          ['4000', null],
        ]),
      ],
    ]),
    bankLines: new Map([[bl.id, bl]]),
    bankAccounts: new Map([[acc.id, acc]]),
    ownIbansByAdmin: new Map([[ADMIN, new Map([[acc.iban, acc]])]]),
    journalItems: new Map([[itemKey, defaultItem]]),
    reservations: { byItem: new Map(), takenByOlder: new Map() },
    settledItems: [],
    counterpartiesByIban: new Map(),
    counterpartiesById: new Map([
      [CP_1, { id: CP_1, name: 'Supplier One', ibans: ['NL02BANK0987654321'] }],
      [CP_2, { id: CP_2, name: 'Other Party', ibans: ['NL03BANK0555555555'] }],
    ]),
    dossiers: new Map(),
    links: {
      knownCounterpartyIds: new Set([CP_1, CP_2]),
      itemAdminIds: new Map([[`${CP_1}:INV-100`, new Set([ADMIN])]]),
      dossierDocumentIds: new Map(),
      businessDocumentIds: new Map([[ADMIN, new Set([DOC_1])]]),
    },
    ...overrides,
  };
}

describe('evaluateDraftLook', () => {
  it('returns clean when a bank-line match draft fits its line and open item', () => {
    const out = evaluateDraftLook(bankDraft(), makeSnapshot());
    expect(out).toEqual({ refuses: false, reasons: [], readyNotes: [] });
  });

  it('refuses when the referenced item is not in the journal (`item_not_in_books`)', () => {
    const snapshot = makeSnapshot({ journalItems: new Map() });
    const out = evaluateDraftLook(bankDraft(), snapshot);
    expect(out.refuses).toBe(true);
    expect(out.reasons).toEqual([{ code: 'item_not_in_books', itemRef: `${CP_1}:INV-100`, side: 'payable' }]);
  });

  it('refuses when the item is settled or open in the wrong direction, except manual hand work on wrong direction', () => {
    const key = itemReservationKey(ADMIN, 'payable', `${CP_1}:INV-100`);
    const overCredited = makeSnapshot({
      journalItems: new Map([
        [
          key,
          { adminId: ADMIN, side: 'payable', itemRef: `${CP_1}:INV-100`, open: -5_000, counterpartyId: CP_1 },
        ],
      ]),
    });

    // Edited match draft: refused.
    const editedMatch = evaluateDraftLook(
      bankDraft({ edited: true, madeBy: 'person', linesBy: 'person' }),
      overCredited,
    );
    expect(editedMatch.refuses).toBe(true);
    expect(editedMatch.reasons[0]).toEqual({
      code: 'item_not_open',
      itemRef: `${CP_1}:INV-100`,
      side: 'payable',
    });

    // Manual hand work: exempt from the wrong-direction check.
    const manualHand = evaluateDraftLook(
      bankDraft({ origin: { kind: 'manual' }, madeBy: 'person', linesBy: 'person' }),
      overCredited,
    );
    expect(manualHand).toEqual({ refuses: false, reasons: [], readyNotes: [] });

    // Manual hand work is still refused when settled (open === 0).
    const settled = makeSnapshot({
      journalItems: new Map([
        [key, { adminId: ADMIN, side: 'payable', itemRef: `${CP_1}:INV-100`, open: 0, counterpartyId: CP_1 }],
      ]),
    });
    const manualSettled = evaluateDraftLook(
      bankDraft({ origin: { kind: 'manual' }, madeBy: 'person', linesBy: 'person' }),
      settled,
    );
    expect(manualSettled.refuses).toBe(true);
    expect(manualSettled.reasons[0]?.code).toBe('item_not_open');
  });

  it('emits `another_draft_first` as a non-refusal note when an older pending draft takes the item first', () => {
    const older = bankDraft({ id: 'fpr_older', bankLineId: 'fbl_older' });
    const newer = bankDraft({ id: 'fpr_newer' });
    const reservations = reserveOpenItems(
      [{ administrationId: ADMIN, side: 'payable', itemRef: `${CP_1}:INV-100`, open: 10_000 }],
      [
        {
          id: older.id,
          adminId: ADMIN,
          status: 'draft',
          entryDate: '2026-04-08',
          bankLineId: older.bankLineId,
          dossierId: null,
          lines: older.lines,
          createdAt: new Date('2026-04-08T10:00:00Z'),
        },
        {
          id: newer.id,
          adminId: ADMIN,
          status: 'draft',
          entryDate: '2026-04-10',
          bankLineId: newer.bankLineId,
          dossierId: null,
          lines: newer.lines,
          createdAt: new Date('2026-04-10T10:00:00Z'),
        },
      ],
      {
        startDateByAdmin: new Map([[ADMIN, '2026-01-01']]),
        closedPeriods: [],
        itemSidesByAdmin: new Map([[ADMIN, new Map([['1600', 'payable']])]]),
      },
    );
    const snapshot = makeSnapshot({
      bankLines: new Map([[LINE_1, bankLine({ proposalId: newer.id })]]),
      reservations,
    });
    const out = evaluateDraftLook(newer, snapshot);
    expect(out.refuses).toBe(false);
    expect(out.reasons).toEqual([
      {
        code: 'another_draft_first',
        itemRef: `${CP_1}:INV-100`,
        side: 'payable',
        byProposalId: older.id,
        byEntryDate: '2026-04-08',
      },
    ]);
  });

  it('emits `two_documents` as a non-refusal note when documentCount >= 2, and places refusals before notes', () => {
    const key = itemReservationKey(ADMIN, 'payable', `${CP_1}:INV-100`);
    const snapshot = makeSnapshot({
      journalItems: new Map([
        [
          key,
          {
            adminId: ADMIN,
            side: 'payable',
            itemRef: `${CP_1}:INV-100`,
            open: 10_000,
            counterpartyId: CP_1,
            documentCount: 2,
          },
        ],
      ]),
    });
    const cleanWithNote = evaluateDraftLook(bankDraft(), snapshot);
    expect(cleanWithNote.refuses).toBe(false);
    expect(cleanWithNote.reasons).toEqual([
      { code: 'two_documents', itemRef: `${CP_1}:INV-100`, side: 'payable', documentCount: 2 },
    ]);

    // When the bank line also mismatches, refusal comes first and note follows.
    const mismatched = makeSnapshot({
      bankLines: new Map([[LINE_1, bankLine({ amount: -9_999 })]]),
      journalItems: snapshot.journalItems,
    });
    const both = evaluateDraftLook(bankDraft(), mismatched);
    expect(both.refuses).toBe(true);
    expect(both.reasons.map((r) => r.code)).toEqual(['bank_line_mismatch', 'two_documents']);
  });

  it('invokes the four predicate slots with the right refusal semantics', () => {
    const snapshot = makeSnapshot();
    const out = evaluateDraftLook(bankDraft(), snapshot, {
      ownAccountLine: () => ({ bankAccountId: 'fba_2', bankAccountName: 'Savings', hasStatements: false }),
      batchLine: () => ({ transactionCount: 3 }),
      feeNamesParty: () => ({ partyName: 'Bakkerij' }),
      otherCounterpartyIban: () => ({ counterpartyId: CP_2, counterpartyName: 'Other Party' }),
    });
    expect(out.refuses).toBe(true);
    expect(out.reasons).toEqual([
      { code: 'own_account_line', bankAccountId: 'fba_2', bankAccountName: 'Savings', hasStatements: false },
      { code: 'batch_line', transactionCount: 3 },
      { code: 'fee_names_party', partyName: 'Bakkerij' },
      { code: 'other_counterparty_iban', counterpartyId: CP_2, counterpartyName: 'Other Party' },
    ]);

    // Non-refusal slots alone never flip `refuses`.
    const notesOnly = evaluateDraftLook(bankDraft(), snapshot, {
      batchLine: () => ({ transactionCount: 4 }),
      feeNamesParty: () => ({ partyName: 'Shop' }),
      otherCounterpartyIban: () => ({ counterpartyId: CP_2, counterpartyName: 'Other Party' }),
    });
    expect(notesOnly.refuses).toBe(false);
    expect(notesOnly.reasons.map((r) => r.code)).toEqual([
      'batch_line',
      'fee_names_party',
      'other_counterparty_iban',
    ]);
  });

  it('flags dossier_not_ready and draft_outdated for dossier drafts', () => {
    const dossierDraft: LookDraft = {
      id: 'fpr_dos',
      burrowId: BURROW,
      adminId: ADMIN,
      dossierId: DOSSIER_1,
      bankLineId: null,
      kind: 'purchase',
      status: 'draft',
      version: 1,
      entryDate: '2026-04-10',
      counterpartyId: CP_1,
      invoiceNumber: 'INV-200',
      lines: [
        line({ accountCode: '4000', debit: 10_000 }),
        line({ accountCode: '1600', credit: 10_000, counterpartyId: CP_1, itemRef: `${CP_1}:INV-200` }),
      ],
      madeBy: 'rule',
      origin: null,
      edited: false,
      linesBy: 'rule',
    };

    const withOpenQ = makeSnapshot({
      dossiers: new Map([
        [
          DOSSIER_1,
          {
            id: DOSSIER_1,
            adminId: ADMIN,
            status: 'proposed',
            kind: 'purchase_invoice',
            counterpartyId: CP_1,
            relatedDossierId: null,
            hasOpenQuestion: true,
            creditItem: null,
          },
        ],
      ]),
    });
    expect(evaluateDraftLook(dossierDraft, withOpenQ)).toEqual({
      refuses: true,
      reasons: [{ code: 'dossier_not_ready' }],
      readyNotes: [],
    });

    const bookedDossier = makeSnapshot({
      dossiers: new Map([
        [
          DOSSIER_1,
          {
            id: DOSSIER_1,
            adminId: ADMIN,
            status: 'booked',
            kind: 'purchase_invoice',
            counterpartyId: CP_1,
            relatedDossierId: null,
            hasOpenQuestion: false,
            creditItem: null,
          },
        ],
      ]),
    });
    expect(evaluateDraftLook(dossierDraft, bookedDossier)).toEqual({
      refuses: true,
      reasons: [{ code: 'draft_outdated' }],
      readyNotes: [],
    });

    const withBookedTwin = makeSnapshot({
      dossiers: new Map([
        [
          DOSSIER_1,
          {
            id: DOSSIER_1,
            adminId: ADMIN,
            status: 'proposed',
            kind: 'receipt',
            counterpartyId: CP_1,
            relatedDossierId: null,
            hasOpenQuestion: false,
            creditItem: null,
            bookedTwinId: 'fds_booked_twin',
            pendingTwinId: null,
          },
        ],
      ]),
    });
    expect(evaluateDraftLook(dossierDraft, withBookedTwin)).toEqual({
      refuses: true,
      reasons: [{ code: 'draft_outdated' }],
      readyNotes: [],
    });

    const withPendingTwin = makeSnapshot({
      dossiers: new Map([
        [
          DOSSIER_1,
          {
            id: DOSSIER_1,
            adminId: ADMIN,
            status: 'proposed',
            kind: 'receipt',
            counterpartyId: CP_1,
            relatedDossierId: null,
            hasOpenQuestion: false,
            creditItem: null,
            bookedTwinId: null,
            pendingTwinId: 'fds_pending_twin',
          },
        ],
      ]),
    });
    const pendingOut = evaluateDraftLook(dossierDraft, withPendingTwin);
    expect(pendingOut).toEqual({
      refuses: false,
      reasons: [{ code: 'pending_twin', twinDossierId: 'fds_pending_twin' }],
      readyNotes: [],
    });
    expect(filterDraftLookReasons(pendingOut.reasons, 37)).toEqual([]);
    expect(filterDraftLookReasons(pendingOut.reasons, 38)).toEqual(pendingOut.reasons);
  });

  it('property: `refuses` matches `checkDraftFits` across 400 generated drafts and items (reservation note excluded)', () => {
    // Deterministic xorshift32 PRNG so the test is reproducible with zero external dependencies.
    let seed = 0x517cc1b7;
    const nextInt = (max: number): number => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) % max;
    };
    const pick = <T>(items: readonly T[]): T => items[nextInt(items.length)] as T;

    const origins: LookDraft['origin'][] = [
      null,
      { kind: 'match' },
      { kind: 'fallback' },
      { kind: 'manual' },
      { kind: 'bank_fee' },
      { kind: 'pays_item' },
    ];
    const makers: LookDraft['madeBy'][] = ['person', 'assistant', 'rule', 'import'];
    const lineStatuses: LookBankLine['status'][] = [
      'proposed',
      'proposed',
      'proposed',
      'new',
      'booked',
      'ignored',
    ];
    const dossierStatuses = ['proposed', 'proposed', 'booked', 'staged', 'duplicate'];

    for (let i = 0; i < 400; i++) {
      const isBank = nextInt(5) !== 0; // 80% bank drafts, 20% dossier/manual drafts
      const hasDossier = !isBank && nextInt(2) === 0;
      const side = pick(['payable', 'receivable'] as const);
      const itemAccount = side === 'payable' ? '1600' : '1300';
      const draftId = `fpr_gen_${i}`;
      const blId = isBank ? `fbl_gen_${i}` : null;
      const dosId = hasDossier ? `fds_gen_${i}` : null;
      const madeBy = pick(makers);
      const linesBy = pick([...makers, null] as const);
      const origin = isBank ? pick(origins) : null;
      const edited = nextInt(2) === 0;
      const amount = pick([5_000, 10_000, 15_000]);
      const lineAmount = nextInt(4) === 0 ? amount + 500 : amount; // 25% mismatch
      const signedLineAmount = side === 'payable' ? -lineAmount : lineAmount;
      const lineCurrency = nextInt(8) === 0 ? 'USD' : 'EUR';
      const hasItemLine = nextInt(5) !== 0;
      const itemRef = `${CP_1}:INV-${i}`;
      const lineCp = nextInt(10) === 0 ? 'fcp_unknown' : CP_1;

      const lines: LookDraft['lines'] = [];
      if (isBank && blId) {
        const bankSide = side === 'payable' ? { credit: amount, debit: 0 } : { debit: amount, credit: 0 };
        const offSide = side === 'payable' ? { debit: amount, credit: 0 } : { credit: amount, debit: 0 };
        lines.push(
          line({
            accountCode: '1100',
            ...bankSide,
            bankLineId: blId,
            ...(lineCurrency === 'USD'
              ? { sourceCurrency: 'USD', sourceAmount: amount, fxRate: '1', fxSource: 'manual' }
              : {}),
          }),
        );
        lines.push(
          line({
            accountCode: hasItemLine ? itemAccount : '4900',
            ...offSide,
            counterpartyId: hasItemLine ? lineCp : null,
            itemRef: hasItemLine ? itemRef : null,
          }),
        );
      } else {
        lines.push(line({ accountCode: '4000', debit: amount }));
        lines.push(
          line({
            accountCode: itemAccount,
            credit: amount,
            counterpartyId: lineCp,
            itemRef: hasItemLine ? itemRef : null,
            documentId: nextInt(5) === 0 ? DOC_1 : null,
          }),
        );
      }

      const draft: LookDraft = {
        id: draftId,
        burrowId: BURROW,
        adminId: ADMIN,
        dossierId: dosId,
        bankLineId: blId,
        kind: isBank ? 'payment' : 'purchase',
        status: 'draft',
        version: 1,
        entryDate: '2026-04-10',
        counterpartyId: CP_1,
        invoiceNumber: `INV-${i}`,
        lines,
        madeBy,
        origin,
        edited,
        linesBy,
      };

      const roleMap = new Map<string, string | null>([
        ['1100', 'bank'],
        ['1300', 'receivables'],
        ['1600', 'payables'],
        ['4900', 'bank_costs'],
        ['4000', null],
      ]);
      const blStatus = pick(lineStatuses);
      const blProposalId = nextInt(6) === 0 ? 'fpr_other' : draftId;
      const blAdminId = nextInt(12) === 0 ? OTHER_ADMIN : ADMIN;
      const ownSavingsIban = 'NL55INGB0001234567';
      const isOwnAccountTransfer = nextInt(8) === 0;
      const bl: LookBankLine | null = blId
        ? bankLine({
            id: blId,
            adminId: blAdminId,
            status: blStatus,
            proposalId: blProposalId,
            amount: signedLineAmount,
            currency: lineCurrency,
            counterpartyIban: isOwnAccountTransfer ? ownSavingsIban : 'NL02BANK0987654321',
          })
        : null;
      const acc = bankAccount({
        accountRole: nextInt(10) === 0 ? 'payables' : 'bank',
      });
      const savingsAcc = bankAccount({
        id: 'fba_savings',
        iban: ownSavingsIban,
        name: 'Savings',
        accountId: 'fac_savings',
        accountCode: '1110',
        hasStatements: false,
      });

      const journalItems = new Map<string, LookJournalItem>();
      const itemPresence = pick(['missing', 'settled', 'smaller', 'exact', 'larger', 'wrong_dir'] as const);
      if (itemPresence !== 'missing') {
        const open =
          itemPresence === 'settled'
            ? 0
            : itemPresence === 'smaller'
              ? amount - 2_000
              : itemPresence === 'exact'
                ? amount
                : itemPresence === 'larger'
                  ? amount + 5_000
                  : -amount;
        journalItems.set(itemReservationKey(ADMIN, side, itemRef), {
          adminId: ADMIN,
          side,
          itemRef,
          open,
          counterpartyId: CP_1,
          documentCount: nextInt(3) === 0 ? 2 : 1,
        });
      }

      const dosStatus = pick(dossierStatuses);
      const hasOpenQuestion = nextInt(4) === 0;
      const creditStale = hasDossier && nextInt(6) === 0;
      const dossiers = new Map();
      if (dosId) {
        dossiers.set(dosId, {
          id: dosId,
          adminId: nextInt(10) === 0 ? OTHER_ADMIN : ADMIN,
          status: dosStatus,
          kind: creditStale ? 'purchase_credit_note' : 'purchase_invoice',
          counterpartyId: CP_1,
          relatedDossierId: creditStale ? 'fds_orig' : null,
          hasOpenQuestion,
          creditItem: creditStale ? { link: 'stale' as const } : { link: 'none' as const },
        });
      }

      const itemAdminIds = new Map<string, Set<string>>();
      if (nextInt(10) === 0) itemAdminIds.set(itemRef, new Set([OTHER_ADMIN]));
      else if (itemPresence !== 'missing') itemAdminIds.set(itemRef, new Set([ADMIN]));

      const allowedDossierDocs = new Map<string, Set<string>>();
      if (dosId && nextInt(2) === 0) allowedDossierDocs.set(dosId, new Set([DOC_1]));

      // Add an older competing draft half the time to verify `another_draft_first` never changes `refuses`.
      const reservable = [...journalItems.values()]
        .filter((j) => j.open !== 0)
        .map((j) => ({ administrationId: j.adminId, side: j.side, itemRef: j.itemRef, open: j.open }));
      const pendingDrafts =
        nextInt(2) === 0
          ? [
              {
                id: `fpr_older_${i}`,
                adminId: ADMIN,
                status: 'draft' as const,
                entryDate: '2026-04-01',
                bankLineId: `fbl_older_${i}`,
                dossierId: null,
                lines,
                createdAt: new Date('2026-04-01T00:00:00Z'),
              },
              {
                id: draft.id,
                adminId: ADMIN,
                status: 'draft' as const,
                entryDate: draft.entryDate,
                bankLineId: draft.bankLineId,
                dossierId: draft.dossierId,
                lines,
                createdAt: new Date('2026-04-10T00:00:00Z'),
              },
            ]
          : [];
      const reservations = reserveOpenItems(reservable, pendingDrafts, {
        startDateByAdmin: new Map([[ADMIN, '2026-01-01']]),
        closedPeriods: [],
        itemSidesByAdmin: new Map([
          [
            ADMIN,
            new Map([
              ['1300', 'receivable'],
              ['1600', 'payable'],
            ]),
          ],
        ]),
      });

      const snapshot = makeSnapshot({
        accountRolesByAdmin: new Map([[ADMIN, roleMap]]),
        bankLines: bl ? new Map([[bl.id, bl]]) : new Map(),
        bankAccounts: new Map([
          [acc.id, acc],
          [savingsAcc.id, savingsAcc],
        ]),
        ownIbansByAdmin: new Map([
          [
            ADMIN,
            new Map([
              [acc.iban, acc],
              [savingsAcc.iban, savingsAcc],
            ]),
          ],
        ]),
        journalItems,
        reservations,
        dossiers,
        links: {
          knownCounterpartyIds: new Set([CP_1, CP_2]),
          itemAdminIds,
          dossierDocumentIds: allowedDossierDocs,
          businessDocumentIds: new Map([[ADMIN, new Set([DOC_1])]]),
        },
      });

      // Compute independent `checkDraftFits` verdict from the pure fit helpers.
      const dossier = dosId ? (dossiers.get(dosId) ?? null) : null;
      let fitsRefuses = false;
      if (checkDossierFits(draft, dossier) !== null) fitsRefuses = true;
      if (dossier && checkCreditLinkFits(draft, dossier.creditItem, roleMap)) fitsRefuses = true;
      if (
        checkBankLineFits(
          draft,
          bl,
          bl
            ? {
                adminId: acc.adminId,
                code: acc.accountCode,
                type: acc.accountType,
                role: acc.accountRole,
              }
            : null,
          'EUR',
        ) !== null
      ) {
        fitsRefuses = true;
      }
      if (isBankBooking(draft, draft.lines)) {
        const settles = bankDraftItemSettlements(draft.lines, roleMap);
        const manualHandWork = isManualHandWork(draft);
        for (const s of settles.values()) {
          const j = journalItems.get(itemReservationKey(ADMIN, s.side, s.itemRef));
          if (
            checkBankDraftItem(
              j ? { exists: true, open: j.open } : { exists: false, open: 0 },
              s.take,
              manualHandWork,
            ) !== null
          ) {
            fitsRefuses = true;
          }
        }
        if (
          settles.size > 0 &&
          bl &&
          otherOwnAccount(bl, [
            {
              id: acc.id,
              administrationId: acc.adminId,
              iban: acc.iban,
              name: acc.name,
              accountId: acc.accountId,
              hasStatements: acc.hasStatements,
            },
            {
              id: savingsAcc.id,
              administrationId: savingsAcc.adminId,
              iban: savingsAcc.iban,
              name: savingsAcc.name,
              accountId: savingsAcc.accountId,
              hasStatements: savingsAcc.hasStatements,
            },
          ]) !== null
        ) {
          fitsRefuses = true;
        }
      }
      if (draft.madeBy !== 'import') {
        const allowedDocs = draft.dossierId
          ? (allowedDossierDocs.get(draft.dossierId) ?? new Set<string>())
          : draft.madeBy === 'person'
            ? new Set([DOC_1])
            : new Set<string>();
        if (
          checkLineLinksPure(draft, {
            knownCounterpartyIds: new Set([CP_1, CP_2]),
            itemAdminIds,
            allowedDocuments: allowedDocs,
          }) !== null
        ) {
          fitsRefuses = true;
        }
      }

      const look = evaluateDraftLook(draft, snapshot);
      expect(
        look.refuses,
        `case ${i} (${JSON.stringify({ isBank, hasDossier, itemPresence, blStatus, isOwnAccountTransfer, origin, madeBy, linesBy, edited })})`,
      ).toBe(fitsRefuses);
    }
  });

  it('property: covers every DraftLookReason code with default predicates, refusal semantics and ordering', () => {
    const REFUSAL_CODES = new Set<DraftLookReasonCode>([
      'item_not_in_books',
      'item_not_open',
      'bank_line_mismatch',
      'draft_outdated',
      'dossier_not_ready',
      'own_account_line',
    ]);
    const ALL_CODES: DraftLookReasonCode[] = [
      'item_not_in_books',
      'item_not_open',
      'bank_line_mismatch',
      'draft_outdated',
      'dossier_not_ready',
      'own_account_line',
      'another_draft_first',
      'two_documents',
      'batch_line',
      'fee_names_party',
      'other_counterparty_iban',
      'other_counterparty_name',
      'same_amount_other_item',
      'part_payment_unlinked',
      'overpayment_suspense',
    ];
    const seen = new Set<DraftLookReasonCode>();

    let seed = 0x1a2b3c4d;
    const nextInt = (max: number): number => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) % max;
    };

    const ownMain = bankAccount({ iban: 'NL91ABNA0417164300', name: 'Main ABN' });
    const ownSavings = bankAccount({
      id: 'fba_sav',
      iban: 'NL55INGB0001234567',
      name: 'Savings',
      accountId: 'fac_sav',
      accountCode: '1110',
      hasStatements: false,
    });
    const cp1Iban = 'NL02BANK0987654321';
    const cp2Iban = 'NL03BANK0555555555';
    const unknownIban = 'NL04BANK0999999999';

    for (let i = 0; i < 420; i++) {
      const mode = i % 7; // ensures bank match, pays_item, bank fee, dossier, and mixed combinations all run
      const itemRef = `${CP_1}:INV-ALL-${i}`;
      const isDossier = mode === 5;
      const isFee = mode === 4;
      const isPaysItem = mode === 6 || mode === 3;
      const draftId = `fpr_all_${i}`;
      const blId = isDossier ? null : `fbl_all_${i}`;
      const dosId = isDossier ? `fds_all_${i}` : null;

      const batchCount = !isDossier && nextInt(3) === 0 ? 3 : 1;
      const lineIbanChoice = nextInt(4);
      const counterpartyIban =
        lineIbanChoice === 0
          ? cp1Iban
          : lineIbanChoice === 1
            ? cp2Iban
            : lineIbanChoice === 2
              ? ownSavings.iban
              : unknownIban;
      const paysVariant = isPaysItem ? nextInt(4) : 0; // 0=exact+sameAmount, 1=part, 2=overpayment, 3=otherName
      const counterpartyName = isFee
        ? nextInt(2) === 0
          ? 'Bakkerij Piet'
          : 'ABN AMRO Bank'
        : isPaysItem && paysVariant === 3
          ? 'Other Party'
          : 'Supplier One';
      const blMismatch = !isDossier && !isPaysItem && nextInt(4) === 0;
      const itemState = isPaysItem ? 2 : nextInt(4); // 0=missing, 1=settled, 2=open1doc, 3=open2docs
      const hasCompeting = !isDossier && !isFee && !isPaysItem && itemState >= 2 && nextInt(2) === 0;

      const paysLineAmount = paysVariant === 1 ? -6_000 : paysVariant === 2 ? -12_000 : -10_000;
      const paysDraftLines =
        paysVariant === 1
          ? [
              line({ accountCode: '1100', credit: 6_000, bankLineId: blId }),
              line({ accountCode: '1600', debit: 6_000, counterpartyId: CP_1, itemRef }),
            ]
          : paysVariant === 2
            ? [
                line({ accountCode: '1100', credit: 12_000, bankLineId: blId }),
                line({ accountCode: '1600', debit: 10_000, counterpartyId: CP_1, itemRef }),
                line({ accountCode: '1999', debit: 2_000, placeholder: true }),
              ]
            : [
                line({ accountCode: '1100', credit: 10_000, bankLineId: blId }),
                line({ accountCode: '1600', debit: 10_000, counterpartyId: CP_1, itemRef }),
              ];

      const draft: LookDraft = isDossier
        ? {
            id: draftId,
            burrowId: BURROW,
            adminId: ADMIN,
            dossierId: dosId,
            bankLineId: null,
            kind: 'purchase',
            status: 'draft',
            version: 1,
            entryDate: '2026-04-10',
            counterpartyId: CP_1,
            invoiceNumber: `INV-ALL-${i}`,
            lines: [
              line({ accountCode: '4000', debit: 10_000 }),
              line({ accountCode: '1600', credit: 10_000, counterpartyId: CP_1, itemRef }),
            ],
            madeBy: 'rule',
            origin: null,
            edited: false,
            linesBy: 'rule',
          }
        : isFee
          ? bankDraft({
              id: draftId,
              bankLineId: blId,
              origin: { kind: 'bank_fee' },
              madeBy: 'rule',
              edited: false,
              version: 1,
              counterpartyId: null,
              invoiceNumber: null,
              lines: [
                line({ accountCode: '1100', credit: 1_000, bankLineId: blId }),
                line({ accountCode: '4900', debit: 1_000 }),
              ],
            })
          : isPaysItem
            ? bankDraft({
                id: draftId,
                bankLineId: blId,
                origin: { kind: 'pays_item' },
                madeBy: 'person',
                edited: false,
                version: 1,
                lines: paysDraftLines,
              })
            : bankDraft({
                id: draftId,
                bankLineId: blId,
                origin: { kind: 'match' },
                madeBy: 'rule',
                edited: false,
                version: 1,
                lines: [
                  line({ accountCode: '1100', credit: 10_000, bankLineId: blId }),
                  line({ accountCode: '1600', debit: 10_000, counterpartyId: CP_1, itemRef }),
                ],
              });

      const bl = blId
        ? bankLine({
            id: blId,
            amount: isFee ? -1_000 : isPaysItem ? paysLineAmount : blMismatch ? -9_500 : -10_000,
            counterpartyName,
            counterpartyIban: isFee ? null : isPaysItem && paysVariant !== 3 ? unknownIban : counterpartyIban,
            description: isPaysItem ? 'Payment' : `Payment INV-ALL-${i}`,
            transactionCount: batchCount,
            proposalId: draftId,
          })
        : null;

      const journalItems = new Map<string, LookJournalItem>();
      if (itemState > 0) {
        journalItems.set(itemReservationKey(ADMIN, 'payable', itemRef), {
          adminId: ADMIN,
          side: 'payable',
          itemRef,
          open: itemState === 1 ? 0 : 10_000,
          counterpartyId: CP_1,
          invoiceNumber: `INV-ALL-${i}`,
          documentCount: itemState === 3 ? 2 : 1,
        });
      }
      if (isPaysItem && paysVariant === 0) {
        journalItems.set(itemReservationKey(ADMIN, 'payable', `${CP_2}:OTHER-${i}`), {
          adminId: ADMIN,
          side: 'payable',
          itemRef: `${CP_2}:OTHER-${i}`,
          open: 10_000,
          counterpartyId: CP_2,
          invoiceNumber: `OTHER-${i}`,
          documentCount: 1,
        });
      }

      const reservations = hasCompeting
        ? reserveOpenItems(
            [{ administrationId: ADMIN, side: 'payable', itemRef, open: 10_000 }],
            [
              {
                id: `fpr_old_${i}`,
                adminId: ADMIN,
                status: 'draft',
                entryDate: '2026-04-01',
                bankLineId: `fbl_old_${i}`,
                dossierId: null,
                lines: draft.lines,
                createdAt: new Date('2026-04-01T00:00:00Z'),
              },
              {
                id: draft.id,
                adminId: ADMIN,
                status: 'draft',
                entryDate: draft.entryDate,
                bankLineId: draft.bankLineId,
                dossierId: null,
                lines: draft.lines,
                createdAt: new Date('2026-04-10T00:00:00Z'),
              },
            ],
            {
              startDateByAdmin: new Map([[ADMIN, '2026-01-01']]),
              closedPeriods: [],
              itemSidesByAdmin: new Map([[ADMIN, new Map([['1600', 'payable']])]]),
            },
          )
        : { byItem: new Map(), takenByOlder: new Map() };

      const dosState = nextInt(3); // 0=ready, 1=openQ, 2=booked (draft_outdated)
      const dossiers = new Map();
      if (dosId) {
        dossiers.set(dosId, {
          id: dosId,
          adminId: ADMIN,
          status: dosState === 2 ? 'booked' : 'proposed',
          kind: 'purchase_invoice',
          counterpartyId: CP_1,
          relatedDossierId: null,
          hasOpenQuestion: dosState === 1,
          creditItem: null,
        });
      }

      const cp1 = { id: CP_1, name: 'Supplier One', ibans: [cp1Iban] };
      const cp2 = { id: CP_2, name: 'Other Party', ibans: [cp2Iban] };
      const cpList = [cp1, cp2];
      const snapshot = makeSnapshot({
        accountRolesByAdmin: new Map([
          [
            ADMIN,
            new Map<string, string | null>([
              ['1100', 'bank'],
              ['1300', 'receivables'],
              ['1600', 'payables'],
              ['1999', 'suspense'],
              ['4900', 'bank_costs'],
              ['4000', null],
            ]),
          ],
        ]),
        bankLines: bl ? new Map([[bl.id, bl]]) : new Map(),
        bankAccounts: new Map([
          [ownMain.id, ownMain],
          [ownSavings.id, ownSavings],
        ]),
        ownIbansByAdmin: new Map([
          [
            ADMIN,
            new Map([
              [ownMain.iban, ownMain],
              [ownSavings.iban, ownSavings],
            ]),
          ],
        ]),
        journalItems,
        reservations,
        counterpartiesByIban: new Map([
          [cp1Iban, [cp1]],
          [cp2Iban, [cp2]],
        ]),
        counterpartiesById: new Map(cpList.map((cp) => [cp.id, cp])),
        allCounterparties: cpList,
        dossiers,
        links: {
          knownCounterpartyIds: new Set([CP_1, CP_2]),
          itemAdminIds: itemState > 0 ? new Map([[itemRef, new Set([ADMIN])]]) : new Map(),
          dossierDocumentIds: new Map(),
          businessDocumentIds: new Map(),
        },
      });

      const result = evaluateDraftLook(draft, snapshot);
      let sawNote = false;
      let hasRefusal = false;
      for (const reason of result.reasons) {
        seen.add(reason.code);
        if (REFUSAL_CODES.has(reason.code)) {
          hasRefusal = true;
          expect(sawNote, `refusal ${reason.code} appeared after a non-refusal note`).toBe(false);
        } else {
          sawNote = true;
        }
      }
      expect(result.refuses).toBe(hasRefusal);
    }

    for (const code of ALL_CODES) {
      expect(seen.has(code), `expected property test to exercise reason code "${code}"`).toBe(true);
    }
  });
});
