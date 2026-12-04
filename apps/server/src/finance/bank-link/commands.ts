/**
 * The bank link's commands (docs/architecture/finance.md, “The bank link”). The owner links and unlinks; Finance's own
 * signer, which reads the link in the background, records where each account stands and stores the days it settled.
 * Those two only it runs (they are on its list in `../module.ts`).
 *
 * The credentials come in sealed (the route seals them under the link's id before it commits), so no command input, log
 * or event ever holds them. The route's quick checks (the pilot, one link per client ID) are made again here, under the
 * write lock, so a save that waited for the provider's token can't slip past a pilot switched off meanwhile or a
 * second save of the same integration. Events carry ids and counts only. A read the owner's new credentials overtook (the link's
 * `updatedAt` moved since it started) writes nothing: both reader commands check it under the link's lock.
 */
import {
  BankLinkProvider,
  FINANCE_BANK_LINKS_MAX,
  FinanceBankAccountId,
  FinanceBankLinkId,
  type FinanceDate,
} from '@whombat/core';
import { addDays } from '@whombat/core/finance';
import { and, eq, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import type { CommandDef } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAdministrations,
  financeBankAccounts,
  financeBankLinkAccounts,
  financeBankLinks,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { conflict, forbidden, notFound } from '../../lib/errors';
import { loadPrincipalRow } from '../../read/principals';
import { storeDocument } from '../archive';
import { applyBankChunk } from '../bank/camt';
import { fileEndsOn, linkMeetsFile } from '../bank/mixed-sources';
import { ownReference } from '../formats/camt053';
import { BankChunkWork } from '../imports/work';
import { financeCommand, financeError, publishFinanceChanged } from '../module';
import { financePrincipal } from '../principal';
import { openingOf, sameOpening } from './opening';
import { bankLinkPilot, financeBankLinkPilot } from './pilot';
import { bankLinkAad } from './provider';
import { LINK_WAITS } from './settle';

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
    // The route checked both before it asked the provider; under the lock they are checked again.
    if (!input.replace && !(await bankLinkPilot(tx, burrowId)))
      throw financeError('bank_link_pilot_off', 'Linking a bank isn’t open on this Whombat yet.');
    const custody = ctx.services.custody;
    const clientId = custody.open(bankLinkAad(input.linkId, 'client_id'), input.clientIdEnc);
    const others = await tx
      .select({ id: financeBankLinks.id, clientIdEnc: financeBankLinks.clientIdEnc })
      .from(financeBankLinks)
      .where(eq(financeBankLinks.burrowId, burrowId));
    const twice = others.some((o) => {
      if (o.id === input.linkId) return false;
      try {
        return custody.open(bankLinkAad(o.id, 'client_id'), o.clientIdEnc) === clientId;
      } catch {
        return false;
      }
    });
    if (twice) throw financeError('bank_link_twice', 'This Ponto integration is linked already.');
    let row: typeof financeBankLinks.$inferSelect | undefined;
    if (input.replace) {
      if (!(await lockLink(tx, burrowId, input.linkId))) throw notFound('Bank link');
      [row] = await tx
        .update(financeBankLinks)
        .set({ ...sealed, problem: null, problemSince: null, nextReadAt: null, updatedAt: ctx.now })
        .where(eq(financeBankLinks.id, input.linkId))
        .returning();
    } else {
      const links = await tx
        .select({ id: financeBankLinks.id })
        .from(financeBankLinks)
        .where(eq(financeBankLinks.burrowId, burrowId));
      if (links.length >= FINANCE_BANK_LINKS_MAX)
        throw conflict(`Finance keeps at most ${FINANCE_BANK_LINKS_MAX} bank links.`);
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

/**
 * Takes an account the provider no longer gives (`gone`) off a link: the owner closed it or took it out of the
 * integration, so nothing waits for its days any more. What the link brought in for it stays. Only a gone account: one
 * the provider still gives would come back at the next read.
 */
export const financeBankLinkAccountRemove = financeCommand({
  name: 'finance_bank_link_account_remove',
  schema: z.object({ linkId: FinanceBankLinkId, bankAccountId: FinanceBankAccountId }),
  async apply(tx, ctx, input, { ownerId }) {
    if (!(await lockLink(tx, ctx.burrow.id, input.linkId))) throw notFound('Bank link');
    const [bank] = await tx
      .select({
        iban: financeBankAccounts.iban,
        currency: financeBankAccounts.currency,
        adminId: financeBankAccounts.adminId,
      })
      .from(financeBankAccounts)
      .where(
        and(eq(financeBankAccounts.id, input.bankAccountId), eq(financeBankAccounts.burrowId, ctx.burrow.id)),
      );
    if (!bank) throw notFound('Bank account');
    const removed = await tx
      .delete(financeBankLinkAccounts)
      .where(
        and(
          eq(financeBankLinkAccounts.linkId, input.linkId),
          eq(financeBankLinkAccounts.iban, bank.iban),
          eq(financeBankLinkAccounts.currency, bank.currency),
          eq(financeBankLinkAccounts.behind, 'gone'),
        ),
      )
      .returning({ id: financeBankLinkAccounts.providerAccountId });
    if (removed.length === 0) throw notFound('Bank link account');
    await ctx.emit({
      type: 'finance.bank_link_account_removed',
      kind: 'System',
      text: null,
      where: null,
      payload: { linkId: input.linkId, bankAccountId: input.bankAccountId },
    });
    publishFinanceChanged(ctx, ownerId, bank.adminId, ['bank']);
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
  /** The provider's last successful fetch from the bank for it. */
  fetchedAt: z.string().datetime().nullable(),
  status: z.enum(['current', 'behind', 'waiting', 'not_in_books']),
  behind: z
    .enum(['balance', 'overlap', 'unreadable', 'consent', 'stale', 'unfinished', 'partial', 'too_many'])
    .nullable(),
  /** The last settled day read, when this read moved it (absent: as it was). */
  through: Day.nullable().optional(),
  /** Where the link starts for an account without a statement: the bank's balance proved `closing` at `day`'s end. */
  start: z.object({ day: Day, closing: z.number().int() }).optional(),
  /** Why this read waited for it, when it did: kept with the read's time for support. */
  wait: z.object({ reason: z.enum(LINK_WAITS), gapMinutes: z.number().int().optional() }).optional(),
});
export type BankLinkAccountState = z.infer<typeof AccountState>;

const Totals = z.object({
  statements: z.number().int().min(0),
  lines: z.number().int().min(0),
  balance: z.enum(['booked', 'with_pending']),
});

/**
 * Where a link and its accounts stand after a read: its problem (and since when), when it read and reads next, each
 * account the provider gave (absent when the read stopped before the accounts; only those it reached when it stopped
 * partway), and what the whole read stored. An
 * account the link brought days for that the provider no longer gives stays, behind (`gone`). Says so to the owner only
 * when something they see changed.
 */
export const financeBankLinkState = financeCommand({
  name: 'finance_bank_link_state',
  schema: z.object({
    linkId: FinanceBankLinkId,
    /** The link's credentials as the read used them: new ones since make this read's word stale, and it writes nothing. */
    basedOn: z.string().datetime(),
    problem: z.enum(['refused', 'can_pay', 'unavailable', 'failed']).nullable(),
    nextReadAt: z.string().datetime().nullable(),
    accounts: z.array(AccountState).max(50).optional(),
    /** The read stopped partway: `accounts` are those it reached, and the others keep where they stood. */
    partial: z.boolean().optional(),
    /** What the read stored over all its accounts and passes, when it stored anything. */
    stored: Totals.optional(),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    await requireFinanceSigner(tx, ctx.actor.id);
    const link = await lockLink(tx, ctx.burrow.id, input.linkId);
    if (!link) return { status: 'gone' as const, changed: false };
    if (link.updatedAt.toISOString() !== input.basedOn) return { status: 'stale' as const, changed: false };
    let changed = link.problem !== input.problem || input.stored !== undefined;
    await tx
      .update(financeBankLinks)
      .set({
        problem: input.problem,
        problemSince:
          input.problem === null
            ? null
            : link.problem === input.problem
              ? (link.problemSince ?? ctx.now)
              : ctx.now,
        lastReadAt: ctx.now,
        nextReadAt: input.nextReadAt ? new Date(input.nextReadAt) : null,
        ...(input.stored ? { lastStored: { at: ctx.now.toISOString(), ...input.stored } } : {}),
      })
      .where(eq(financeBankLinks.id, link.id));
    if (input.accounts) {
      const before = await tx
        .select()
        .from(financeBankLinkAccounts)
        .where(eq(financeBankLinkAccounts.linkId, link.id));
      const byId = new Map(before.map((a) => [a.providerAccountId, a]));
      const given = input.accounts.map((a) => a.providerAccountId);
      // An account whose days the link brought in stays when the provider stops giving it: its days stop there. A read
      // that stopped partway says nothing of the accounts it didn't reach.
      const missing = input.partial ? [] : before.filter((a) => !given.includes(a.providerAccountId));
      const kept = missing.filter((a) => a.status !== 'not_in_books' && a.through !== null);
      if (missing.length > 0) {
        const keptIds = kept.map((a) => a.providerAccountId);
        await tx
          .delete(financeBankLinkAccounts)
          .where(
            and(
              eq(financeBankLinkAccounts.linkId, link.id),
              notInArray(financeBankLinkAccounts.providerAccountId, [...given, ...keptIds]),
            ),
          );
      }
      for (const a of kept) {
        if (a.behind === 'gone') continue;
        changed = true;
        await tx
          .update(financeBankLinkAccounts)
          .set({
            status: 'behind',
            behind: 'gone',
            behindSince: a.status === 'behind' ? a.behindSince : ctx.now,
            updatedAt: ctx.now,
          })
          .where(
            and(
              eq(financeBankLinkAccounts.linkId, link.id),
              eq(financeBankLinkAccounts.providerAccountId, a.providerAccountId),
            ),
          );
      }
      if (missing.length > kept.length) changed = true;
      for (const a of input.accounts) {
        const was = byId.get(a.providerAccountId);
        const consentEndsAt = a.consentEndsAt ? new Date(a.consentEndsAt) : null;
        if (
          !was ||
          was.status !== a.status ||
          was.behind !== a.behind ||
          was.consentInvalid !== a.consentInvalid ||
          was.consentEndsAt?.getTime() !== consentEndsAt?.getTime() ||
          was.iban !== a.iban ||
          was.currency !== a.currency ||
          (a.start !== undefined && was.startDay !== a.start.day) ||
          // A quiet day moves the account's last day on without storing anything: the screens show it too.
          (a.through !== undefined && was.through !== a.through)
        )
          changed = true;
        const values = {
          iban: a.iban,
          name: a.name,
          subtype: a.subtype,
          currency: a.currency,
          consentEndsAt,
          consentInvalid: a.consentInvalid,
          fetchedAt: a.fetchedAt ? new Date(a.fetchedAt) : null,
          status: a.status,
          behind: a.status === 'behind' ? a.behind : null,
          // When it went behind, kept while it stays so: the owner is told only after a day.
          behindSince: a.status === 'behind' ? (was?.status === 'behind' ? was.behindSince : ctx.now) : null,
          ...(a.through !== undefined ? { through: a.through } : {}),
          ...(a.start ? { startDay: a.start.day, startClosing: a.start.closing } : {}),
          ...(a.wait ? { lastWait: { ...a.wait, at: ctx.now.toISOString() } } : {}),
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
          problem: input.problem,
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
 * original, and its statements and lines through the same chunk path a statement file takes, with all its guards (a day
 * another statement holds in a way that can't be told apart refuses it all). It writes no import: the Imports list is
 * the files the owner imported. Under the lock it checks again that the read is still the owner's (`stale`), that the
 * feed still opens where the reader weighed it from, after a statement whose lines are all in and that ends where it
 * ended then (`moved`), and that the
 * link's first day can't hold a line a statement file has on its last (`overlap`), and that the consent hasn't ended
 * by the box's clock as it is under the lock (`consent`); it then stores nothing.
 */
export const financeBankLinkStore = financeCommand({
  name: 'finance_bank_link_store',
  schema: z.object({
    linkId: FinanceBankLinkId,
    basedOn: z.string().datetime(),
    providerAccountId: z.string().min(1).max(80),
    administrationId: z.string().min(1).max(64),
    bankAccountId: z.string().min(1).max(64),
    document: Staged,
    work: BankChunkWork,
    /**
     * Where the feed opened when the reader weighed the days: the statement (or the link's start) they follow, the last
     * day it covers and whether whole, and the end time it was stored with.
     */
    after: z.object({
      kind: z.enum(['statement', 'start']),
      toDate: Day,
      whole: z.boolean(),
      toAt: z.string().datetime().nullable(),
      closing: z.number().int(),
      statementId: z.string().min(1).max(64).nullable(),
    }),
    /** The account is current through this day after it. */
    through: Day,
    /** When the bank's consent ends, on the box's clock, as the read knows it; absent or null when it gave no end. */
    stopAt: z.string().datetime().nullable().optional(),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    await requireFinanceSigner(tx, ctx.actor.id);
    const link = await lockLink(tx, ctx.burrow.id, input.linkId);
    if (!link) throw notFound('Bank link');
    if (link.updatedAt.toISOString() !== input.basedOn) return { status: 'stale' as const };
    // The read weighed the consent before it asked; the wait for the lock may have taken it past the end.
    if (input.stopAt && ctx.services.clock().getTime() >= Date.parse(input.stopAt))
      return { status: 'consent' as const };
    const [bank] = await tx
      .select({
        id: financeBankAccounts.id,
        adminId: financeBankAccounts.adminId,
      })
      .from(financeBankAccounts)
      .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeBankAccounts.adminId))
      .where(
        and(
          eq(financeBankAccounts.id, input.bankAccountId),
          eq(financeBankAccounts.burrowId, ctx.burrow.id),
          eq(financeBankAccounts.adminId, input.administrationId),
        ),
      )
      .for('update', { of: financeBankAccounts });
    if (!bank) throw notFound('Bank account');
    const [row] = await tx
      .select({
        startDay: financeBankLinkAccounts.startDay,
        startClosing: financeBankLinkAccounts.startClosing,
      })
      .from(financeBankLinkAccounts)
      .where(
        and(
          eq(financeBankLinkAccounts.linkId, link.id),
          eq(financeBankLinkAccounts.providerAccountId, input.providerAccountId),
        ),
      );
    const start =
      row?.startDay && row.startClosing !== null
        ? { day: row.startDay as FinanceDate, closing: row.startClosing }
        : null;
    const opening = await openingOf(tx, bank.id, start);
    const after = {
      ...input.after,
      toDate: input.after.toDate as FinanceDate,
      toAt: input.after.toAt === null ? null : Date.parse(input.after.toAt),
    };
    if (!sameOpening(opening, after) || opening === null || typeof opening === 'string')
      return { status: 'moved' as const };
    // The link's first day, when it is the day after a statement file's last, can't hold a line the file has there.
    const head = input.work.statements[0];
    if (
      after.kind === 'statement' &&
      head?.fromDate === addDays(after.toDate, 1) &&
      (await fileEndsOn(tx, bank.id, opening.named))
    ) {
      const firstDay = input.work.lines
        .filter((l) => l.statement === 0 && l.bookingDate === head.fromDate)
        .map((l) => ({
          day: l.bookingDate as FinanceDate,
          amount: l.amount,
          bankRef: ownReference(l.bankRef),
          counterpartyIban: l.counterpartyIban,
        }));
      if (await linkMeetsFile(tx, bank.id, [after.toDate, opening.named], firstDay))
        return { status: 'overlap' as const };
    }
    const { document } = await storeDocument(tx, ctx, input.document, {
      kind: 'import',
      ref: { bankLinkId: link.id, provider: link.provider },
    });
    const counts = await applyBankChunk(
      tx,
      ctx,
      { adminId: input.administrationId, documentId: document.id },
      input.work,
      'link',
    );
    const done = {
      statements: counts.statements ?? 0,
      bankLines: counts.bankLines ?? 0,
      bankLinesSkipped: counts.bankLinesSkipped ?? 0,
    };
    // Only how far it is in: where the account stands (and since when it is behind) is the read's to say at its end.
    await tx
      .update(financeBankLinkAccounts)
      .set({ through: input.through, updatedAt: ctx.now })
      .where(
        and(
          eq(financeBankLinkAccounts.linkId, link.id),
          eq(financeBankLinkAccounts.providerAccountId, input.providerAccountId),
        ),
      );
    await ctx.emit({
      type: 'finance.bank_link_stored',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        linkId: link.id,
        administrationId: input.administrationId,
        documentId: document.id,
        ...done,
      },
    });
    publishFinanceChanged(ctx, ownerId, input.administrationId, ['bank']);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
    return { status: 'ok' as const, ...done };
  },
});

export const FINANCE_BANK_LINK_COMMANDS: CommandDef[] = [
  financeBankLinkPilot,
  financeBankLinkSave,
  financeBankLinkRemove,
  financeBankLinkAccountRemove,
  financeBankLinkState,
  financeBankLinkStore,
] as CommandDef[];
