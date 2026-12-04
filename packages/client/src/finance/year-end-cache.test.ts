/**
 * A year-end checklist put in the cached lists after a save or a stale refusal (`putFinanceYearEnd`): never over a later
 * version, and a save's answer never over a copy of its own version, which was read after the save; the card is given
 * what the lists hold then.
 */
import { QueryClient } from '@tanstack/react-query';
import type { FinanceYearEnd } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { endpointKey } from '../query/keys';
import { putFinanceYearEnd } from './react';

const BURROW = 'mara';
const ADMIN = 'fad_AAAAAAAAAAAAAAAAAAAA';

const checklist = (patch: Partial<FinanceYearEnd>): FinanceYearEnd => ({
  administrationId: ADMIN,
  fiscalYear: 2026,
  from: '2026-01-01',
  to: '2026-12-31',
  opensOn: '2026-10-01',
  formKind: 'bv',
  topics: ['car', 'home_office', 'assets', 'dga_salary', 'dividend', 'current_account'],
  answers: {},
  answered: 0,
  total: 6,
  handedOverAt: null,
  handedOverOn: null,
  version: 1,
  updatedAt: null,
  currency: 'EUR',
  december31Ended: false,
  currentAccount: null,
  notes: [],
  ...patch,
});

/** A cache holding Reports' list for 2026 with this checklist in it. */
function cached(c: FinanceYearEnd) {
  const qc = new QueryClient();
  const key = endpointKey(api.finance.yearEnd, {
    params: { burrow: BURROW },
    query: { administrationId: ADMIN, from: '2026-01-01', to: '2026-12-31' },
  });
  qc.setQueryData(key, { checklists: [c] });
  const held = () => (qc.getQueryData(key) as { checklists: FinanceYearEnd[] }).checklists[0];
  return { qc, held };
}

describe('a year-end checklist put in the cached lists', () => {
  it('takes a save’s answer over the list from before the save', () => {
    const { qc, held } = cached(checklist({ version: 0 }));
    const saved = checklist({ version: 1, answers: { note: 'Moved' } });
    expect(putFinanceYearEnd(qc, BURROW, saved, 'save')).toBe(saved);
    expect(held()).toEqual(saved);
  });

  it('keeps a read of the save’s own version over its late answer, with other data: the read came after it', () => {
    // Read after the save, as an eenmanszaak: the legal form changed meanwhile.
    const read = checklist({
      version: 1,
      formKind: 'eenmanszaak',
      topics: ['hours', 'car', 'home_office', 'assets'],
    });
    const { qc, held } = cached(read);
    const late = checklist({ version: 1, answers: { note: 'Moved' } });
    expect(putFinanceYearEnd(qc, BURROW, late, 'save')).toBe(read);
    expect(held()).toBe(read);
  });

  it('keeps a later version over a late answer or refusal, and gives it to the card', () => {
    const later = checklist({ version: 2, answers: { car: 'none' } });
    const { qc, held } = cached(later);
    expect(putFinanceYearEnd(qc, BURROW, checklist({ version: 1 }), 'save')).toBe(later);
    expect(putFinanceYearEnd(qc, BURROW, checklist({ version: 1 }), 'refusal')).toBe(later);
    expect(held()).toBe(later);
  });

  it('takes a refusal’s checklist of the same version: Settings changed it since the list was read', () => {
    const { qc, held } = cached(checklist({ version: 0 }));
    const now = checklist({ version: 0, currency: 'JPY' });
    expect(putFinanceYearEnd(qc, BURROW, now, 'refusal')).toBe(now);
    expect(held()).toEqual(now);
  });

  it('gives back the checklist itself when no list holds its year', () => {
    const { qc } = cached(checklist({ fiscalYear: 2025, version: 4 }));
    const saved = checklist({ version: 1 });
    expect(putFinanceYearEnd(qc, BURROW, saved, 'save')).toBe(saved);
  });
});
