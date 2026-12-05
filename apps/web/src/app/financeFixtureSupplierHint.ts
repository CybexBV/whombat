/**
 * Fixture mode's purchases without a supplier's name (`whombat:fixture-finance-supplier-hint`), as the box shows them
 * (docs/architecture/finance.md, “Who it is from”): one its bank payment suggests, one its mail suggests, and one whose
 * name the payment filled in. Stand-in names and amounts only.
 */
import type { FinanceDossier, FinanceSupplierHint, FinanceWhoFrom } from '@whombat/core';
import { addMonths, monthOf } from '@whombat/core/finance';
import { addDossier, dayOf, HOLD, type World } from './financeFixtureWorld';

/** The switch for these documents in the seeded world: `localStorage['whombat:fixture-finance-supplier-hint']`. */
export const FINANCE_SUPPLIER_HINT_FIXTURE_KEY = 'whombat:fixture-finance-supplier-hint';

export function financeSupplierHintOn(option: boolean | undefined): boolean {
  if (option !== undefined) return option;
  try {
    return (
      typeof localStorage !== 'undefined' && localStorage.getItem(FINANCE_SUPPLIER_HINT_FIXTURE_KEY) === '1'
    );
  } catch {
    return false;
  }
}

const hintsOf = new WeakMap<World, Map<string, FinanceSupplierHint>>();

/** Adds the three documents and the box's suggestions for the two without a name. */
export function seedSupplierHintExtras(world: World, now: number) {
  const last = addMonths(monthOf(new Date(now).toISOString().slice(0, 10)), -1);
  const d = (n: number) => dayOf(last, n);
  const hints = new Map<string, FinanceSupplierHint>();
  const bill = { sup: null, gross: 6050, rate: '21', admin: HOLD, status: 'needs_review' as const };
  addDossier(world, { ...bill, key: 'logo_paid', no: '26100042', date: d(2), ask: 'check_fields' });
  hints.set('fds_fxlogo_paid', {
    name: 'Fibrelink B.V.',
    counterpartyId: null,
    from: 'payment',
    payment: { bankLineId: 'fbn_fxlogo_paid', day: d(9), amount: -6050, currency: 'EUR' },
    domain: null,
  });
  addDossier(world, { ...bill, key: 'logo_mail', no: '26100043', date: d(3), ask: 'check_fields' });
  hints.set('fds_fxlogo_mail', {
    name: 'Fibrelink',
    counterpartyId: null,
    from: 'mail',
    payment: null,
    domain: 'fibrelink.example',
  });
  addDossier(world, { ...bill, key: 'logo_ask', no: '26100044', date: d(4), ask: 'check_fields' });
  addDossier(world, { ...bill, key: 'logo_named', sup: 'Fibrelink B.V.', no: '26100041', date: d(1) });
  const named = world.dossiers.find((x) => x.id === 'fds_fxlogo_named');
  if (named)
    named.evidence['supplier.name'] = {
      source: 'payment',
      documentId: null,
      page: null,
      path: null,
      text: `Fibrelink B.V. · ${d(8)} · HOLDING/26100041`,
    };
  hintsOf.set(world, hints);
}

/** The box's suggestion for a purchase that still has no supplier's name, if it has one. */
export function fixtureSupplierHint(world: World, d: FinanceDossier): FinanceSupplierHint | null {
  if (d.fields.supplier.name || !['new', 'needs_review'].includes(d.status)) return null;
  return hintsOf.get(world)?.get(d.id) ?? null;
}

/** To do's `whoFrom` for one of these documents' “check the fields” question. */
export function fixtureWhoFrom(world: World, d: FinanceDossier): FinanceWhoFrom | null {
  if (!hintsOf.has(world) || d.fields.supplier.name || !d.id.startsWith('fds_fxlogo_')) return null;
  return { hint: fixtureSupplierHint(world, d), onlySupplier: true };
}
