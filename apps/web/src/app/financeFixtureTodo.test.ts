/**
 * The fixture world's To do beside the filter to one VAT period, as the box answers it: a payment waits under its
 * invoice only when the period holds the invoice, and neither the suppliers' cards nor the documents from before the
 * books come along.
 */

import { describe, expect, it } from 'vitest';
import { createFixtureDeadlines } from './financeFixtureDeadlines';
import { seedSupplierCards } from './financeFixtureSupplierChoice';
import { todoAnswer } from './financeFixtureTodo';
import { HOLD, seedWorld } from './financeFixtureWorld';

const TODAY = '2026-12-05';
const NOW = Date.parse(`${TODAY}T09:00:00.000Z`);

/** The seeded world, with the energy bill dated in September while its payment stays in November. */
function world() {
  const w = seedWorld(NOW, 'seeded');
  const bill = w.dossiers.find((d) => d.id === 'fds_fxenergy');
  if (!bill) throw new Error('no energy bill in the fixture world');
  bill.fields = { ...bill.fields, issueDate: '2026-09-20' };
  return w;
}

const PAYMENT = 'b:fbn_fxholding2';
const BILL = 'q:fqs_fxenergy';

function answer(w: ReturnType<typeof world>, period?: string) {
  const query = new URLSearchParams({ administrationId: HOLD, limit: '200', ...(period ? { period } : {}) });
  return todoAnswer(
    w,
    query,
    TODAY,
    createFixtureDeadlines(w, NOW),
    undefined,
    seedSupplierCards(w.accounts, true),
  );
}

describe('the fixture world’s To do beside a VAT period', () => {
  it('keeps a payment in its own row where the period leaves its invoice out', () => {
    const w = world();
    const all = answer(w);
    expect(all.items.map((i) => i.key)).not.toContain(PAYMENT);
    expect(all.items.find((i) => i.key === BILL)?.paymentsHere).toBe(1);
    const q4 = answer(w, '2026-Q4');
    expect(q4.items.map((i) => i.key)).toContain(PAYMENT);
    expect(q4.items.map((i) => i.key)).not.toContain(BILL);
    const q3 = answer(w, '2026-Q3');
    expect(q3.items.map((i) => i.key)).not.toContain(PAYMENT);
    expect(q3.items.find((i) => i.key === BILL)?.paymentsHere).toBe(1);
  });

  it('counts that payment on the next return’s line', () => {
    const w = world();
    const line = answer(w).vatLines?.find((l) => l.administrationId === HOLD);
    expect(line?.period).toBe('2026-Q4');
    const rows = answer(w, '2026-Q4').items.length;
    expect((line?.documents ?? 0) + (line?.bankLines ?? 0) + (line?.others ?? 0)).toBe(rows);
  });

  it('sends no supplier cards and no documents from before the books', () => {
    const w = world();
    const old = w.dossiers.find(
      (d) => d.administrationId === HOLD && d.status === 'needs_review' && d.id !== 'fds_fxenergy',
    );
    if (!old) throw new Error('no document to date before the books');
    old.fields = { ...old.fields, issueDate: '2025-12-10' };
    const all = answer(w);
    expect(all.supplierCards?.length).toBeGreaterThan(0);
    expect(all.beforeStart?.map((g) => g.administrationId)).toEqual([HOLD]);
    const q4 = answer(w, '2026-Q4');
    expect(q4.supplierCards).toEqual([]);
    expect(q4.beforeStart).toBeUndefined();
  });
});
