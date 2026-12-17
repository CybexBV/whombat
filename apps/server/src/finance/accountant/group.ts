/**
 * Grouping a business's accountant's documents into filings (docs/architecture/finance.md, “The accountant's
 * documents”), inside a command after anything about them changed: each live file goes to the group its topic and
 * period name (`accountantGroupKey`), a receipt without a period to the filing whose reference it answers (or whose
 * receipt carries the same delivery mark), a VAT file whose period isn't one of the business's own waits loose
 * (`ambiguous_period`), and within a group one version of each filing is current while the others stay visible beside
 * it (`superseded`, `same_filing`). Groups left empty go.
 */
import { type AccountantFileProblem, type AccountantTopic, newId } from '@whombat/core';
import {
  accountantFiscalYear,
  accountantGroupKey,
  accountantVatPeriodKey,
  accountantVersions,
  fiscalYearOf,
  periodRange,
} from '@whombat/core/finance';
import { and, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAccountantFacts,
  financeAccountantFiles,
  financeAccountantGroups,
  financeAdministrations,
} from '../../db/schema/index';
import { vatCadence } from '../vat-filing/movement';
import { type AccountantFileRow, periodOfRow } from './rows';

/** What grouping sets on a file itself; the rest of a file's problems stay as they were. */
const GROUPING_PROBLEMS: ReadonlySet<string> = new Set(['ambiguous_period', 'superseded', 'same_filing']);

/** The files of a business that take part: in it, not removed, not made private. */
export function liveIn(adminId: string) {
  return and(
    eq(financeAccountantFiles.adminId, adminId),
    isNull(financeAccountantFiles.removedAt),
    isNull(financeAccountantFiles.privateAt),
  );
}

interface Planned {
  row: AccountantFileRow;
  key: string | null;
  topic: AccountantTopic;
  periodKey: string | null;
  fiscalYear: number | null;
  ambiguous: boolean;
}

const sameProblems = (a: readonly AccountantFileProblem[], b: readonly AccountantFileProblem[]) =>
  JSON.stringify(a) === JSON.stringify(b);

/** Groups the live files of one business again; returns how many files changed. */
export async function regroupAccountant(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  adminId: string,
): Promise<number> {
  const [admin] = await tx
    .select()
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, adminId), eq(financeAdministrations.burrowId, ctx.burrow.id)));
  if (!admin) return 0;
  const groups = await tx
    .select()
    .from(financeAccountantGroups)
    .where(eq(financeAccountantGroups.adminId, admin.id));
  // A file that left the business (moved, removed, made private) leaves its group first.
  if (groups.length > 0)
    await tx
      .update(financeAccountantFiles)
      .set({ groupId: null, supersededBy: null, updatedAt: ctx.now })
      .where(
        and(
          inArray(
            financeAccountantFiles.groupId,
            groups.map((g) => g.id),
          ),
          or(
            sql`${financeAccountantFiles.adminId} is distinct from ${admin.id}`,
            sql`${financeAccountantFiles.removedAt} is not null`,
            sql`${financeAccountantFiles.privateAt} is not null`,
          ),
        ),
      );
  const rows = await tx.select().from(financeAccountantFiles).where(liveIn(admin.id));
  const cadenceOn = await vatCadence(tx, admin);

  const planned: Planned[] = rows.map((row) => {
    const period = periodOfRow(row);
    const vat = row.topic === 'vat';
    const periodKey = vat && period ? accountantVatPeriodKey(period, cadenceOn) : null;
    const fiscalYear =
      vat && periodKey
        ? fiscalYearOf(periodRange(periodKey).from, admin.fiscalYearStartMonth)
        : accountantFiscalYear({ fiscalYear: row.fiscalYear, period }, admin.fiscalYearStartMonth);
    const reading = row.readState === 'reading' || row.readState === 'refused';
    const key = reading
      ? null
      : accountantGroupKey({ topic: row.topic, period, periodKey, fiscalYear, kind: row.kind });
    return {
      row,
      key,
      topic: row.topic,
      periodKey,
      fiscalYear,
      ambiguous: vat && period !== null && !periodKey && row.kind !== 'vat_correction',
    };
  });

  // A receipt or approval without a period of its own joins the filing whose reference it answers.
  const loose = planned.filter((p) => p.key === null && !p.ambiguous && p.row.readState !== 'reading');
  if (loose.length > 0) {
    const answers = await tx
      .select({ fileId: financeAccountantFacts.fileId, text: financeAccountantFacts.text })
      .from(financeAccountantFacts)
      .where(
        and(
          inArray(
            financeAccountantFacts.fileId,
            loose.map((p) => p.row.id),
          ),
          eq(financeAccountantFacts.key, 'submission.answers'),
        ),
      );
    const byReference = new Map(
      planned.flatMap((p) => (p.key && p.row.reference ? [[p.row.reference, p] as const] : [])),
    );
    const looseById = new Map(loose.map((p) => [p.row.id, p]));
    const join = (mine: Planned, owner: Planned) => {
      mine.key = owner.key;
      mine.topic = owner.topic;
      mine.periodKey = owner.periodKey;
      mine.fiscalYear = owner.fiscalYear;
    };
    for (const a of answers) {
      const owner = a.text ? byReference.get(a.text) : undefined;
      const mine = looseById.get(a.fileId);
      if (owner && mine) join(mine, owner);
    }
    // A later status of the same delivery (the gateway's status list) names only the delivery's own mark, which the
    // receipt that joined its filing carries too.
    const receiptByMark = new Map(
      planned.flatMap((p) =>
        p.key && p.row.kind === 'submission_receipt' && p.row.reference
          ? [[p.row.reference, p] as const]
          : [],
      ),
    );
    for (const mine of loose) {
      if (mine.key || mine.row.kind !== 'submission_receipt' || !mine.row.reference) continue;
      const owner = receiptByMark.get(mine.row.reference);
      if (owner) join(mine, owner);
    }
  }

  const byKey = new Map<string, Planned[]>();
  for (const p of planned) {
    if (!p.key) continue;
    let list = byKey.get(p.key);
    if (!list) {
      list = [];
      byKey.set(p.key, list);
    }
    list.push(p);
  }
  const existing = new Map(groups.map((g) => [g.groupKey, g]));
  const groupIdOf = new Map<string, string>();
  const outcomeOf = new Map<string, { supersededBy: string | null; problem: string | null }>();
  const groupsToInsert: (typeof financeAccountantGroups.$inferInsert)[] = [];
  const groupsToUpdate: {
    id: string;
    topic: AccountantTopic;
    periodFrom: string | null;
    periodTo: string | null;
    periodKey: string | null;
    fiscalYear: number | null;
    mainFileId: string | null;
  }[] = [];

  for (const [key, members] of byKey) {
    const topic = key.slice(0, key.indexOf(':')) as AccountantTopic;
    const { mainFileId, outcomes } = accountantVersions(
      topic,
      members.map((m) => ({
        id: m.row.id,
        kind: m.row.kind,
        role: m.row.role,
        readSource: m.row.readSource,
        reference: m.row.reference,
        stampedAt: m.row.stampedAt,
        addedAt: m.row.addedAt.toISOString(),
        madeCurrentAt: m.row.madeCurrentAt?.toISOString() ?? null,
      })),
    );
    for (const [id, o] of outcomes) outcomeOf.set(id, o);
    const lead = members.find((m) => m.row.id === mainFileId) ?? members[0];
    const period = lead ? periodOfRow(lead.row) : null;
    const values = {
      topic,
      periodFrom: lead?.periodKey ? periodRange(lead.periodKey).from : (period?.from ?? null),
      periodTo: lead?.periodKey ? periodRange(lead.periodKey).to : (period?.to ?? null),
      periodKey: lead?.periodKey ?? null,
      fiscalYear: lead?.fiscalYear ?? null,
      mainFileId,
    };
    const had = existing.get(key);
    if (had) {
      groupIdOf.set(key, had.id);
      if (
        had.topic !== values.topic ||
        had.periodFrom !== values.periodFrom ||
        had.periodTo !== values.periodTo ||
        had.periodKey !== values.periodKey ||
        had.fiscalYear !== values.fiscalYear ||
        had.mainFileId !== values.mainFileId
      ) {
        groupsToUpdate.push({ id: had.id, ...values });
      }
    } else {
      const id = newId('financeAccountantGroup');
      groupsToInsert.push({
        id,
        burrowId: ctx.burrow.id,
        adminId: admin.id,
        groupKey: key,
        createdAt: ctx.now,
        updatedAt: ctx.now,
        ...values,
      });
      groupIdOf.set(key, id);
    }
  }

  for (let i = 0; i < groupsToInsert.length; i += 500) {
    await tx.insert(financeAccountantGroups).values(groupsToInsert.slice(i, i + 500));
  }
  for (const g of groupsToUpdate) {
    await tx
      .update(financeAccountantGroups)
      .set({
        topic: g.topic,
        periodFrom: g.periodFrom,
        periodTo: g.periodTo,
        periodKey: g.periodKey,
        fiscalYear: g.fiscalYear,
        mainFileId: g.mainFileId,
        updatedAt: ctx.now,
      })
      .where(eq(financeAccountantGroups.id, g.id));
  }

  const fileUpdates: {
    id: string;
    groupId: string | null;
    topic: AccountantTopic;
    periodKey: string | null;
    fiscalYear: number | null;
    supersededBy: string | null;
    problems: AccountantFileProblem[];
  }[] = [];
  for (const p of planned) {
    const groupId = p.key ? (groupIdOf.get(p.key) ?? null) : null;
    const outcome = outcomeOf.get(p.row.id);
    const problems: AccountantFileProblem[] = [
      ...p.row.problems.filter((x) => !GROUPING_PROBLEMS.has(x.code)),
      ...(p.ambiguous ? [{ code: 'ambiguous_period' as const, at: null }] : []),
      ...(outcome?.problem ? [{ code: outcome.problem as 'superseded' | 'same_filing', at: null }] : []),
    ];
    const next = {
      groupId,
      topic: p.topic,
      periodKey: p.periodKey,
      fiscalYear: p.fiscalYear,
      supersededBy: outcome?.supersededBy ?? null,
      problems,
    };
    const same =
      p.row.groupId === next.groupId &&
      p.row.topic === next.topic &&
      p.row.periodKey === next.periodKey &&
      p.row.fiscalYear === next.fiscalYear &&
      p.row.supersededBy === next.supersededBy &&
      sameProblems(p.row.problems, problems);
    if (same) continue;
    fileUpdates.push({ id: p.row.id, ...next });
  }
  if (fileUpdates.length === 1) {
    const u = fileUpdates[0] as (typeof fileUpdates)[number];
    await tx
      .update(financeAccountantFiles)
      .set({
        groupId: u.groupId,
        topic: u.topic,
        periodKey: u.periodKey,
        fiscalYear: u.fiscalYear,
        supersededBy: u.supersededBy,
        problems: u.problems,
        version: sql`${financeAccountantFiles.version} + 1`,
        updatedAt: ctx.now,
      })
      .where(eq(financeAccountantFiles.id, u.id));
  } else if (fileUpdates.length > 1) {
    const nowIso = ctx.now.toISOString();
    for (let i = 0; i < fileUpdates.length; i += 500) {
      const slice = fileUpdates.slice(i, i + 500);
      const values = sql.join(
        slice.map(
          (u) =>
            sql`(${u.id}::text, ${u.groupId}::text, ${u.topic}::text, ${u.periodKey}::text, ${u.fiscalYear}::integer, ${u.supersededBy}::text, ${JSON.stringify(u.problems)}::jsonb)`,
        ),
        sql`, `,
      );
      await tx.execute(sql`
        update finance_accountant_files as f
        set
          group_id = v.group_id,
          topic = v.topic,
          period_key = v.period_key,
          fiscal_year = v.fiscal_year,
          superseded_by = v.superseded_by,
          problems = v.problems,
          version = f.version + 1,
          updated_at = ${nowIso}::timestamptz
        from (values ${values}) as v(id, group_id, topic, period_key, fiscal_year, superseded_by, problems)
        where f.id = v.id
      `);
    }
  }
  const changed = fileUpdates.length;
  const kept = [...groupIdOf.values()];
  await tx
    .delete(financeAccountantGroups)
    .where(
      and(
        eq(financeAccountantGroups.adminId, admin.id),
        ...(kept.length > 0 ? [notInArray(financeAccountantGroups.id, kept)] : []),
      ),
    );
  return changed;
}
