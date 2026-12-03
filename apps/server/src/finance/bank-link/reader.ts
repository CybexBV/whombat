/**
 * The bank link's reader (docs/architecture/finance.md, “The bank link”): in the background, as Finance's own signer,
 * it reads what the owner's provider holds a while after each of Ponto's fetches from the bank, once when a link is
 * made, and whenever the owner asks; never does it ask the bank for new lines. For each account that is one of the
 * businesses' bank accounts it stores the days that are settled (`settle.ts`) through the same import path as a
 * statement file, its preview's guards first, then the chunk's under the lock; and it records where each account stands.
 *
 * A box that was off reads what it missed at its next read: the days settle from the last statement in the books, a
 * chunk's worth per pass, as many passes as it takes. Past a consent's end Ponto stops fetching, so the days stop at
 * its last fetch and the account waits for the owner to renew the consent on Ponto's site.
 */
import type { FinanceDate } from '@whombat/core';
import { addDays } from '@whombat/core/finance';
import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  financeAdministrations,
  financeBankAccounts,
  financeBankLinks,
  financeBankStatements,
  financeModule,
} from '../../db/schema/index';
import { ApiError } from '../../lib/errors';
import type { Services } from '../../services';
import { financeArchive } from '../archive';
import { camtChunks, previewStatements, statementFiles } from '../bank/camt';
import { lastOf, rowBounds } from '../bank/order';
import type { CamtFile } from '../formats/camt053';
import { BANK_CHUNK_LINES } from '../imports/work';
import { loggedError } from '../log';
import { financeSigner } from '../principal';
import { type BankLinkAccountState, financeBankLinkState, financeBankLinkStore } from './commands';
import { BANK_LINK_FILE, bankLinkFile, bankLinkFileName } from './envelope';
import { BankLinkError } from './ponto';
import type { PontoAccount } from './ponto-read';
import { type BankLinkReader, openCredentials, openReader } from './provider';
import { consentAt, RETRY_AFTER_MS, readDue, readSlots, settledThrough } from './schedule';
import { settle } from './settle';

/** How often the reader looks whether a link is due. */
const TICK_MS = 10 * 60_000;
/** The most passes one account gets in a read (a chunk's worth of days each). */
const PASSES_MAX = 20;
/** Problems of an import preview that mean the days overlap a statement the books hold already. */
const OVERLAP = new Set(['duplicate', 'unclear_repeat']);

type LinkRow = typeof financeBankLinks.$inferSelect;
type Behind = NonNullable<BankLinkAccountState['behind']>;
type Outcome = Pick<BankLinkAccountState, 'status' | 'behind' | 'through'>;

/** What one read of a link did: for tests and the log. */
export interface LinkReadResult {
  problem: LinkRow['problem'];
  accounts: number;
  statements: number;
  lines: number;
}

const later = (a: FinanceDate | null, b: FinanceDate | null) =>
  a === null ? b : b === null || a > b ? a : b;

function isFinanceOff(err: unknown): boolean {
  return (
    err instanceof ApiError && (err.extra.details as { code?: string } | undefined)?.code === 'finance_off'
  );
}

/** Ponto's word for a consent the bank no longer honours (its last fetch failed on the authorization). */
const consentRefused = (a: PontoAccount) =>
  a.sync.status === 'error' && a.sync.errors.some((e) => /^authorization/i.test(e));

export class FinanceBankLinkReader {
  private started = false;
  private readonly inFlight = new Set<string>();
  private readonly again = new Set<string>();

  constructor(private readonly services: Services) {}

  /** Looks for links that are due every few minutes from now on, and once now. */
  start(): () => void {
    if (this.started) return () => {};
    this.started = true;
    const stop = this.services.housekeeping.add('finance bank link', TICK_MS, () => this.pollOnce(), {
      first: 'tick',
    });
    return () => {
      stop();
      this.started = false;
    };
  }

  /** Reads a link soon, without waiting: after the owner linked it or asked for a read. */
  nudge(linkId: string): void {
    if (!this.started) return;
    this.services.background.run('finance bank link', () => this.readLink(linkId).then(() => undefined));
  }

  /** Reads every link that is due, on every box with Finance on. Returns how many it read. */
  async pollOnce(now = this.services.clock()): Promise<number> {
    if (this.services.schemaAccess === 'read-only') return 0;
    const rows = await this.services.db
      .select({
        id: financeBankLinks.id,
        lastReadAt: financeBankLinks.lastReadAt,
        problem: financeBankLinks.problem,
      })
      .from(financeBankLinks)
      .innerJoin(financeModule, eq(financeModule.burrowId, financeBankLinks.burrowId))
      .where(eq(financeModule.enabled, true));
    const due = rows.filter((r) =>
      r.problem === 'unavailable' && r.lastReadAt
        ? now.getTime() - r.lastReadAt.getTime() >= RETRY_AFTER_MS
        : readDue(now, r.id, r.lastReadAt),
    );
    const results = await Promise.allSettled(due.map((r) => this.readLink(r.id, now)));
    for (const [i, r] of results.entries())
      if (r.status === 'rejected')
        this.services.log.warn(
          { linkId: due[i]?.id, err: loggedError(r.reason) },
          'finance bank link: a read failed',
        );
    return due.length;
  }

  /** Reads one link, one read at a time per link. */
  async readLink(linkId: string, now = this.services.clock()): Promise<LinkReadResult | null> {
    if (this.inFlight.has(linkId)) {
      this.again.add(linkId);
      return null;
    }
    this.inFlight.add(linkId);
    try {
      const [found] = await this.services.db
        .select({ link: financeBankLinks, enabled: financeModule.enabled })
        .from(financeBankLinks)
        .innerJoin(financeModule, eq(financeModule.burrowId, financeBankLinks.burrowId))
        .where(eq(financeBankLinks.id, linkId));
      if (!found?.enabled) return null;
      return await this.readOne(found.link, now);
    } catch (err) {
      if (isFinanceOff(err)) return null;
      throw err;
    } finally {
      this.inFlight.delete(linkId);
      if (this.again.delete(linkId) && this.started)
        this.services.background.run('finance bank link again', () =>
          this.readLink(linkId).then(() => undefined),
        );
    }
  }

  private async readOne(link: LinkRow, now: Date): Promise<LinkReadResult> {
    const services = this.services;
    const actorId = await financeSigner(services, link.burrowId);
    const as = { burrowId: link.burrowId, actorId, now };
    const base = { linkId: link.id, basedOn: link.updatedAt.toISOString() };
    const next = readSlots(now, link.id).next.toISOString();
    const done: LinkReadResult = { problem: null, accounts: 0, statements: 0, lines: 0 };
    let reader: BankLinkReader;
    let accounts: { account: PontoAccount; raw: string }[];
    try {
      reader = await openReader(services, link.provider, openCredentials(services, link));
      accounts = await reader.accounts();
    } catch (err) {
      if (!(err instanceof BankLinkError)) throw err;
      const retry =
        err.code === 'unavailable' ? new Date(now.getTime() + RETRY_AFTER_MS).toISOString() : next;
      await services.pipeline.commit(
        financeBankLinkState,
        { ...base, problem: err.code, nextReadAt: retry },
        as,
      );
      return { ...done, problem: err.code };
    }
    const ibans = accounts.flatMap((a) => (a.account.iban ? [a.account.iban] : []));
    const books =
      ibans.length === 0
        ? []
        : await services.db
            .select({
              id: financeBankAccounts.id,
              adminId: financeBankAccounts.adminId,
              iban: financeBankAccounts.iban,
              currency: financeBankAccounts.currency,
              startDate: financeAdministrations.startDate,
            })
            .from(financeBankAccounts)
            .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeBankAccounts.adminId))
            .where(
              and(eq(financeBankAccounts.burrowId, link.burrowId), inArray(financeBankAccounts.iban, ibans)),
            );
    const byIban = new Map(books.map((b) => [b.iban, b]));
    const states: BankLinkAccountState[] = [];
    for (const { account, raw } of accounts.slice(0, 50)) {
      const invalid = consentRefused(account);
      const consent = consentAt(now, account.consentEndsAt ? new Date(account.consentEndsAt) : null, invalid);
      const bank = account.iban ? byIban.get(account.iban) : undefined;
      let outcome: Outcome = { status: 'not_in_books', behind: null };
      if (bank) {
        try {
          const read = await this.readAccount(link, reader, account, raw, bank, consent === 'ended', as);
          outcome = read.outcome;
          done.statements += read.statements;
          done.lines += read.lines;
        } catch (err) {
          if (!(err instanceof BankLinkError)) throw err;
          outcome = { status: 'behind', behind: 'unreadable' };
        }
      }
      states.push({
        providerAccountId: account.id,
        iban: account.iban,
        name: account.name,
        subtype: account.subtype,
        currency: account.currency,
        consentEndsAt: account.consentEndsAt,
        consentInvalid: invalid,
        ...outcome,
      });
    }
    done.accounts = states.length;
    await services.pipeline.commit(
      financeBankLinkState,
      { ...base, problem: null, nextReadAt: next, accounts: states },
      as,
    );
    return done;
  }

  /** Reads one account in the books and stores its settled days, pass after pass. */
  private async readAccount(
    link: LinkRow,
    reader: BankLinkReader,
    account: PontoAccount,
    accountRaw: string,
    bank: { id: string; adminId: string; iban: string; currency: string; startDate: string },
    consentEnded: boolean,
    as: { burrowId: string; actorId: string; now: Date },
  ): Promise<{ outcome: Outcome; statements: number; lines: number }> {
    const services = this.services;
    let statements = 0;
    let lines = 0;
    const behind = (why: Behind) => ({
      outcome: { status: 'behind' as const, behind: why },
      statements,
      lines,
    });
    if (account.currency !== bank.currency) return behind('unreadable');
    // Past the consent's end nothing new can come: what is settled still goes in, then it waits for the owner.
    const settledOr = (through: FinanceDate | null) => ({
      outcome: consentEnded
        ? { status: 'behind' as const, behind: 'consent' as const, through }
        : { status: 'current' as const, behind: null, through },
      statements,
      lines,
    });
    let lastFrom: FinanceDate | null = null;
    for (let pass = 0; pass < PASSES_MAX; pass++) {
      const previous = await this.lastStatement(bank.id);
      if (previous === 'unknown') return behind('overlap');
      const from = previous ? addDays(previous.toDate, 1) : bank.startDate;
      // Ponto hasn't fetched since what the books hold: there is nothing to read.
      const synced = account.sync.synchronizedAt;
      if (!synced || settledThrough(synced) < from) return settledOr(later(previous?.toDate ?? null, null));
      if (from === lastFrom) return behind('overlap');
      lastFrom = from;
      const booked = await reader.transactions(account.id, from);
      if (!booked.complete) return behind('unreadable');
      const pending = await reader.pending(account.id).catch(() => null);
      const linesSynced = booked.pages[0]?.page.sync.synchronizedAt ?? synced;
      const syncedAt = linesSynced < synced ? linesSynced : synced;
      const result = settle({
        iban: bank.iban,
        account,
        transactions: booked.pages.flatMap((p) => p.page.transactions),
        pending: pending?.complete ? pending.pages.flatMap((p) => p.page.transactions) : null,
        syncedAt,
        now: as.now,
        previous,
        startDate: bank.startDate,
      });
      if (result.kind === 'behind') return behind(result.behind);
      if (result.kind === 'current') return settledOr(later(previous?.toDate ?? null, result.settled));
      const file: CamtFile = { messageId: `ponto:${account.id}`, statements: result.statements };
      const { preview, decided } = await previewStatements(
        services.db,
        link.burrowId,
        bank.adminId,
        '',
        file,
        statementFiles(services, link.burrowId),
      );
      const blocking = preview.problems.filter((p) => p.blocking);
      if (blocking.length > 0)
        return behind(blocking.some((p) => OVERLAP.has(p.code)) ? 'overlap' : 'unreadable');
      const chunks = camtChunks(file, BANK_CHUNK_LINES, decided);
      const [chunk] = chunks;
      if (!chunk || chunks.length !== 1 || chunk.work.type !== 'bank') return behind('unreadable');
      // The original keeps the pages that can hold the stored days' lines (a line's Brussels day is at most a day after
      // its UTC date), and the account and pending answers as they came.
      const keepFrom = addDays(result.from, -2);
      const bytes = bankLinkFile({
        format: BANK_LINK_FILE,
        provider: 'ponto',
        readAt: as.now.toISOString(),
        statements: {
          iban: bank.iban,
          currency: bank.currency,
          from: result.from,
          through: result.through,
          opening: result.opening,
          balance: result.balance,
        },
        answers: {
          account: accountRaw,
          transactions: booked.pages
            .filter(
              (p, i) =>
                i === 0 || p.page.transactions.some((t) => (t.executionDate ?? '').slice(0, 10) >= keepFrom),
            )
            .map((p) => p.raw),
          pending: pending?.pages.map((p) => p.raw) ?? [],
        },
      });
      const archive = financeArchive(services);
      const staged = await archive.stage([bytes], bankLinkFileName(result.from, result.through));
      try {
        const res = await services.pipeline.commit(
          financeBankLinkStore,
          {
            linkId: link.id,
            providerAccountId: account.id,
            administrationId: bank.adminId,
            bankAccountId: bank.id,
            document: { staged: staged.staged, mediaType: 'application/json', name: staged.name },
            work: chunk.work,
            through: result.through,
            balance: result.balance,
          },
          as,
        );
        if (res.status === 'ok') {
          statements += res.result.statements;
          lines += res.result.bankLines;
        }
      } catch (err) {
        await archive.discard(staged);
        const code = (err as { extra?: { details?: { code?: string } } }).extra?.details?.code;
        if (code === 'import_problems') return behind('overlap');
        throw err;
      }
      if (!result.more) return settledOr(later(previous?.toDate ?? null, result.through));
    }
    return { outcome: { status: 'current', behind: null }, statements, lines };
  }

  /** The account's last statement in the books, by the import's own order; `unknown` when that can't be told. */
  private async lastStatement(
    bankAccountId: string,
  ): Promise<{ toDate: FinanceDate; closing: number } | null | 'unknown'> {
    const [top] = await this.services.db
      .select({ toDate: financeBankStatements.toDate })
      .from(financeBankStatements)
      .where(eq(financeBankStatements.bankAccountId, bankAccountId))
      .orderBy(desc(financeBankStatements.toDate))
      .limit(1);
    if (!top) return null;
    const rows = await this.services.db
      .select()
      .from(financeBankStatements)
      .where(
        and(
          eq(financeBankStatements.bankAccountId, bankAccountId),
          eq(financeBankStatements.toDate, top.toDate),
        ),
      );
    const { item, known } = lastOf(rows.map(rowBounds));
    if (!item || !known) return 'unknown';
    return { toDate: item.toDate, closing: item.row.closingBalance };
  }
}

const readers = new WeakMap<Services, FinanceBankLinkReader>();

/** The server's one bank link reader. */
export function financeBankLinkReaderFor(services: Services): FinanceBankLinkReader {
  let reader = readers.get(services);
  if (!reader) {
    reader = new FinanceBankLinkReader(services);
    readers.set(services, reader);
  }
  return reader;
}
