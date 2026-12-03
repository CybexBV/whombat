import type { ProposalLine } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  applyReservations,
  clampTowardZero,
  draftDateCanPost,
  itemReservationKey,
  type ReservableItem,
  type ReservationDraft,
  type ReservationFacts,
  reserveOpenItems,
} from './reservations';

const ADMIN_A = 'fad_admin_a';
const ADMIN_B = 'fad_admin_b';

const line = (
  accountCode: string,
  debit: number,
  credit: number,
  itemRef: string | null = null,
): ProposalLine => ({
  accountCode,
  debit,
  credit,
  description: 'Line',
  vatCode: null,
  vatRate: null,
  vatBase: null,
  sourceCurrency: null,
  sourceAmount: null,
  fxRate: null,
  fxSource: null,
  counterpartyId: null,
  itemRef,
  documentId: null,
  bankLineId: null,
});

const facts = (over: Partial<ReservationFacts> = {}): ReservationFacts => ({
  startDateByAdmin: new Map([
    [ADMIN_A, '2027-01-01'],
    [ADMIN_B, '2027-01-01'],
  ]),
  closedPeriods: [{ adminId: ADMIN_A, startsOn: '2027-01-01', endsOn: '2027-01-31' }],
  itemSidesByAdmin: new Map([
    [
      ADMIN_A,
      new Map([
        ['1300', 'receivable'],
        ['1600', 'payable'],
      ]),
    ],
    [
      ADMIN_B,
      new Map([
        ['1300', 'receivable'],
        ['1600', 'payable'],
      ]),
    ],
  ]),
  ...over,
});

const draft = (
  id: string,
  createdAt: string,
  lines: ProposalLine[],
  over: Partial<ReservationDraft> = {},
): ReservationDraft => ({
  id,
  adminId: ADMIN_A,
  status: 'draft',
  entryDate: '2027-03-10',
  bankLineId: null,
  dossierId: null,
  lines,
  createdAt: new Date(createdAt),
  ...over,
});

describe('clampTowardZero and draftDateCanPost', () => {
  it('moves toward zero from either side, stops at zero, and ignores moves away from zero', () => {
    expect(clampTowardZero(1000, 400)).toBe(600);
    expect(clampTowardZero(1000, 1000)).toBe(0);
    expect(clampTowardZero(1000, 1500)).toBe(0);
    expect(clampTowardZero(1000, -300)).toBe(1000);

    expect(clampTowardZero(-1000, -400)).toBe(-600);
    expect(clampTowardZero(-1000, -1000)).toBe(0);
    expect(clampTowardZero(-1000, -1500)).toBe(0);
    expect(clampTowardZero(-1000, 300)).toBe(-1000);

    expect(clampTowardZero(0, 500)).toBe(0);
    expect(clampTowardZero(0, -500)).toBe(0);
  });

  it('refuses dates before startDate or inside a closed month', () => {
    const closed = [{ startsOn: '2027-01-01', endsOn: '2027-01-31' }];
    expect(draftDateCanPost('2026-12-31', '2027-01-01', closed)).toBe(false);
    expect(draftDateCanPost('2027-01-15', '2027-01-01', closed)).toBe(false);
    expect(draftDateCanPost('2027-02-01', '2027-01-01', closed)).toBe(true);
  });
});

describe('reserveOpenItems', () => {
  it('handles competing drafts: a credit note dossier draft and a bank payment draft', () => {
    const item: ReservableItem = {
      administrationId: ADMIN_A,
      side: 'payable',
      itemRef: 'fcp_acme:INV1',
      open: 10_000,
    };
    const creditNote = draft(
      'fpr_credit',
      '2027-03-10T09:00:00Z',
      [line('1600', 4_000, 0, 'fcp_acme:INV1'), line('4220', 0, 4_000)],
      { dossierId: 'fds_cn1' },
    );
    const payment = draft(
      'fpr_pay',
      '2027-03-10T10:00:00Z',
      [line('1600', 10_000, 0, 'fcp_acme:INV1'), line('1100', 0, 10_000)],
      { bankLineId: 'fbl_1' },
    );

    // Passed out of order: helper still orders oldest first (credit note, then payment).
    const res = reserveOpenItems([item], [payment, creditNote], facts());
    const slot = res.byItem.get(itemReservationKey(ADMIN_A, 'payable', 'fcp_acme:INV1'));
    expect(slot?.remaining).toBe(0);
    expect(slot?.reserved).toBe(10_000);
    expect(slot?.holders.map((h) => [h.proposalId, h.reserved])).toEqual([
      ['fpr_credit', 4_000],
      ['fpr_pay', 6_000],
    ]);
    // Credit note wasn't blocked; payment was pushed past open only by the older credit note.
    expect(res.takenByOlder.get('fpr_credit')).toBeUndefined();
    expect(res.takenByOlder.get('fpr_pay')).toMatchObject([
      {
        itemRef: 'fcp_acme:INV1',
        wanted: 10_000,
        available: 6_000,
        by: [{ proposalId: 'fpr_credit', reserved: 4_000 }],
      },
    ]);
  });

  it('handles two competing payments in stored order then id, never past zero', () => {
    const item: ReservableItem = {
      administrationId: ADMIN_A,
      side: 'payable',
      itemRef: 'fcp_acme:INV2',
      open: 5_000,
    };
    // Same timestamp: id breaks the tie deterministically (`fpr_1` before `fpr_2`).
    const d1 = draft('fpr_1', '2027-03-10T10:00:00Z', [line('1600', 5_000, 0, 'fcp_acme:INV2')], {
      bankLineId: 'fbl_1',
    });
    const d2 = draft('fpr_2', '2027-03-10T10:00:00Z', [line('1600', 5_000, 0, 'fcp_acme:INV2')], {
      bankLineId: 'fbl_2',
    });
    const res = reserveOpenItems([item], [d2, d1], facts());
    const slot = res.byItem.get(itemReservationKey(ADMIN_A, 'payable', 'fcp_acme:INV2'));
    expect(slot?.remaining).toBe(0);
    expect(slot?.holders.map((h) => h.proposalId)).toEqual(['fpr_1']);
    expect(res.takenByOlder.get('fpr_1')).toBeUndefined();
    expect(res.takenByOlder.get('fpr_2')).toMatchObject([
      { itemRef: 'fcp_acme:INV2', wanted: 5_000, available: 0, by: [{ proposalId: 'fpr_1' }] },
    ]);
  });

  it('never flips a positive item negative or a negative credit-note item positive', () => {
    const positive: ReservableItem = {
      administrationId: ADMIN_A,
      side: 'payable',
      itemRef: 'fcp_acme:POS',
      open: 10_000,
    };
    const negative: ReservableItem = {
      administrationId: ADMIN_A,
      side: 'payable',
      itemRef: 'fcp_acme:NEG',
      open: -4_000,
    };
    const bigCredit = draft('fpr_big_cn', '2027-03-10T09:00:00Z', [
      line('1600', 12_000, 0, 'fcp_acme:POS'),
    ]);
    const refund1 = draft('fpr_ref1', '2027-03-10T09:00:00Z', [
      line('1600', 0, 3_000, 'fcp_acme:NEG'),
    ]);
    const refund2 = draft('fpr_ref2', '2027-03-10T10:00:00Z', [
      line('1600', 0, 2_500, 'fcp_acme:NEG'),
    ]);

    const res = reserveOpenItems([positive, negative], [bigCredit, refund1, refund2], facts());
    expect(res.byItem.get(itemReservationKey(ADMIN_A, 'payable', 'fcp_acme:POS'))?.remaining).toBe(0);
    expect(res.byItem.get(itemReservationKey(ADMIN_A, 'payable', 'fcp_acme:NEG'))?.remaining).toBe(0);
    expect(res.takenByOlder.get('fpr_ref2')).toMatchObject([
      { itemRef: 'fcp_acme:NEG', wanted: -2_500, available: -1_000, by: [{ proposalId: 'fpr_ref1' }] },
    ]);

    const updated = applyReservations([positive, negative], res);
    expect(updated.map((i) => i.open)).toEqual([0, 0]);
    expect(positive.open).toBe(10_000);
    expect(negative.open).toBe(-4_000);
  });

  it('reserves nothing for a draft moving an item away from zero', () => {
    const item: ReservableItem = {
      administrationId: ADMIN_A,
      side: 'payable',
      itemRef: 'fcp_acme:INV3',
      open: 10_000,
    };
    // Crediting payables increases the payable balance (moves away from zero).
    const away = draft('fpr_away', '2027-03-10T09:00:00Z', [line('1600', 0, 2_000, 'fcp_acme:INV3')]);
    const res = reserveOpenItems([item], [away], facts());
    const slot = res.byItem.get(itemReservationKey(ADMIN_A, 'payable', 'fcp_acme:INV3'));
    expect(slot?.remaining).toBe(10_000);
    expect(slot?.holders).toEqual([]);
    expect(res.takenByOlder.size).toBe(0);
  });

  it('reserves nothing for drafts before startDate, in a closed month, or non-pending', () => {
    const item: ReservableItem = {
      administrationId: ADMIN_A,
      side: 'payable',
      itemRef: 'fcp_acme:INV4',
      open: 10_000,
    };
    const drafts = [
      draft('fpr_before', '2027-03-01T00:00:00Z', [line('1600', 5_000, 0, 'fcp_acme:INV4')], {
        entryDate: '2026-12-20',
      }),
      draft('fpr_closed', '2027-03-02T00:00:00Z', [line('1600', 5_000, 0, 'fcp_acme:INV4')], {
        entryDate: '2027-01-15',
      }),
      draft('fpr_rejected', '2027-03-03T00:00:00Z', [line('1600', 5_000, 0, 'fcp_acme:INV4')], {
        status: 'rejected',
      }),
      draft('fpr_superseded', '2027-03-04T00:00:00Z', [line('1600', 5_000, 0, 'fcp_acme:INV4')], {
        status: 'superseded',
      }),
      draft('fpr_posted', '2027-03-05T00:00:00Z', [line('1600', 5_000, 0, 'fcp_acme:INV4')], {
        status: 'posted',
      }),
      // An approved (not yet posted) draft IS pending and reserves.
      draft('fpr_approved', '2027-03-06T00:00:00Z', [line('1600', 3_000, 0, 'fcp_acme:INV4')], {
        status: 'approved',
      }),
    ];
    const res = reserveOpenItems([item], drafts, facts());
    const slot = res.byItem.get(itemReservationKey(ADMIN_A, 'payable', 'fcp_acme:INV4'));
    expect(slot?.remaining).toBe(7_000);
    expect(slot?.holders.map((h) => h.proposalId)).toEqual(['fpr_approved']);
  });

  it('keeps businesses and sides separate for identical itemRef keys, and honors exceptBankLineId', () => {
    const items: ReservableItem[] = [
      { administrationId: ADMIN_A, side: 'payable', itemRef: 'fcp_x:42', open: 1_000 },
      { administrationId: ADMIN_A, side: 'receivable', itemRef: 'fcp_x:42', open: 1_000 },
      { administrationId: ADMIN_B, side: 'payable', itemRef: 'fcp_x:42', open: 1_000 },
    ];
    const drafts = [
      draft('fpr_a_pay', '2027-03-10T09:00:00Z', [line('1600', 600, 0, 'fcp_x:42')], {
        adminId: ADMIN_A,
        bankLineId: 'fbl_mine',
      }),
      draft('fpr_a_rec', '2027-03-10T09:00:00Z', [line('1300', 0, 200, 'fcp_x:42')], {
        adminId: ADMIN_A,
      }),
    ];
    const res = reserveOpenItems(items, drafts, facts());
    expect(applyReservations(items, res).map((i) => i.open)).toEqual([400, 800, 1_000]);

    const excluding = reserveOpenItems(items, drafts, facts(), { exceptBankLineId: 'fbl_mine' });
    expect(applyReservations(items, excluding).map((i) => i.open)).toEqual([1_000, 800, 1_000]);
  });
});
