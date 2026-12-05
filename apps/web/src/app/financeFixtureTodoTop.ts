/**
 * The top of To do in fixture mode (Whombat finance.md, “To do and the overview”): each business's next VAT return with
 * what of To do books in its period, the filter to only that, and the setup list, by core's rules (`finance/setup.ts`)
 * over the fixture world, as the box reads them. The fixtures keep what the owner left out of the setup list.
 */
import type { FinanceSetupFact, FinanceTodoItem, FinanceTodoVatLine, PeriodKey } from '@whombat/core';
import {
  booksInPeriod,
  type DaySpan,
  nextVatReturn,
  periodRange,
  type SetupAccount,
  setupFacts,
  type TodoDatedPlace,
  vatLineCounts,
  vatReturnPeriods,
} from '@whombat/core/finance';
import type { FixtureBankLinks } from './financeFixtureBankLink';
import type { FixtureDeadlinesStore } from './financeFixtureDeadlines';
import type { World } from './financeFixtureWorld';

/** What the owner left out, by business and key: for good (null), or put off with *Later* until a day. */
export type FixtureSetupDismissals = Map<string, Map<string, string | null>>;

const placeOf = (i: FinanceTodoItem): TodoDatedPlace => ({
  kind: i.kind,
  administrationId: i.administrationId,
  date: i.date,
  dossierId: i.dossier?.id ?? null,
  bankLineId: i.bankLine?.id ?? null,
});

/**
 * The day each document books on: its draft's, else its invoice date (the fixtures ask no one when a thing arrived);
 * none for one dated before its business's first day, which books in no return.
 */
function dossierDays(world: World): Map<string, DaySpan | null> {
  const out = new Map<string, DaySpan | null>();
  for (const d of world.dossiers) {
    const start = world.admins.find((a) => a.id === d.administrationId)?.startDate;
    if (start && d.fields.issueDate && d.fields.issueDate < start) {
      out.set(d.id, null);
      continue;
    }
    const draft = d.proposalId ? world.proposals.find((p) => p.id === d.proposalId) : undefined;
    const day = draft?.entryDate ?? d.fields.issueDate;
    if (day) out.set(d.id, { from: day, to: day });
  }
  return out;
}

/** Each business's next return, as `nextVatReturn` picks it from its resolved deadlines. */
function nextReturns(world: World, only: string | null, today: string, deadlines?: FixtureDeadlinesStore) {
  return new Map(
    world.admins
      .filter((a) => !only || a.id === only)
      .map((a) => [
        a.id,
        nextVatReturn(deadlines?.resolvedFor(a.id, today)?.deadlines ?? [], new Set(), today),
      ]),
  );
}

/** Whether a placed item books in `period`, as the box filters To do (and folds a payment under its invoice). */
export function fixtureInPeriod(world: World, period: string): (place: TodoDatedPlace) => boolean {
  const days = dossierDays(world);
  return (place) => booksInPeriod(place, period as PeriodKey, days);
}

/** Whether an item books in the period the address asks for (`period`), as the box filters To do. */
export function fixtureNeeds(world: World, period: string | null): (i: FinanceTodoItem) => boolean {
  if (!period) return () => true;
  const inPeriod = fixtureInPeriod(world, period);
  return (i) => inPeriod(placeOf(i));
}

/**
 * The setup list and the next returns' lines, each line over what the filter to its period lists (`scopedIn`: To do's
 * items of the address's businesses, a payment under its invoice only where the period holds the invoice).
 */
export function fixtureTodoTop(
  world: World,
  scopedIn: (period: PeriodKey) => readonly FinanceTodoItem[],
  only: string | null,
  today: string,
  dismissed: FixtureSetupDismissals,
  deadlines?: FixtureDeadlinesStore,
  links?: FixtureBankLinks,
): { setup: FinanceSetupFact[]; vatLines: FinanceTodoVatLine[] } {
  const next = nextReturns(world, only, today, deadlines);
  // Accounts the bank link reads: its own rows say when they fall behind.
  const linked = new Set(
    (links?.links ?? []).flatMap((l) =>
      l.accounts.flatMap((acc) => (acc.bankAccountId ? [acc.bankAccountId] : [])),
    ),
  );
  const days = dossierDays(world);
  const vatLines = [...next].flatMap(([administrationId, ret]) =>
    ret
      ? [
          {
            administrationId,
            period: ret.period,
            due: ret.due,
            ...vatLineCounts(scopedIn(ret.period).map(placeOf), administrationId, ret.period, days),
          },
        ]
      : [],
  );
  const setup = world.admins
    .filter((a) => !only || a.id === only)
    .flatMap((a) => {
      const period = next.get(a.id)?.period ?? null;
      const range = period ? periodRange(period) : null;
      const accounts: SetupAccount[] = world.banks
        .filter((b) => b.administrationId === a.id)
        .map((b) => {
          const last = world.statements
            .filter((s) => s.bankAccountId === b.id)
            .map((s) => s.toDate)
            .sort()
            .at(-1);
          return {
            id: b.id,
            name: b.name,
            linked: linked.has(b.id),
            hasStatements: last !== undefined,
            stopsOn: range && last !== undefined && last < range.to ? last : null,
          };
        });
      const done = new Set(
        (deadlines?.resolvedFor(a.id, today)?.deadlines ?? []).flatMap((d) =>
          d.kind === 'vat' && d.doneAt !== null ? [d.period] : [],
        ),
      );
      const before = range ? range.from : today;
      const earlierReturns = vatReturnPeriods(a, today)
        .filter((p) => periodRange(p).to < before)
        .sort((x, y) => (periodRange(x).from < periodRange(y).from ? -1 : 1))
        .map((p) => ({ period: p, settled: done.has(p) }));
      const left = [...(dismissed.get(a.id) ?? new Map<string, string | null>())];
      return setupFacts(
        {
          administrationId: a.id,
          startDate: a.startDate,
          returnPeriod: period,
          accounts,
          hasOpening: world.entries.some((e) => e.administrationId === a.id && e.kind === 'opening'),
          earlierReturns,
          dismissed: new Set(left.flatMap(([key, until]) => (until === null ? [key] : []))),
          later: new Map(left.flatMap(([key, until]) => (until === null ? [] : [[key, until] as const]))),
        },
        today,
      );
    });
  return { setup, vatLines };
}
