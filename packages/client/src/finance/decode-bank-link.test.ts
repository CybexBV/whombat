/**
 * Tolerant decoding across session minor 52 → 53 (the bank link): To do's list gained `bankLinks`. A minor-53 answer
 * parses under minor 53's endpoint schema and decodes with minor 52's schema through `decodeTolerant` and `decodeForUi`
 * (the path `packages/client/src/http/client.ts` uses) with nothing skipped and every minor-52 field intact; a minor-52
 * answer, without `bankLinks`, still parses under minor 53.
 */
import { FinanceTodoList, newId } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { decodeTolerant } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { decodeForUi } from '../tolerant';

const F = api.finance;

// Minor 52's To do list: the same, without the bank link.
const FinanceTodoList52 = FinanceTodoList.omit({ bankLinks: true });

const answer52 = {
  items: [],
  nextCursor: null,
  counts: { ready: 0, choice: 1, look: 2, reading: 0 },
  strips: [],
};

const administrationId = newId('financeAdministration');

const answer53 = {
  ...answer52,
  bankLinks: [
    {
      linkId: newId('financeBankLink'),
      provider: 'ponto',
      administrationIds: [administrationId],
      problem: null,
      problemSince: null,
      consent: 'ending',
      consentEndsAt: '2026-12-12T09:00:00.000Z',
      behind: [
        {
          bankAccountId: newId('financeBankAccount'),
          administrationId,
          iban: 'NL91ABNA0417164300',
          name: 'Zakelijke rekening',
          behind: 'balance',
          through: '2026-11-28',
        },
      ],
    },
  ],
};

describe('To do’s bank links across minor 52 → 53', () => {
  it('parses a minor-53 answer, and a minor-52 app decodes it with nothing skipped', () => {
    const checked = F.todo.response.safeParse(answer53);
    expect(checked.success, checked.success ? '' : JSON.stringify(checked.error.issues)).toBe(true);

    const tolerant = decodeTolerant(FinanceTodoList52, answer53);
    expect(tolerant.ok).toBe(true);
    if (!tolerant.ok) return;
    expect(tolerant.skipped).toEqual([]);
    expect(tolerant.data.counts).toEqual(answer52.counts);
    expect(tolerant.data.strips).toEqual([]);

    const ui = decodeForUi(FinanceTodoList52, answer53);
    expect(ui.ok).toBe(true);
    if (ui.ok) expect(ui.skipped).toEqual([]);
  });

  it('parses a minor-52 answer under minor 53, with no bank links', () => {
    const checked = F.todo.response.safeParse(answer52);
    expect(checked.success).toBe(true);
    if (checked.success) expect(checked.data.bankLinks).toBeUndefined();
  });
});
