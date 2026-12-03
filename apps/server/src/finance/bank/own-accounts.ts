/**
 * A business's own bank accounts and lines that name another of them (docs/architecture/finance.md):
 *
 * - `ownBankAccounts` reads every bank account of the asked businesses in one query, with whether each account has
 *   any imported statement (an account without statements can still have its IBAN corrected in Settings).
 * - `otherOwnAccount` / `isOwnAccountLine` tell whether a bank line's counterparty IBAN names another bank account of
 *   the same business. Such lines are never matched to invoices, asked `paid_by_other`, or shown beside unbooked
 *   documents.
 * - `financeCloseOwnAccountQuestions` (run by Finance's signer once at startup, when Finance is switched on, and
 *   whenever a bank account is added or its IBAN changed) withdraws any open `paid_by_other` question on such lines,
 *   notifying the business that holds each question and the Inbox.
 */
import { FinanceAdministrationId } from '@whombat/core';
import { normalizeIban } from '@whombat/core/finance';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../../db/client';
import {
  financeBankAccounts,
  financeBankLines,
  financeBankStatements,
  financeModule,
  financeQuestions,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import type { Services } from '../../services';
import { closeQuestions } from '../documents/questions';
import { financeCommand, publishFinanceChanged } from '../module';
import { financeSigner } from '../principal';

type Reader = Db | Tx;

/** One of a business's own bank accounts in Finance, with whether any statement has been imported for it. */
export interface OwnBankAccount {
  id: string;
  administrationId: string;
  /** Normalized IBAN (upper case, no spaces). */
  iban: string;
  name: string;
  accountId: string;
  /** True once at least one statement was imported for this account (Settings can no longer change its IBAN). */
  hasStatements: boolean;
}

/**
 * Batched read of each administration's own bank accounts in Finance (one query per call, never per line), including
 * whether each account has imported statements.
 */
export async function ownBankAccounts(
  db: Reader,
  adminIds: readonly string[],
): Promise<Map<string, OwnBankAccount[]>> {
  const unique = [...new Set(adminIds)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({
      id: financeBankAccounts.id,
      adminId: financeBankAccounts.adminId,
      iban: financeBankAccounts.iban,
      name: financeBankAccounts.name,
      accountId: financeBankAccounts.accountId,
      // Qualify `finance_bank_accounts.id` explicitly: Drizzle strips the table qualifier in single-table SELECT
      // expressions, which would otherwise bind `id` to `finance_bank_statements` (`s.id`).
      hasStatements: sql<boolean>`exists (select 1 from ${financeBankStatements} s where s.bank_account_id = finance_bank_accounts.id)`,
    })
    .from(financeBankAccounts)
    .where(inArray(financeBankAccounts.adminId, unique));
  const out = new Map<string, OwnBankAccount[]>();
  for (const row of rows) {
    const iban = normalizeIban(row.iban);
    if (!iban) continue;
    const list = out.get(row.adminId) ?? [];
    list.push({
      id: row.id,
      administrationId: row.adminId,
      iban,
      name: row.name,
      accountId: row.accountId,
      hasStatements: Boolean(row.hasStatements),
    });
    out.set(row.adminId, list);
  }
  return out;
}

type OwnAccountLineLike = {
  adminId?: string;
  administrationId?: string;
  bankAccountId: string;
  counterpartyIban: string | null;
};

/**
 * The other bank account of the same business that `line`'s counterparty IBAN names, or null when `line` doesn't name
 * another of the business's own accounts. Accepts either the full `Map<adminId, OwnBankAccount[]>` from
 * `ownBankAccounts` or a single business's account list.
 */
export function otherOwnAccount(
  line: OwnAccountLineLike,
  accounts: ReadonlyMap<string, readonly OwnBankAccount[]> | readonly OwnBankAccount[],
): OwnBankAccount | null {
  const lineIban = normalizeIban(line.counterpartyIban);
  if (!lineIban) return null;
  const adminId = line.administrationId ?? line.adminId;
  const list = Array.isArray(accounts)
    ? accounts
    : adminId
      ? (accounts as ReadonlyMap<string, readonly OwnBankAccount[]>).get(adminId)
      : undefined;
  if (!list || list.length < 2) return null;
  return list.find((a) => a.id !== line.bankAccountId && a.iban === lineIban) ?? null;
}

/** Whether `line` names another of the business's own bank accounts in Finance. */
export function isOwnAccountLine(
  line: OwnAccountLineLike,
  accounts: ReadonlyMap<string, readonly OwnBankAccount[]> | readonly OwnBankAccount[],
): boolean {
  return otherOwnAccount(line, accounts) !== null;
}

/** Map from bank account id to normalized IBAN for one business, for core's `relatedInvoice` / `relatedPayment`. */
export function ownAccountIbansMap(
  accounts: ReadonlyMap<string, readonly OwnBankAccount[]> | readonly OwnBankAccount[],
  adminId?: string,
): Map<string, string> {
  const list = Array.isArray(accounts)
    ? accounts
    : adminId
      ? (accounts as ReadonlyMap<string, readonly OwnBankAccount[]>).get(adminId)
      : undefined;
  return new Map((list ?? []).map((a) => [a.id, a.iban]));
}

/**
 * Closes open `paid_by_other` questions whose bank line names another of its own business's bank accounts, marking
 * them withdrawn with their own answer (`{ bankLine: 'own_account' }`). Runs through Finance's signer once at
 * startup, when Finance is switched on, and whenever a bank account is added or its IBAN changed.
 */
export const financeCloseOwnAccountQuestions = financeCommand({
  name: 'finance_close_own_account_questions',
  schema: z.object({ administrationId: FinanceAdministrationId.optional() }),
  async apply(tx, ctx, input, { ownerId }) {
    const multiAdmins = await tx
      .select({ adminId: financeBankAccounts.adminId })
      .from(financeBankAccounts)
      .where(
        and(
          eq(financeBankAccounts.burrowId, ctx.burrow.id),
          ...(input.administrationId ? [eq(financeBankAccounts.adminId, input.administrationId)] : []),
        ),
      )
      .groupBy(financeBankAccounts.adminId)
      .having(sql`count(*) >= 2`);
    const adminIds = multiAdmins.map((r) => r.adminId);
    if (adminIds.length === 0) return { closed: 0 };

    const accountsByAdmin = await ownBankAccounts(tx, adminIds);
    const open = await tx
      .select({
        question: financeQuestions,
        lineAdminId: financeBankLines.adminId,
        lineBankAccountId: financeBankLines.bankAccountId,
        lineCounterpartyIban: financeBankLines.counterpartyIban,
      })
      .from(financeQuestions)
      .innerJoin(financeBankLines, eq(financeBankLines.id, financeQuestions.bankLineId))
      .where(
        and(
          eq(financeQuestions.burrowId, ctx.burrow.id),
          eq(financeQuestions.reason, 'paid_by_other'),
          eq(financeQuestions.status, 'open'),
          inArray(financeBankLines.adminId, adminIds),
          isNotNull(financeBankLines.counterpartyIban),
        ),
      );
    const toClose = open
      .filter((row) =>
        isOwnAccountLine(
          {
            adminId: row.lineAdminId,
            bankAccountId: row.lineBankAccountId,
            counterpartyIban: row.lineCounterpartyIban,
          },
          accountsByAdmin,
        ),
      )
      .map((row) => row.question);
    if (toClose.length === 0) return { closed: 0 };

    const closed = await closeQuestions(tx, ctx, toClose, {
      by: null,
      answer: { bankLine: 'own_account' },
    });
    const touchedAdmins = [...new Set(closed.flatMap((q) => (q.adminId ? [q.adminId] : [])))];
    for (const adminId of touchedAdmins) publishFinanceChanged(ctx, ownerId, adminId, ['questions']);
    if (closed.length > 0) publishHomeChanged(ctx, [ownerId], ['needsYou']);
    return { closed: closed.length };
  },
});

/**
 * Finds enabled boxes (or just `burrowId`) that have at least one open `paid_by_other` question on a bank line of a
 * business with 2+ bank accounts, so boxes with nothing to close commit nothing.
 */
async function boxesWithCandidateQuestions(
  db: Db,
  burrowId?: string,
  administrationId?: string,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ burrowId: financeQuestions.burrowId })
    .from(financeQuestions)
    .innerJoin(financeModule, eq(financeModule.burrowId, financeQuestions.burrowId))
    .innerJoin(financeBankLines, eq(financeBankLines.id, financeQuestions.bankLineId))
    .where(
      and(
        eq(financeModule.enabled, true),
        ...(burrowId ? [eq(financeQuestions.burrowId, burrowId)] : []),
        ...(administrationId ? [eq(financeBankLines.adminId, administrationId)] : []),
        eq(financeQuestions.reason, 'paid_by_other'),
        eq(financeQuestions.status, 'open'),
        isNotNull(financeBankLines.counterpartyIban),
        sql`(select count(*) from ${financeBankAccounts} ba where ba.admin_id = ${financeBankLines.adminId}) >= 2`,
      ),
    );
  return rows.map((r) => r.burrowId);
}

/** Runs `finance_close_own_account_questions` immediately for one box through Finance's signer when needed. */
export async function closeOwnAccountQuestionsNow(
  services: Services,
  burrowId: string,
  administrationId?: string,
): Promise<number> {
  const boxes = await boxesWithCandidateQuestions(services.db, burrowId, administrationId);
  if (boxes.length === 0) return 0;
  const signer = await financeSigner(services, burrowId);
  const out = await services.pipeline.commit(
    financeCloseOwnAccountQuestions,
    administrationId ? { administrationId } : {},
    { burrowId, actorId: signer },
  );
  return out.status === 'ok' ? out.result.closed : 0;
}

/**
 * Schedules the one-time closing of open `paid_by_other` questions on own-account lines for every enabled box that
 * has candidate questions (or `burrowId` alone), on each box's serial Finance hand-off lane.
 */
export async function closeOwnAccountQuestions(
  services: Services,
  burrowId?: string,
  administrationId?: string,
): Promise<number> {
  const boxes = await boxesWithCandidateQuestions(services.db, burrowId, administrationId);
  for (const box of boxes) {
    services.background.serial(`finance-hook:${box}`, 'finance own-account questions', async () => {
      await closeOwnAccountQuestionsNow(services, box, administrationId);
    });
  }
  return boxes.length;
}
