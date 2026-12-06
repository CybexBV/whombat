import { newId } from '@whombat/core';
import { FinanceImportPreviewBody } from '@whombat/core/contracts';
import { FINANCE_ADDRESS_MINOR, FINANCE_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../http/errors';
import {
  attemptKeys,
  FINANCE_OPEN_ITEMS_PAGES_MAX,
  financeAddressLookup,
  financeDossierHref,
  financeRefusal,
  financeSettingsShown,
  financeShown,
  financeTabPath,
  financeTodoHref,
  isFinanceTab,
  isFinanceView,
  loadFinanceOpenItems,
  newIdempotencyKey,
} from './index';
import { previewBody } from './react';

const speaks = { major: 5, minor: FINANCE_MINOR };
const older = { major: 5, minor: FINANCE_MINOR - 1 };

describe('when Finance shows', () => {
  it('shows the place only to the owner, on a box that speaks it, once it is on', () => {
    expect(financeShown({ protocol: speaks, owner: true, enabled: true })).toBe(true);
    expect(financeShown({ protocol: speaks, owner: true, enabled: false })).toBe(false);
    // Unknown yet: not shown, so a box without Finance never flashes it.
    expect(financeShown({ protocol: speaks, owner: true, enabled: undefined })).toBe(false);
    expect(financeShown({ protocol: speaks, owner: false, enabled: true })).toBe(false);
    expect(financeShown({ protocol: older, owner: true, enabled: true })).toBe(false);
    expect(financeShown({ protocol: null, owner: true, enabled: true })).toBe(false);
  });

  it('shows Settings → Finance to the owner, on or off, where the box speaks it', () => {
    expect(financeSettingsShown({ protocol: speaks, owner: true })).toBe(true);
    expect(financeSettingsShown({ protocol: speaks, owner: false })).toBe(false);
    expect(financeSettingsShown({ protocol: older, owner: true })).toBe(false);
  });

  it('asks a business’s address as its postcode and number only of a box that looks it up', () => {
    expect(financeAddressLookup({ major: 5, minor: FINANCE_ADDRESS_MINOR })).toBe(true);
    expect(financeAddressLookup(speaks)).toBe(false);
    expect(financeAddressLookup(null)).toBe(false);
  });
});

describe('an import’s preview', () => {
  const file = { administrationId: newId('financeAdministration'), documentId: newId('financeDocument') };

  it('sends where an audit file goes and which period the accountant’s VAT return covers', () => {
    const books = previewBody({ ...file, kind: 'xaf' });
    const reference = previewBody({ ...file, kind: 'xaf', target: 'reference' });
    const vat = previewBody({ ...file, kind: 'reference_vat_csv', period: '2027-Q1' });
    expect(books).toMatchObject({ kind: 'xaf', target: 'books' });
    expect(reference).toMatchObject({ kind: 'xaf', target: 'reference' });
    expect(vat).toMatchObject({ target: 'reference', period: '2027-Q1' });
    // Other kinds always go into the books, without a period.
    const bank = previewBody({ ...file, kind: 'camt053', target: 'reference', period: '2027-Q1' });
    expect(bank).toMatchObject({ target: 'books' });
    expect(bank).not.toHaveProperty('period');
    for (const body of [books, reference, vat, bank])
      expect(FinanceImportPreviewBody.safeParse(body).success).toBe(true);
  });
});

describe('Finance addresses', () => {
  it('names the tabs, a question group and a dossier', () => {
    expect(financeTabPath('overview')).toBe('/finance');
    expect(financeTabPath('todo')).toBe('/finance/todo');
    expect(financeTabPath('import')).toBe('/finance/import');
    expect(financeTabPath('setup')).toBe('/finance/setup');
    expect(isFinanceTab('import')).toBe(false);
    expect(isFinanceView('import')).toBe(true);
    expect(isFinanceTab('setup')).toBe(false);
    expect(isFinanceView('setup')).toBe(true);
    expect(isFinanceTab('journal')).toBe(false);
    expect(financeTodoHref('staging', 'choose_administration')).toBe(
      '/finance/todo?admin=staging&reason=choose_administration',
    );
    expect(financeTodoHref(null)).toBe('/finance/todo');
    expect(financeDossierHref('fds_1')).toBe('/finance/documents/fds_1');
  });
});

describe('refusals', () => {
  it('reads the code, the current object and the problems', () => {
    const stale = new ApiError(
      409,
      'conflict',
      'Changed.',
      {},
      'finance.dossiersRoute',
      {},
      {
        code: 'stale',
        current: { id: 'fds_1', version: 3 },
      },
    );
    expect(financeRefusal(stale)).toEqual({
      code: 'stale',
      current: { id: 'fds_1', version: 3 },
      status: 409,
    });
    const problems = new ApiError(
      409,
      'conflict',
      'No.',
      {},
      'finance.proposalsApprove',
      {},
      {
        code: 'proposal_problems',
        problems: ['unbalanced', 3],
      },
    );
    expect(financeRefusal(problems)?.problems).toEqual(['unbalanced']);
    expect(financeRefusal(new ApiError(403, 'forbidden', 'No.', {}, 'finance.status'))?.code).toBe(
      'forbidden',
    );
    expect(financeRefusal(new Error('offline'))).toBeNull();
  });
});

describe('a key per attempt', () => {
  it('keeps the key while the same thing is tried again, a new one after', () => {
    expect(newIdempotencyKey()).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    const keys = attemptKeys();
    const first = keys.for('fpp_1:2');
    expect(keys.for('fpp_1:2')).toBe(first);
    expect(keys.for('fpp_1:3')).not.toBe(first);
    const again = keys.for('fpp_1:3');
    keys.done();
    expect(keys.for('fpp_1:3')).not.toBe(again);
  });
});

describe('every open item', () => {
  const item = (n: number) => ({
    itemRef: `fcp_example:${n}`,
    side: 'receivable' as const,
    counterpartyId: null,
    counterpartyName: null,
    invoiceNumber: String(n),
    entryDate: '2027-01-05',
    original: 100,
    open: 100,
    dossierId: null,
    dueDate: null,
  });

  it('follows the cursor to the last page', async () => {
    const asked: (string | null)[] = [];
    const out = await loadFinanceOpenItems(async (cursor) => {
      asked.push(cursor);
      const from = cursor ? Number(cursor) : 0;
      const items = Array.from({ length: Math.min(200, 450 - from) }, (_, i) => item(from + i));
      return { items, nextCursor: from + 200 < 450 ? String(from + 200) : null };
    });
    expect(out.items).toHaveLength(450);
    expect(out.truncated).toBe(false);
    expect(asked).toEqual([null, '200', '400']);
  });

  it('stops after its most pages and says so', async () => {
    let n = 0;
    const out = await loadFinanceOpenItems(async () => {
      n += 1;
      return { items: [item(n)], nextCursor: 'more' };
    });
    expect(n).toBe(FINANCE_OPEN_ITEMS_PAGES_MAX);
    expect(out.truncated).toBe(true);
  });
});
