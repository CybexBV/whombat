/**
 * Tolerant decoding across session minor 64 → 65 (the bank link): To do's list gained `bankLinks`. A minor-65 answer
 * parses under minor 65's endpoint schema and decodes with minor 64's schema through `decodeTolerant` and `decodeForUi`
 * (the path `packages/client/src/http/client.ts` uses) with nothing skipped and every minor-64 field intact; a minor-64
 * answer, without `bankLinks`, still parses under minor 65.
 */
import { FinanceTodoList, newId } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { decodeTolerant } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { decodeForUi } from '../tolerant';

const F = api.finance;

// Minor 64's To do list: the same, without the bank link.
const FinanceTodoList61 = FinanceTodoList.omit({ bankLinks: true });

const answer61 = {
  items: [],
  nextCursor: null,
  counts: { ready: 0, choice: 1, look: 2, reading: 0 },
  strips: [],
};

const administrationId = newId('financeAdministration');

const answer62 = {
  ...answer61,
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

describe('To do’s bank links across minor 64 → 65', () => {
  it('parses a minor-65 answer, and a minor-64 app decodes it with nothing skipped', () => {
    const checked = F.todo.response.safeParse(answer62);
    expect(checked.success, checked.success ? '' : JSON.stringify(checked.error.issues)).toBe(true);

    const tolerant = decodeTolerant(FinanceTodoList61, answer62);
    expect(tolerant.ok).toBe(true);
    if (!tolerant.ok) return;
    expect(tolerant.skipped).toEqual([]);
    expect(tolerant.data.counts).toEqual(answer61.counts);
    expect(tolerant.data.strips).toEqual([]);

    const ui = decodeForUi(FinanceTodoList61, answer62);
    expect(ui.ok).toBe(true);
    if (ui.ok) expect(ui.skipped).toEqual([]);
  });

  it('parses a minor-64 answer under minor 65, with no bank links', () => {
    const checked = F.todo.response.safeParse(answer61);
    expect(checked.success).toBe(true);
    if (checked.success) expect(checked.data.bankLinks).toBeUndefined();
  });
});
