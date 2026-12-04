import type { DraftOrigin, ProposalLine } from '@whombat/core';
import { FINANCE_GUARDS_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { type ProposalRow, readsFinanceGuards, toFinanceProposal } from '../views';
import {
  initialLinesBy,
  isHandWork,
  isManualHandWork,
  isUnedited,
  nextDraftAuthorship,
  sameProposalLines,
  stripNonItemRefs,
} from './drafts';

const line = (
  accountCode: string,
  debit: number,
  credit: number,
  extra: Partial<ProposalLine> = {},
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
  itemRef: null,
  documentId: null,
  bankLineId: null,
  ...extra,
});

type DraftState = {
  origin: DraftOrigin | null;
  edited: boolean;
  linesBy: ProposalRow['madeBy'] | null;
  madeBy: ProposalRow['madeBy'];
  version: number;
  entryDate: string;
  counterpartyId: string | null;
  invoiceNumber: string | null;
  lines: ProposalLine[];
};

const baseLines = () => [line('1100', 0, 1000), line('1600', 1000, 0, { itemRef: 'fcp_a:INV1' })];

function makeDraft(
  origin: DraftOrigin | null,
  madeBy: ProposalRow['madeBy'],
  linesBy?: ProposalRow['madeBy'] | null,
): DraftState {
  return {
    origin,
    edited: false,
    linesBy: initialLinesBy({ origin, madeBy, ...(linesBy !== undefined ? { linesBy } : {}) }),
    madeBy,
    version: 1,
    entryDate: '2027-03-10',
    counterpartyId: 'fcp_a',
    invoiceNumber: 'INV-1',
    lines: baseLines(),
  };
}

function save(
  draft: DraftState,
  changer: 'person' | 'assistant',
  patch: Partial<Pick<DraftState, 'entryDate' | 'counterpartyId' | 'invoiceNumber' | 'lines'>>,
): DraftState {
  const after = {
    entryDate: patch.entryDate ?? draft.entryDate,
    counterpartyId: patch.counterpartyId !== undefined ? patch.counterpartyId : draft.counterpartyId,
    invoiceNumber: patch.invoiceNumber !== undefined ? patch.invoiceNumber : draft.invoiceNumber,
    lines: patch.lines ?? draft.lines,
  };
  const next = nextDraftAuthorship(draft, after, changer);
  return {
    ...draft,
    ...after,
    edited: next.edited,
    linesBy: next.linesBy,
    madeBy: changer,
    version: draft.version + 1,
  };
}

/** Simulates a save on an older runtime after a schema rollback: bumps version and sets `madeBy`, leaves `edited`/`linesBy` as stored. */
function rollbackSave(draft: DraftState, changer: 'person' | 'assistant'): DraftState {
  return { ...draft, madeBy: changer, version: draft.version + 1 };
}

describe('full authorship table: who made and changed a draft vs hand work and unedited', () => {
  const editedLines = () => [line('1100', 0, 1000), line('4220', 1000, 0)];

  const cases: {
    name: string;
    build: () => DraftState;
    handWork: boolean;
    manualHandWork: boolean;
    unedited: boolean;
  }[] = [
    // --- Fresh drafts as created ---
    {
      name: 'pre-A1 draft (no origin) made by rule',
      build: () => makeDraft(null, 'rule', null),
      handWork: false,
      manualHandWork: false,
      unedited: true,
    },
    {
      name: 'pre-A1 draft (no origin) made by person (*Make a booking* before A1)',
      build: () => makeDraft(null, 'person', null),
      handWork: false,
      manualHandWork: false,
      unedited: true,
    },
    {
      name: 'pre-A1 draft (no origin) edited by owner after A1 is still never hand work',
      build: () => save(makeDraft(null, 'person', null), 'person', { lines: editedLines() }),
      handWork: false,
      manualHandWork: false,
      unedited: false,
    },
    {
      name: 'import match draft (Finance built, rule)',
      build: () => makeDraft({ kind: 'match' }, 'rule'),
      handWork: false,
      manualHandWork: false,
      unedited: true,
    },
    {
      name: 'Make a booking match draft (owner pressed, Finance built lines)',
      build: () => makeDraft({ kind: 'match' }, 'person'),
      handWork: false,
      manualHandWork: false,
      unedited: true,
    },
    {
      name: 'bank fee draft (Finance built)',
      build: () => makeDraft({ kind: 'bank_fee' }, 'rule'),
      handWork: false,
      manualHandWork: false,
      unedited: true,
    },
    {
      name: 'fallback suspense draft (owner pressed Make a booking)',
      build: () => makeDraft({ kind: 'fallback' }, 'person'),
      handWork: false,
      manualHandWork: false,
      unedited: true,
    },
    {
      name: 'Pays an invoice draft (owner tapped, Finance built lines)',
      build: () => makeDraft({ kind: 'pays_item' }, 'person'),
      handWork: false,
      manualHandWork: false,
      unedited: true,
    },
    {
      name: 'Payroll answer draft (owner answered, Finance built lines)',
      build: () =>
        makeDraft(
          { kind: 'answer', answer: 'payroll', payroll: { part: 'net_salary', period: '2027-03' } },
          'person',
        ),
      handWork: false,
      manualHandWork: false,
      unedited: true,
    },
    {
      name: 'owner manual draft on bank line',
      build: () => makeDraft({ kind: 'manual' }, 'person'),
      handWork: true,
      manualHandWork: true,
      unedited: true,
    },
    {
      name: 'assistant manual draft on bank line',
      build: () => makeDraft({ kind: 'manual' }, 'assistant'),
      handWork: false,
      manualHandWork: false,
      unedited: true,
    },

    // --- Owner changes on Finance-built drafts ---
    {
      name: 'owner moves only the date of a Pays an invoice draft -> never hand work',
      build: () => save(makeDraft({ kind: 'pays_item' }, 'person'), 'person', { entryDate: '2027-03-11' }),
      handWork: false,
      manualHandWork: false,
      unedited: false,
    },
    {
      name: 'owner moves only the date of a Payroll answer draft -> never hand work',
      build: () =>
        save(
          makeDraft(
            { kind: 'answer', answer: 'payroll', payroll: { part: 'net_salary', period: '2027-03' } },
            'person',
          ),
          'person',
          { entryDate: '2027-03-11' },
        ),
      handWork: false,
      manualHandWork: false,
      unedited: false,
    },
    {
      name: 'owner changes only counterparty on a match draft -> edited, not hand work',
      build: () => save(makeDraft({ kind: 'match' }, 'rule'), 'person', { counterpartyId: 'fcp_b' }),
      handWork: false,
      manualHandWork: false,
      unedited: false,
    },
    {
      name: 'owner changes only invoice number on a match draft -> edited, not hand work',
      build: () => save(makeDraft({ kind: 'match' }, 'rule'), 'person', { invoiceNumber: 'INV-2' }),
      handWork: false,
      manualHandWork: false,
      unedited: false,
    },
    {
      name: 'owner saves description/note alone on a match draft -> not edited, not hand work, no longer unedited',
      build: () => save(makeDraft({ kind: 'match' }, 'rule'), 'person', {}),
      handWork: false,
      manualHandWork: false,
      unedited: false,
    },
    {
      name: 'owner edits lines of a match draft -> hand work, NOT manual hand work',
      build: () => save(makeDraft({ kind: 'match' }, 'rule'), 'person', { lines: editedLines() }),
      handWork: true,
      manualHandWork: false,
      unedited: false,
    },
    {
      name: 'owner edits lines of a fallback draft, then saves a note -> stays hand work',
      build: () =>
        save(
          save(makeDraft({ kind: 'fallback' }, 'person'), 'person', { lines: editedLines() }),
          'person',
          {},
        ),
      handWork: true,
      manualHandWork: false,
      unedited: false,
    },

    // --- Mixed owner & assistant changes ---
    {
      name: 'owner moves only the date of an assistant manual draft -> stays the assistant’s, not hand work',
      build: () => save(makeDraft({ kind: 'manual' }, 'assistant'), 'person', { entryDate: '2027-03-11' }),
      handWork: false,
      manualHandWork: false,
      unedited: false,
    },
    {
      name: 'owner saves a note after assistant edited lines -> stays not hand work',
      build: () =>
        save(save(makeDraft({ kind: 'match' }, 'rule'), 'assistant', { lines: editedLines() }), 'person', {}),
      handWork: false,
      manualHandWork: false,
      unedited: false,
    },
    {
      name: 'owner edits lines of an assistant manual draft -> becomes manual hand work',
      build: () => save(makeDraft({ kind: 'manual' }, 'assistant'), 'person', { lines: editedLines() }),
      handWork: true,
      manualHandWork: true,
      unedited: false,
    },
    {
      name: 'assistant edits lines of an owner manual draft -> no longer hand work',
      build: () => save(makeDraft({ kind: 'manual' }, 'person'), 'assistant', { lines: editedLines() }),
      handWork: false,
      manualHandWork: false,
      unedited: false,
    },
    {
      name: 'assistant moves only the date of an owner manual draft -> madeBy is assistant, not hand work',
      build: () => save(makeDraft({ kind: 'manual' }, 'person'), 'assistant', { entryDate: '2027-03-12' }),
      handWork: false,
      manualHandWork: false,
      unedited: false,
    },
    {
      name: 'owner saves description alone on owner manual draft -> still manual hand work, no longer unedited',
      build: () => save(makeDraft({ kind: 'manual' }, 'person'), 'person', {}),
      handWork: true,
      manualHandWork: true,
      unedited: false,
    },

    // --- Rollback simulations (older runtime sets madeBy and bumps version, leaves edited & linesBy alone) ---
    {
      name: 'assistant change saved by an older runtime after rollback on owner manual draft -> NOT hand work',
      build: () => rollbackSave(makeDraft({ kind: 'manual' }, 'person'), 'assistant'),
      handWork: false,
      manualHandWork: false,
      unedited: false,
    },
    {
      name: 'assistant change saved by older runtime on owner-edited match draft -> NOT hand work',
      build: () =>
        rollbackSave(
          save(makeDraft({ kind: 'match' }, 'rule'), 'person', { lines: editedLines() }),
          'assistant',
        ),
      handWork: false,
      manualHandWork: false,
      unedited: false,
    },
    {
      name: 'fallback draft changed on older runtime -> no longer unedited (version bumped)',
      build: () => rollbackSave(makeDraft({ kind: 'fallback' }, 'person'), 'person'),
      handWork: false,
      manualHandWork: false,
      unedited: false,
    },
    {
      name: 'documented accepted risk: owner manual draft -> assistant edit on older runtime -> owner note on older runtime reads as hand work',
      build: () => rollbackSave(rollbackSave(makeDraft({ kind: 'manual' }, 'person'), 'assistant'), 'person'),
      handWork: true,
      manualHandWork: true,
      unedited: false,
    },
  ];

  for (const c of cases) {
    it(c.name, () => {
      const state = c.build();
      expect(isHandWork(state)).toBe(c.handWork);
      expect(isManualHandWork(state)).toBe(c.manualHandWork);
      expect(isUnedited(state)).toBe(c.unedited);
    });
  }
});

describe('nextDraftAuthorship and line comparison', () => {
  it('treats identical lines (including omitted vs false placeholder) as unchanged', () => {
    const a = [line('1100', 0, 500), line('2999', 500, 0)];
    const b = [line('1100', 0, 500, { placeholder: false }), line('2999', 500, 0)];
    expect(sameProposalLines(a, b)).toBe(true);
    const c = [line('1100', 0, 500), line('2999', 500, 0, { placeholder: true })];
    expect(sameProposalLines(a, c)).toBe(false);
  });

  it('sets edited on each booking field individually, and linesBy only when lines change', () => {
    const start = makeDraft({ kind: 'match' }, 'rule');
    // Description-only change (lines, date, party, number all equal):
    expect(nextDraftAuthorship(start, start, 'person')).toEqual({
      edited: false,
      linesBy: 'rule',
      linesChanged: false,
      bookingChanged: false,
    });
    // Booking date:
    expect(nextDraftAuthorship(start, { ...start, entryDate: '2027-03-15' }, 'person')).toEqual({
      edited: true,
      linesBy: 'rule',
      linesChanged: false,
      bookingChanged: true,
    });
    // Counterparty:
    expect(nextDraftAuthorship(start, { ...start, counterpartyId: 'fcp_other' }, 'person')).toEqual({
      edited: true,
      linesBy: 'rule',
      linesChanged: false,
      bookingChanged: true,
    });
    // Invoice number:
    expect(nextDraftAuthorship(start, { ...start, invoiceNumber: 'INV-9' }, 'person')).toEqual({
      edited: true,
      linesBy: 'rule',
      linesChanged: false,
      bookingChanged: true,
    });
    // Lines:
    expect(
      nextDraftAuthorship(
        start,
        { ...start, lines: [line('1100', 0, 1000), line('4220', 1000, 0)] },
        'person',
      ),
    ).toEqual({
      edited: true,
      linesBy: 'person',
      linesChanged: true,
      bookingChanged: true,
    });
  });

  it('keeps edited true once set, even on a later description-only save', () => {
    const edited = save(makeDraft({ kind: 'match' }, 'rule'), 'person', { entryDate: '2027-03-15' });
    const afterNote = save(edited, 'person', {});
    expect(afterNote.edited).toBe(true);
    expect(afterNote.linesBy).toBe('rule');
  });
});

describe('protocol minor gating for origin and edited', () => {
  const row: ProposalRow = {
    id: 'fpr_aaaaaaaaaaaa',
    burrowId: 'burrow-hq',
    adminId: 'fad_aaaaaaaaaaaa',
    dossierId: null,
    bankLineId: 'fbl_aaaaaaaaaaaa',
    kind: 'bank',
    status: 'draft',
    version: 1,
    entryDate: '2027-03-10',
    description: 'Fee',
    counterpartyId: null,
    invoiceNumber: null,
    lines: baseLines(),
    madeBy: 'rule',
    origin: { kind: 'bank_fee' },
    edited: false,
    linesBy: 'rule',
    fxDate: null,
    fxFrom: null,
    vatSetUnder: null,
    ruleDay: null,
    approvedSnapshot: null,
    approvedAt: null,
    approvedBy: null,
    decisionRef: null,
    rejectReason: null,
    entryId: null,
    createdAt: new Date('2027-03-10T10:00:00Z'),
    updatedAt: new Date('2027-03-10T10:00:00Z'),
  };

  it('includes origin and edited from minor 36 and outside a session, and leaves both out below minor 36', () => {
    expect(readsFinanceGuards(undefined)).toBe(true);
    expect(readsFinanceGuards(FINANCE_GUARDS_MINOR)).toBe(true);
    expect(readsFinanceGuards(FINANCE_GUARDS_MINOR - 1)).toBe(false);

    const current = toFinanceProposal(row, [], FINANCE_GUARDS_MINOR);
    expect(current.origin).toEqual({ kind: 'bank_fee' });
    expect(current.edited).toBe(false);

    const noSession = toFinanceProposal(row, []);
    expect(noSession.origin).toEqual({ kind: 'bank_fee' });
    expect(noSession.edited).toBe(false);

    const older = toFinanceProposal(row, [], FINANCE_GUARDS_MINOR - 1);
    expect('origin' in older).toBe(false);
    expect('edited' in older).toBe(false);
  });
});

describe('stripNonItemRefs', () => {
  it('keeps itemRef on receivables/payables accounts and drops it on every other account', () => {
    const out = stripNonItemRefs(
      [
        line('1600', 1000, 0, { itemRef: 'fcp_a:INV1' }),
        line('1300', 0, 500, { itemRef: 'fcp_b:S1' }),
        line('4220', 500, 0, { itemRef: 'fcp_a:INV1' }),
        line('1100', 0, 1000, { itemRef: 'fcp_a:INV1' }),
      ],
      new Set(['1300', '1600']),
    );
    expect(out.map((l) => [l.accountCode, l.itemRef])).toEqual([
      ['1600', 'fcp_a:INV1'],
      ['1300', 'fcp_b:S1'],
      ['4220', null],
      ['1100', null],
    ]);
  });
});
