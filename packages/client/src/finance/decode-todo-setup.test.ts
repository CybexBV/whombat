/**
 * Tolerant decoding across session minor 90 → 91 (the top of To do): To do's list gained `setup` and `vatLines`, an
 * item `paymentsHere`, and the overview's bank `withoutStatements`. A minor-91 answer parses under minor 91's endpoint
 * schema and decodes with minor 90's schema through `decodeTolerant` and `decodeForUi` (the path
 * `packages/client/src/http/client.ts` uses) with nothing skipped; a minor-90 answer, without them, still parses.
 */
import { type FinanceTodoItem, FinanceTodoList, newId } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { decodeTolerant } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { decodeForUi } from '../tolerant';

const F = api.finance;

// Minor 90's To do list: the same, without the top of To do or the payments under an invoice.
const FinanceTodoList90 = FinanceTodoList.omit({ setup: true, vatLines: true }).extend({
  items: FinanceTodoList.shape.items.element.omit({ paymentsHere: true }).array(),
});

const administrationId = newId('financeAdministration');
const bankAccountId = newId('financeBankAccount');
const dossierId = newId('financeDossier');

const invoice: FinanceTodoItem = {
  key: `d:${dossierId}`,
  group: 'look',
  kind: 'dossier',
  administrationId,
  date: '2026-11-20',
  question: null,
  dossier: null,
  bankLine: null,
  proposal: null,
  difference: null,
  checksOk: null,
  suggestedAdministrationId: null,
  duplicateOf: null,
  related: null,
};

const answer90 = {
  items: [invoice],
  nextCursor: null,
  counts: { ready: 0, choice: 0, look: 1, reading: 0 },
  strips: [],
};

const answer91 = {
  ...answer90,
  items: [{ ...invoice, paymentsHere: 1 }],
  setup: [
    {
      kind: 'no_statements',
      administrationId,
      key: `no_statements:${bankAccountId}`,
      bankAccountId,
      bankAccountName: 'Spaarrekening',
    },
    { kind: 'opening_balance', administrationId, key: 'opening_balance', startDate: '2026-01-01' },
  ],
  vatLines: [
    { administrationId, period: '2026-Q4', due: '2027-01-31', documents: 1, bankLines: 0, others: 0 },
  ],
};

describe('To do’s top across minor 90 → 91', () => {
  it('parses a minor-91 answer, and a minor-90 app decodes it with nothing skipped', () => {
    const checked = F.todo.response.safeParse(answer91);
    expect(checked.success, checked.success ? '' : JSON.stringify(checked.error.issues)).toBe(true);

    const tolerant = decodeTolerant(FinanceTodoList90, answer91);
    expect(tolerant.ok).toBe(true);
    if (!tolerant.ok) return;
    expect(tolerant.skipped).toEqual([]);
    expect(tolerant.data.items.map((i) => i.key)).toEqual([invoice.key]);

    const ui = decodeForUi(FinanceTodoList90, answer91);
    expect(ui.ok).toBe(true);
    if (ui.ok) expect(ui.skipped).toEqual([]);
  });

  it('parses a minor-90 answer under minor 91, without the top', () => {
    const checked = F.todo.response.safeParse(answer90);
    expect(checked.success).toBe(true);
    if (!checked.success) return;
    expect(checked.data.setup).toBeUndefined();
    expect(checked.data.vatLines).toBeUndefined();
    expect(checked.data.items[0]?.paymentsHere).toBeUndefined();
  });
});
