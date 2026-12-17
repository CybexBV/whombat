/**
 * The accountant's findings in To do: each open finding of a business is one `look` row of kind `accountant`, keyed
 * `a:<business>:<finding>`, dated by its period or fiscal year, with the finding itself in the row. Only an app from
 * the accountant's documents' minor sees them; an older one never gets a row it can't show. To do's own filters keep
 * them out of a VAT period's review, a question's reason and a subset, while the counts stay over everything.
 */
import type { FinanceAccountantFinding } from '@whombat/core';
import { compareTodo, fiscalYearRange, type TodoPlace } from '@whombat/core/finance';
import { FINANCE_ACCOUNTANT_MINOR } from '@whombat/protocol/session';
import { and, eq, sql } from 'drizzle-orm';
import { financeAccountantFiles, financeAdministrations } from '../../db/schema/index';
import { accountantFindingsForAdmins } from './findings';
import type { Reader } from './rows';

export interface AccountantTodo {
  places: TodoPlace[];
  findings: ReadonlyMap<string, FinanceAccountantFinding>;
}

const NONE: AccountantTodo = { places: [], findings: new Map() };

/** Whether an app reads the accountant's rows: from their minor, and the assistant and internal calls (no minor). */
export const readsAccountantTodo = (minor: number | undefined) =>
  minor === undefined || minor >= FINANCE_ACCOUNTANT_MINOR;

/** The open findings of the businesses in scope as To do rows, with each row's finding by its key. */
export async function accountantTodo(
  db: Reader,
  burrowId: string,
  query: { administrationId?: string | undefined; staging?: boolean | undefined },
  protocolMinor: number | undefined,
  today: string,
): Promise<AccountantTodo> {
  // What waits for a business is files, not findings: a finding always has its business.
  if (!readsAccountantTodo(protocolMinor) || query.staging) return NONE;
  const admins = await db
    .select()
    .from(financeAdministrations)
    .where(
      and(
        eq(financeAdministrations.burrowId, burrowId),
        query.administrationId ? eq(financeAdministrations.id, query.administrationId) : undefined,
        sql`exists (select 1 from ${financeAccountantFiles} f
          where f.burrow_id = ${burrowId}
            and f.admin_id = ${financeAdministrations.id}
            and f.removed_at is null
            and f.private_at is null)`,
      ),
    );
  if (admins.length === 0) return NONE;
  const byAdmin = await accountantFindingsForAdmins(db, admins, { today, protocolMinor });
  const places: TodoPlace[] = [];
  const findings = new Map<string, FinanceAccountantFinding>();
  for (const admin of admins) {
    for (const f of byAdmin.get(admin.id) ?? []) {
      if (f.state !== 'open') continue;
      const key = `a:${admin.id}:${f.key}`;
      findings.set(key, f);
      places.push({
        key,
        group: 'look',
        kind: 'accountant',
        administrationId: admin.id,
        date:
          f.period?.from ??
          (f.fiscalYear !== null ? fiscalYearRange(f.fiscalYear, admin.fiscalYearStartMonth).from : null),
        questionId: null,
        dossierId: null,
        bankLineId: null,
        proposalId: null,
        differenceId: null,
        relatedDossierId: null,
      });
    }
  }
  return { places, findings };
}

/** To do's placed items with the accountant's rows among them, in the list's order. */
export function withAccountantPlaces<T extends { items: TodoPlace[] }>(
  placed: T,
  extra: readonly TodoPlace[],
): T {
  return extra.length === 0 ? placed : { ...placed, items: [...placed.items, ...extra].sort(compareTodo) };
}
