/**
 * Tolerant decoding across session minor 61 → 62 (the bank link): To do's list gained `bankLinks`. A minor-62 answer
 * parses under minor 62's endpoint schema and decodes with minor 61's schema through `decodeTolerant` and `decodeForUi`
 * (the path `packages/client/src/http/client.ts` uses) with nothing skipped and every minor-61 field intact; a minor-61
 * answer, without `bankLinks`, still parses under minor 62.
 */
import { FinanceTodoList, newId } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { decodeTolerant } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { decodeForUi } from '../tolerant';

const F = api.finance;

// Minor 61's To do list: the same, without the bank link.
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

describe('To do’s bank links across minor 61 → 62', () => {
  it('parses a minor-62 answer, and a minor-61 app decodes it with nothing skipped', () => {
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

  it('parses a minor-61 answer under minor 62, with no bank links', () => {
    const checked = F.todo.response.safeParse(answer61);
    expect(checked.success).toBe(true);
    if (checked.success) expect(checked.data.bankLinks).toBeUndefined();
  });
});
