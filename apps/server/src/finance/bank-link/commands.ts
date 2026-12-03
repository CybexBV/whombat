/**
 * The bank link's commands (docs/architecture/finance.md, “The bank link”). The owner links and unlinks; Finance's own
 * signer, which reads the link in the background, records where each account stands and stores the days it settled.
 * Those two only it runs (they are on its list in `../module.ts`).
 *
 * The credentials come in sealed (the route seals them under the link's id before it commits), so no command input, log
 * or event ever holds them. Events carry ids and counts only.
 */
import { BankLinkProvider, FINANCE_BANK_LINKS_MAX, FinanceBankLinkId, newId } from '@whombat/core';
import { and, eq, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import type { CommandDef } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAdministrations,
  financeBankAccounts,
  financeBankLinkAccounts,
  financeBankLinks,
  financeImports,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { forbidden, notFound } from '../../lib/errors';
import { loadPrincipalRow } from '../../read/principals';
import { storeDocument } from '../archive';
import { applyBankChunk } from '../bank/camt';
import { BankChunkWork } from '../imports/work';
import { financeCommand, financeError, publishFinanceChanged } from '../module';
import { financePrincipal } from '../principal';

/** The kind of the import a stored pass makes: not a file the owner imported, so the Imports list leaves it out. */
export const BANK_LINK_IMPORT = 'bank_link';

const Sealed = z.string().min(1).max(4096);

const Staged = z.object({
  staged: z.object({
    token: z.string().regex(/^[0-9a-f-]{36}$/),
    size: z.number().int().positive(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  mediaType: z.string().min(1).max(100),
  name: z.string().min(1).max(255),
});

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Refuses anyone but Finance's own signer: what the background reader records. */
async function requireFinanceSigner(tx: Tx, actorId: string): Promise<void> {
  if (!financePrincipal.is(await loadPrincipalRow(tx, actorId)))
    throw forbidden('Only Finance’s bank link reader writes this.');
}

async function lockLink(tx: Tx, burrowId: string, linkId: string) {
  const [row] = await tx
    .select()
    .from(financeBankLinks)
    .where(and(eq(financeBankLinks.id, linkId), eq(financeBankLinks.burrowId, burrowId)))
    .for('update');
  return row ?? null;
}

export const financeBankLinkSave = financeCommand({
  name: 'finance_bank_link_save',
  schema: z.object({
    linkId: FinanceBankLinkId,
    provider: BankLinkProvider,
    clientIdEnc: Sealed,
    clientSecretEnc: Sealed,
    clientIdEnd: z.string().max(8),
    /** New credentials for a link there already, rather than a new link. */
    replace: z.boolean(),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const burrowId = ctx.burrow.id;
    const sealed = {
      clientIdEnc: input.clientIdEnc,
      clientSecretEnc: input.clientSecretEnc,
      clientIdEnd: input.clientIdEnd,
    };
    let row: typeof financeBankLinks.$inferSelect | undefined;
    if (input.replace) {
      if (!(await lockLink(tx, burrowId, input.linkId))) throw notFound('Bank link');
      [row] = await tx
        .update(financeBankLinks)
        .set({ ...sealed, problem: null, nextReadAt: null, updatedAt: ctx.now })
        .where(eq(financeBankLinks.id, input.linkId))
        .returning();
    } else {
      const links = await tx
        .select({ id: financeBankLinks.id })
        .from(financeBankLinks)
        .where(eq(financeBankLinks.burrowId, burrowId));
      if (links.length >= FINANCE_BANK_LINKS_MAX)
        throw financeError('bank_link_refused', 'This box has as many bank links as it keeps.');
      [row] = await tx
        .insert(financeBankLinks)
        .values({
          id: input.linkId,
          burrowId,
          provider: input.provider,
          ...sealed,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        })
        .returning();
    }
    if (!row) throw new Error('bank link not stored');
    await ctx.emit({
      type: 'finance.bank_link_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: { linkId: row.id, provider: row.provider, replaced: input.replace },
    });
    publishFinanceChanged(ctx, ownerId, null, ['bank']);
    return row;
  },
});

export const financeBankLinkRemove = financeCommand({
  name: 'finance_bank_link_remove',
  schema: z.object({ linkId: FinanceBankLinkId }),
  async apply(tx, ctx, input, { ownerId }) {
    if (!(await lockLink(tx, ctx.burrow.id, input.linkId))) throw notFound('Bank link');
    // Its accounts go with it; the statements it brought in stay, with their files.
    await tx.delete(financeBankLinks).where(eq(financeBankLinks.id, input.linkId));
    await ctx.emit({
      type: 'finance.bank_link_removed',
      kind: 'System',
      text: null,
      where: null,
      payload: { linkId: input.linkId },
    });
    publishFinanceChanged(ctx, ownerId, null, ['bank']);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
    return { ok: true as const };
  },
});

const AccountState = z.object({
  providerAccountId: z.string().min(1).max(80),
  iban: z.string().max(40).nullable(),
  name: z.string().max(120),
  subtype: z.string().max(40).nullable(),
  currency: z.string().max(3).nullable(),
  consentEndsAt: z.string().datetime().nullable(),
  consentInvalid: z.boolean(),
  status: z.enum(['current', 'behind', 'waiting', 'not_in_books']),
  behind: z.enum(['balance', 'overlap', 'unreadable', 'consent']).nullable(),
  /** The last settled day read, when this read moved it (absent: as it was). */
  through: Day.nullable().optional(),
});
export type BankLinkAccountState = z.infer<typeof AccountState>;

/**
 * Where a link and its accounts stand after a read: its problem, when it read and reads next, and each account the
 * provider gave (absent when the read stopped before the accounts). Says so to the owner only when something they see
 * changed.
 */
export const financeBankLinkState = financeCommand({
  name: 'finance_bank_link_state',
  schema: z.object({
    linkId: FinanceBankLinkId,
    /** The link's credentials as the read used them: new ones since make this read's word about them stale. */
    basedOn: z.string().datetime(),
    problem: z.enum(['refused', 'can_pay', 'unavailable']).nullable(),
    nextReadAt: z.string().datetime().nullable(),
    accounts: z.array(AccountState).max(50).optional(),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    await requireFinanceSigner(tx, ctx.actor.id);
    const link = await lockLink(tx, ctx.burrow.id, input.linkId);
    if (!link) return { status: 'gone' as const };
    const fresh = link.updatedAt.toISOString() === input.basedOn;
    let changed = fresh && link.problem !== input.problem;
    await tx
      .update(financeBankLinks)
      .set({
        ...(fresh ? { problem: input.problem } : {}),
        lastReadAt: ctx.now,
        nextReadAt: input.nextReadAt ? new Date(input.nextReadAt) : null,
      })
      .where(eq(financeBankLinks.id, link.id));
    if (input.accounts) {
      const before = await tx
        .select()
        .from(financeBankLinkAccounts)
        .where(eq(financeBankLinkAccounts.linkId, link.id));
      const byId = new Map(before.map((a) => [a.providerAccountId, a]));
      const given = input.accounts.map((a) => a.providerAccountId);
      if (before.some((a) => !given.includes(a.providerAccountId))) changed = true;
      await tx
        .delete(financeBankLinkAccounts)
        .where(
          and(
            eq(financeBankLinkAccounts.linkId, link.id),
            ...(given.length > 0 ? [notInArray(financeBankLinkAccounts.providerAccountId, given)] : []),
          ),
        );
      for (const a of input.accounts) {
        const was = byId.get(a.providerAccountId);
        const consentEndsAt = a.consentEndsAt ? new Date(a.consentEndsAt) : null;
        if (
          !was ||
          was.status !== a.status ||
          was.behind !== a.behind ||
          was.consentInvalid !== a.consentInvalid ||
          was.consentEndsAt?.getTime() !== consentEndsAt?.getTime() ||
          was.iban !== a.iban
        )
          changed = true;
        const values = {
          iban: a.iban,
          name: a.name,
          subtype: a.subtype,
          currency: a.currency,
          consentEndsAt,
          consentInvalid: a.consentInvalid,
          status: a.status,
          behind: a.status === 'behind' ? a.behind : null,
          // When it went behind, kept while it stays so: the owner is told only after a day.
          behindSince: a.status === 'behind' ? (was?.status === 'behind' ? was.behindSince : ctx.now) : null,
          ...(a.through !== undefined ? { through: a.through } : {}),
          lastReadAt: ctx.now,
          updatedAt: ctx.now,
        };
        await tx
          .insert(financeBankLinkAccounts)
          .values({
            linkId: link.id,
            burrowId: ctx.burrow.id,
            providerAccountId: a.providerAccountId,
            ...values,
            createdAt: ctx.now,
          })
          .onConflictDoUpdate({
            target: [financeBankLinkAccounts.linkId, financeBankLinkAccounts.providerAccountId],
            set: values,
          });
      }
    }
    if (changed) {
      const accounts = input.accounts ?? [];
      await ctx.emit({
        type: 'finance.bank_link_state',
        kind: 'System',
        text: null,
        where: null,
        payload: {
          linkId: link.id,
          problem: fresh ? input.problem : link.problem,
          accounts: accounts.length,
          behind: accounts.filter((a) => a.status === 'behind').length,
        },
      });
      publishFinanceChanged(ctx, ownerId, null, ['bank']);
      publishHomeChanged(ctx, [ownerId], ['needsYou']);
    }
    return { status: 'ok' as const, changed };
  },
});

/**
 * Stores one account's settled days, as the reader read and checked them: the archived answer as the statements'
 * original, an import that is done at once, and its statements and lines through the same chunk path a statement file
 * takes, with all its guards (a day another statement holds in a way that can't be told apart refuses it all).
 */
export const financeBankLinkStore = financeCommand({
  name: 'finance_bank_link_store',
  schema: z.object({
    linkId: FinanceBankLinkId,
    providerAccountId: z.string().min(1).max(80),
    administrationId: z.string().min(1).max(64),
    bankAccountId: z.string().min(1).max(64),
    document: Staged,
    work: BankChunkWork,
    /** The account is current through this day after it. */
    through: Day,
    balance: z.enum(['booked', 'with_pending']),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    await requireFinanceSigner(tx, ctx.actor.id);
    const link = await lockLink(tx, ctx.burrow.id, input.linkId);
    if (!link) throw notFound('Bank link');
    const [bank] = await tx
      .select({ adminId: financeBankAccounts.adminId })
      .from(financeBankAccounts)
      .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeBankAccounts.adminId))
      .where(
        and(
          eq(financeBankAccounts.id, input.bankAccountId),
          eq(financeBankAccounts.burrowId, ctx.burrow.id),
          eq(financeBankAccounts.adminId, input.administrationId),
        ),
      );
    if (!bank) throw notFound('Bank account');
    const { document } = await storeDocument(tx, ctx, input.document, {
      kind: 'import',
      ref: { bankLinkId: link.id, provider: link.provider },
    });
    const [imp] = await tx
      .insert(financeImports)
      .values({
        id: newId('financeImport'),
        burrowId: ctx.burrow.id,
        adminId: input.administrationId,
        kind: BANK_LINK_IMPORT,
        documentId: document.id,
        target: 'books',
        status: 'done',
        progress: { done: input.work.lines.length, total: input.work.lines.length },
        createdBy: ctx.actor.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
        finishedAt: ctx.now,
      })
      .returning();
    if (!imp) throw new Error('bank link import not stored');
    const counts = await applyBankChunk(tx, ctx, imp, input.work);
    const done = {
      statements: counts.statements ?? 0,
      bankLines: counts.bankLines ?? 0,
      bankLinesSkipped: counts.bankLinesSkipped ?? 0,
    };
    await tx.update(financeImports).set({ summary: done }).where(eq(financeImports.id, imp.id));
    await tx
      .update(financeBankLinkAccounts)
      .set({
        through: input.through,
        status: 'current',
        behind: null,
        behindSince: null,
        updatedAt: ctx.now,
      })
      .where(
        and(
          eq(financeBankLinkAccounts.linkId, link.id),
          eq(financeBankLinkAccounts.providerAccountId, input.providerAccountId),
        ),
      );
    await tx
      .update(financeBankLinks)
      .set({
        lastStored: {
          at: ctx.now.toISOString(),
          statements: done.statements,
          lines: done.bankLines,
          balance: input.balance,
        },
      })
      .where(eq(financeBankLinks.id, link.id));
    await ctx.emit({
      type: 'finance.bank_link_stored',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        linkId: link.id,
        administrationId: input.administrationId,
        importId: imp.id,
        documentId: document.id,
        ...done,
      },
    });
    publishFinanceChanged(ctx, ownerId, input.administrationId, ['bank']);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
    return done;
  },
});

export const FINANCE_BANK_LINK_COMMANDS: CommandDef[] = [
  financeBankLinkSave,
  financeBankLinkRemove,
  financeBankLinkState,
  financeBankLinkStore,
] as CommandDef[];
