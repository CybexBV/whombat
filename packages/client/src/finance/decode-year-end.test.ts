/**
 * Tolerant decoding for Finance's year-end checklist (session minor 48):
 * - To do's answer with `yearEnd` parses under its endpoint schema and decodes cleanly through the previous minor's
 *   schema (`yearEnd` left out), the path `packages/client/src/http/client.ts` uses.
 * - A checklist from a newer box with a question, a follow-up field or a note this app doesn't know still decodes:
 *   the unknown list items are dropped and the answers the app knows stay, also when a stale save's refusal carries it.
 */
import { FinanceTodoList, newId } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { decodeTolerant } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../http/errors';
import { decodeForUi } from '../tolerant';
import { financeRefusal, yearEndOfRefusal } from './index';

const F = api.finance;
const ADMIN_ID = newId('financeAdministration');

// The previous minor's To do answer: before the year-end rows.
const FinanceTodoList47 = FinanceTodoList.omit({ yearEnd: true });

const checklist = {
  administrationId: ADMIN_ID,
  fiscalYear: 2026,
  from: '2026-01-01',
  to: '2026-12-31',
  opensOn: '2026-10-01',
  formKind: 'bv',
  topics: ['car', 'home_office', 'assets', 'dga_salary', 'dividend', 'current_account'],
  answers: { car: 'business', carPrivateKm: 320, carTripLog: true, dgaSalary: 5_800_000 },
  answered: 2,
  total: 6,
  handedOverAt: null,
  handedOverOn: null,
  version: 3,
  updatedAt: '2026-11-15T10:00:00.000Z',
  currency: 'EUR',
  december31Ended: false,
  currentAccount: {
    accountCode: '0700',
    accountName: 'Rekening-courant directie',
    december31: '2026-12-31',
    final: false,
    balanceOn: '2026-11-15',
    balance: 0,
    largestOwedByYou: 2_000_000,
    largestOwedToYou: 0,
  },
  notes: [{ code: 'current_account_interest', threshold: 1_750_000 }],
};

describe('Finance year end (minor 47 → 48) tolerant decoding', () => {
  it('decodes a minor-48 To do answer with year-end rows through the minor-47 schema', () => {
    const todo = {
      items: [],
      nextCursor: null,
      counts: { ready: 0, choice: 0, look: 0, reading: 0 },
      strips: [],
      yearEnd: [{ administrationId: ADMIN_ID, fiscalYear: 2026, to: '2026-12-31', answered: 2, total: 6 }],
    };
    expect(F.todo.response.safeParse(todo).success).toBe(true);
    const decoded = decodeTolerant(FinanceTodoList47, todo);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.skipped).toEqual([]);
  });

  it('parses the checklists and a save’s answer', () => {
    expect(F.yearEnd.response.safeParse({ checklists: [checklist] }).success).toBe(true);
    expect(F.yearEndSave.response.safeParse({ checklist }).success).toBe(true);
  });

  it('keeps a newer box’s checklist readable: unknown questions and notes dropped, known answers kept', () => {
    const newer = {
      checklists: [
        {
          ...checklist,
          topics: [...checklist.topics, 'future_topic'],
          answers: { ...checklist.answers, futureField: 'x' },
          notes: [...checklist.notes, { code: 'future_note', extra: 1 }],
        },
      ],
    };
    const decoded = decodeForUi(F.yearEnd.response, newer);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    const [read] = decoded.data.checklists;
    expect(read?.topics).toEqual(checklist.topics);
    expect(read?.notes.map((n) => n.code)).toEqual(['current_account_interest']);
    expect(read?.answers.dgaSalary).toBe(5_800_000);
    expect(decoded.skipped.map((s) => s.value)).toEqual(
      expect.arrayContaining(['future_topic', 'future_note']),
    );
  });

  it('reads a newer box’s checklist on a stale save’s refusal the same way', () => {
    const current = {
      ...checklist,
      version: 4,
      topics: [...checklist.topics, 'future_topic'],
      notes: [...checklist.notes, { code: 'future_note', extra: 1 }],
    };
    const stale = (details: unknown) =>
      new ApiError(409, 'conflict', 'Changed.', null, 'finance.yearEndSave', {}, details);
    const refused = stale({ code: 'stale', current });
    const read = yearEndOfRefusal(financeRefusal(refused));
    expect(read?.version).toBe(4);
    expect(read?.topics).toEqual(checklist.topics);
    expect(read?.answers.dgaSalary).toBe(5_800_000);
    expect(yearEndOfRefusal(financeRefusal(stale({ code: 'stale' })))).toBeNull();
    expect(yearEndOfRefusal(financeRefusal(stale({ code: 'stale', current: { version: 'x' } })))).toBeNull();
  });
});
