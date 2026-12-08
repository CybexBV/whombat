/**
 * The bank link's reader (docs/architecture/finance.md, “The bank link”): in the background, as Finance's own signer,
 * it reads what the owner's provider holds a while after each of Ponto's fetches from the bank, once when a link is
 * made, and whenever the owner asks; never does it ask the bank for new lines. For each account that is one of the
 * businesses' bank accounts (its IBAN and currency) it stores the days that are settled (`settle.ts`) through the same
 * import path as a statement file, its preview's guards first, then the chunk's under the lock; and it records where
 * each account stands, with Ponto's own last fetch from the bank.
 *
 * - Each account is read once per read (its answer, every page of its booked lines and its pending lines), and every
 *   pass weighs that one snapshot, so a balance is never weighed against lines Ponto fetched at another time.
 * - Past a consent's end (Ponto's date, or its fetch failing on the authorisation) the account's details are still
 *   read, so a renewal shows, but its lines aren't asked for and nothing is written for it. The end is weighed by the
 *   time as it is when each thing is asked (before every page of the lines and of the pending lines, before each pass
 *   is stored, and by the store again under the lock), not when the read began; a page that says the bank ended it
 *   stops the account there, so no later page can fail and lose it. A consent Ponto's fetch found ended reads again
 *   once Ponto fetched the account successfully since, or gives it a new end: a renewal, with or without a date, and
 *   one passing error locks nothing.
 * - The provider not answering, or refusing, anywhere in a read stops the read for the whole link: it tries again
 *   30 minutes on (`unavailable`) or waits for the owner (`refused`). The accounts read before it keep what that read
 *   found (a consent that ended above all); the others keep where they stood.
 * - A read that stops on an error of Whombat's own records it as the link's problem (`failed`), so the link is read
 *   again at its next read time, not at every look whether a link is due; after a day it needs the owner.
 * - A read whose credentials the owner replaced while it ran writes nothing more: the store and the state both check
 *   the credentials' revision under the lock.
 * - A box that was off reads what it missed at its next read: the days settle from where the feed opens, a chunk's
 *   worth per pass, as many passes as it takes (and the rest at the next read).
 * - What the link has proved runs on from where it stood without a gap: when a newer file becomes the opening, or a
 *   pass stores days after it, the account's last day moves only as far as statements and the link's own checks hold
 *   every day since, and the month's close walks the gap (`close.ts`).
 */
import { type FinanceDate, topics } from '@whombat/core';
import { addDays } from '@whombat/core/finance';
import { and, eq, inArray } from 'drizzle-orm';
import {
  financeAdministrations,
  financeBankAccounts,
  financeBankLinkAccounts,
  financeBankLinks,
  financeModule,
} from '../../db/schema/index';
import { thePerson } from '../../domain/the-person';
import { ApiError } from '../../lib/errors';
import type { Services } from '../../services';
import { financeArchive } from '../archive';
import { camtChunks, previewStatements, statementFiles } from '../bank/camt';
import { fileEndsOn, storedLinesOn } from '../bank/mixed-sources';
import type { CamtFile } from '../formats/camt053';
import { BANK_CHUNK_LINES } from '../imports/work';
import { loggedError } from '../log';
import { financeSigner } from '../principal';
import { reach, type Span, statementSpans } from './close';
import { type BankLinkAccountState, financeBankLinkState, financeBankLinkStore } from './commands';
import { PONTO_REFERENCE_IS_BANKS } from './days';
import { BANK_LINK_FILE, bankLinkFile, bankLinkFileName } from './envelope';
import { openingOf } from './opening';
import { BankLinkError, type ListGuard, type PontoPage } from './ponto';
import type { PontoAccount, PontoSync } from './ponto-read';
import { type BankLinkReader, openCredentials, openReader } from './provider';
import { brusselsDay, consentAt, RETRY_AFTER_MS, readDue, readSlots } from './schedule';
import { type LinkWait, pendingInBalance, settle } from './settle';

/** How often the reader looks whether a link is due. */
const TICK_MS = 10 * 60_000;
/** The most passes one account gets in a read (a chunk's worth of days each). */
const PASSES_MAX = 20;
/** Problems of an import preview that mean the days overlap a statement the books hold already. */
const OVERLAP = new Set(['duplicate', 'unclear_repeat']);
/** The most accounts one read reaches (what the state command takes); a link with more reads the first of them. */
const LINK_ACCOUNTS_READ = 50;
/** How old Ponto's last successful fetch from the bank may be before the account is behind (`stale`). */
export const FETCH_STALE_MS = 2 * 86_400_000;

type LinkRow = typeof financeBankLinks.$inferSelect;
type Behind = NonNullable<BankLinkAccountState['behind']>;
type Outcome = Pick<BankLinkAccountState, 'status' | 'behind' | 'through' | 'start'>;
type As = { burrowId: string; actorId: string; now: Date };
type Bank = { id: string; adminId: string; iban: string; currency: string; startDate: string };
type Start = { day: FinanceDate; closing: number } | null;
/** Where an account stood before this read: its start, and the last day the link had proved without a gap. */
type Before = { start: Start; through: FinanceDate | null };

/** What one read of a link did: for tests and the log. */
export interface LinkReadResult {
  problem: LinkRow['problem'];
  /** The owner replaced the credentials while it ran: nothing more was written. */
  superseded?: true;
  accounts: number;
  statements: number;
  lines: number;
}

interface AccountRead {
  outcome: Outcome;
  statements: number;
  lines: number;
  balance: 'booked' | 'with_pending' | null;
  /** Ponto's own fetch failed on the consent (on the lines' answer). */
  consentRefused: boolean;
  /** Ponto's last successful fetch from the bank of both the account and its lines. */
  fetchedAt: string | null;
  /** Why it waited, when it did. */
  wait?: { reason: LinkWait; gapMinutes?: number };
}

const earlier = (a: string | null, b: string | null) => (a === null ? b : b === null || a < b ? a : b);
const later = (a: FinanceDate | null, b: FinanceDate | null) =>
  a === null ? b : b === null || a > b ? a : b;

function isFinanceOff(err: unknown): boolean {
  return (
    err instanceof ApiError && (err.extra.details as { code?: string } | undefined)?.code === 'finance_off'
  );
}

/** Ponto's word for a consent the bank no longer honours (its last fetch failed on the authorization). */
const consentRefused = (sync: PontoSync | undefined) =>
  sync?.status === 'error' && sync.errors.some((e) => /^authorization/i.test(e));

/** Ponto's last fetch failed for another reason than the consent (the bank was down, the account blocked, …). */
const fetchFailed = (sync: PontoSync | undefined) => sync?.status === 'error' && !consentRefused(sync);

/**
 * Whether a consent Ponto's fetch found ended (`consentInvalid`) still is: until Ponto fetched the account successfully
 * after it (the owner renewed it, or the error passed), or gives it another end. Either way, with a date or without.
 */
function stillEnded(
  row: { consentInvalid: boolean; consentEndsAt: Date | null; fetchedAt: Date | null } | undefined,
  account: PontoAccount,
): boolean {
  if (!row?.consentInvalid) return false;
  if ((row.consentEndsAt?.toISOString() ?? null) !== account.consentEndsAt) return false;
  const fetched = account.sync.synchronizedAt ? Date.parse(account.sync.synchronizedAt) : null;
  return fetched === null || (row.fetchedAt !== null && fetched <= row.fetchedAt.getTime());
}

export class FinanceBankLinkReader {
  private started = false;
  private readonly inFlight = new Set<string>();
  /** Links asked for while a read of them ran, read again after it (and whether to tell the owner's apps then). */
  private readonly again = new Map<string, boolean>();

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

  /**
   * Reads a link soon, without waiting: after the owner linked it or asked for a read. `announce` tells the owner's
   * apps when it is done even if nothing they see changed (*Read now* shows when it read). A failure is logged by its
   * kind only, never its message.
   */
  nudge(linkId: string, announce = false): void {
    if (!this.started) return;
    this.services.background.run('finance bank link', () => this.readQuietly(linkId, announce));
  }

  private async readQuietly(linkId: string, announce = false): Promise<void> {
    try {
      await this.readLink(linkId, this.services.clock(), announce);
    } catch (err) {
      this.services.log.warn({ linkId, err: loggedError(err) }, 'finance bank link: a read failed');
    }
  }

  /** Tells the owner's apps that a link was read: its Settings line shows when. */
  private async announce(linkId: string): Promise<void> {
    const [link] = await this.services.db
      .select({ burrowId: financeBankLinks.burrowId })
      .from(financeBankLinks)
      .where(eq(financeBankLinks.id, linkId));
    const owner = link ? await thePerson(this.services.db, link.burrowId) : null;
    if (!owner) return;
    this.services.bus.publish({
      topic: topics.me(owner.id),
      event: { type: 'finance.changed', administrationId: null, areas: ['bank'] },
      eventId: null,
      at: this.services.clock().toISOString(),
    });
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

  /**
   * Reads one link, one read at a time per link. `announce` tells the owner's apps when the read is done, also when
   * nothing they see changed.
   */
  async readLink(
    linkId: string,
    now = this.services.clock(),
    announce = false,
  ): Promise<LinkReadResult | null> {
    if (this.inFlight.has(linkId)) {
      this.again.set(linkId, (this.again.get(linkId) ?? false) || announce);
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
      const result = await this.readOne(found.link, now).catch(async (err: unknown) => {
        if (!isFinanceOff(err)) await this.failedOn(found.link, now);
        throw err;
      });
      if (announce) await this.announce(linkId);
      return result;
    } catch (err) {
      if (isFinanceOff(err)) return null;
      throw err;
    } finally {
      this.inFlight.delete(linkId);
      const more = this.again.get(linkId);
      this.again.delete(linkId);
      if (more !== undefined && this.started)
        this.services.background.run('finance bank link again', () => this.readQuietly(linkId, more));
    }
  }

  /**
   * Records a read that stopped on an error of Whombat's own as the link's problem, read again at its next read time.
   * Best effort: when even that can't be written, the error is still the caller's to log.
   */
  private async failedOn(link: LinkRow, now: Date): Promise<void> {
    try {
      const actorId = await financeSigner(this.services, link.burrowId);
      await this.services.pipeline.commit(
        financeBankLinkState,
        {
          linkId: link.id,
          basedOn: link.updatedAt.toISOString(),
          problem: 'failed',
          nextReadAt: readSlots(now, link.id).next.toISOString(),
        },
        { burrowId: link.burrowId, actorId, now },
      );
    } catch {
      // The read's own error says what went wrong.
    }
  }

  private async readOne(link: LinkRow, now: Date): Promise<LinkReadResult> {
    const services = this.services;
    // The time as the read goes on: `now` moved on by what the clock moved since the read began.
    const began = services.clock().getTime();
    const current = () => new Date(now.getTime() + (services.clock().getTime() - began));
    const actorId = await financeSigner(services, link.burrowId);
    const as: As = { burrowId: link.burrowId, actorId, now };
    const base = { linkId: link.id, basedOn: link.updatedAt.toISOString() };
    const next = readSlots(now, link.id).next.toISOString();
    const done: LinkReadResult = { problem: null, accounts: 0, statements: 0, lines: 0 };
    let balance: 'booked' | 'with_pending' = 'booked';
    const stored = () =>
      done.statements > 0 || done.lines > 0
        ? { stored: { statements: done.statements, lines: done.lines, balance } }
        : {};
    const states: BankLinkAccountState[] = [];
    // Why accounts waited, for the log: Whombat's own ids and the reasons only.
    const waits: { bankAccountId: string; reason: LinkWait; gapMinutes?: number }[] = [];
    const logWaits = () => {
      if (waits.length > 0)
        services.log.info({ linkId: link.id, waits }, 'finance bank link: accounts wait for the bank');
    };
    // The provider refusing or not answering anywhere in the read is the link's problem. The accounts read before it
    // keep what the read found (a consent that ended above all), the others where they stood, and what was stored
    // before it stays (and is counted).
    const failed = async (err: unknown): Promise<LinkReadResult> => {
      if (!(err instanceof BankLinkError)) throw err;
      logWaits();
      const retry =
        err.code === 'unavailable' ? new Date(now.getTime() + RETRY_AFTER_MS).toISOString() : next;
      done.accounts = states.length;
      const res = await services.pipeline.commit(
        financeBankLinkState,
        {
          ...base,
          problem: err.code,
          nextReadAt: retry,
          ...(states.length > 0 ? { accounts: states, partial: true } : {}),
          ...stored(),
        },
        as,
      );
      if (res.status === 'ok' && res.result.status === 'stale') return { ...done, superseded: true };
      return { ...done, problem: err.code };
    };
    let reader: BankLinkReader;
    let accounts: { account: PontoAccount; raw: string }[];
    try {
      reader = await openReader(services, link.provider, openCredentials(services, link));
      accounts = await reader.accounts();
    } catch (err) {
      return failed(err);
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
    const rows = await services.db
      .select({
        providerAccountId: financeBankLinkAccounts.providerAccountId,
        startDay: financeBankLinkAccounts.startDay,
        startClosing: financeBankLinkAccounts.startClosing,
        through: financeBankLinkAccounts.through,
        consentInvalid: financeBankLinkAccounts.consentInvalid,
        consentEndsAt: financeBankLinkAccounts.consentEndsAt,
        fetchedAt: financeBankLinkAccounts.fetchedAt,
      })
      .from(financeBankLinkAccounts)
      .where(eq(financeBankLinkAccounts.linkId, link.id));
    const known = new Map(rows.map((r) => [r.providerAccountId, r]));
    const starts = new Map(
      rows.flatMap((r) =>
        r.startDay && r.startClosing !== null
          ? [[r.providerAccountId, { day: r.startDay as FinanceDate, closing: r.startClosing }] as const]
          : [],
      ),
    );
    for (const { account, raw } of accounts.slice(0, LINK_ACCOUNTS_READ)) {
      let invalid = consentRefused(account.sync) || stillEnded(known.get(account.id), account);
      const endsAt = account.consentEndsAt ? new Date(account.consentEndsAt) : null;
      const consentEnded = () => consentAt(current(), endsAt, invalid) === 'ended';
      // The same end on the box's clock, for the store to weigh again under the lock.
      const stopAt = endsAt ? new Date(began + (endsAt.getTime() - now.getTime())).toISOString() : null;
      // Another currency on one of the books' IBANs is another account (a currency pocket the books don't keep).
      const bank = books.find((b) => b.iban === account.iban && b.currency === account.currency);
      let outcome: Outcome = { status: 'not_in_books', behind: null };
      let fetchedAt = account.sync.synchronizedAt;
      let wait: AccountRead['wait'];
      if (bank) {
        let read: AccountRead | 'superseded';
        try {
          read = await this.readAccount(
            link,
            reader,
            { account, raw },
            bank,
            {
              start: starts.get(account.id) ?? null,
              through: (known.get(account.id)?.through as FinanceDate | null | undefined) ?? null,
            },
            { ended: consentEnded, stopAt },
            as,
            base.basedOn,
          );
        } catch (err) {
          return failed(err);
        }
        if (read === 'superseded') return { ...done, superseded: true };
        outcome = read.outcome;
        done.statements += read.statements;
        done.lines += read.lines;
        if (read.balance === 'with_pending') balance = 'with_pending';
        invalid ||= read.consentRefused;
        fetchedAt = read.fetchedAt;
        wait = read.wait;
        if (wait) waits.push({ bankAccountId: bank.id, ...wait });
      }
      states.push({
        providerAccountId: account.id,
        iban: account.iban,
        name: account.name,
        subtype: account.subtype,
        currency: account.currency,
        consentEndsAt: account.consentEndsAt,
        consentInvalid: invalid,
        fetchedAt,
        ...outcome,
        ...(wait ? { wait } : {}),
      });
    }
    logWaits();
    done.accounts = states.length;
    const res = await services.pipeline.commit(
      financeBankLinkState,
      {
        ...base,
        problem: null,
        nextReadAt: next,
        accounts: states,
        // Past the accounts one read reaches, the rest weren't looked at: they keep where they stood, never gone.
        ...(accounts.length > LINK_ACCOUNTS_READ ? { partial: true } : {}),
        ...stored(),
      },
      as,
    );
    if (res.status === 'ok' && res.result.status === 'stale') return { ...done, superseded: true };
    return done;
  }

  /** Reads one account in the books and stores its settled days, pass after pass, from one snapshot. */
  private async readAccount(
    link: LinkRow,
    reader: BankLinkReader,
    answer: { account: PontoAccount; raw: string },
    bank: Bank,
    before: Before,
    /** Whether the consent ended, by the time as it is when asked, and when it ends on the box's clock. */
    consent: { ended: () => boolean; stopAt: string | null },
    as: As,
    basedOn: string,
  ): Promise<AccountRead | 'superseded'> {
    const { account } = answer;
    const read: AccountRead = {
      outcome: { status: 'current', behind: null },
      statements: 0,
      lines: 0,
      balance: null,
      consentRefused: false,
      fetchedAt: account.sync.synchronizedAt,
    };
    const behind = (why: Behind, through?: FinanceDate | null): AccountRead => ({
      ...read,
      outcome: { status: 'behind', behind: why, ...(through !== undefined ? { through } : {}) },
    });
    // Past the consent's end nothing is asked for its lines and nothing is written: it waits for the owner to renew.
    const consentEnded = consent.ended;
    if (consentEnded()) return behind('consent');
    // Weighed again before every page, and every page as it comes: one that says the bank ended it stops the account.
    const guard: ListGuard = { ended: consentEnded, refused: (page) => consentRefused(page.sync) };
    const stoppedBy = (list: { stopped?: 'ended' | 'refused' } | null): AccountRead | null =>
      list?.stopped === 'refused'
        ? { ...behind('consent'), consentRefused: true }
        : list?.stopped === 'ended'
          ? behind('consent')
          : null;
    const booked = await reader.transactions(account.id, guard);
    const bookedStop = stoppedBy(booked);
    if (bookedStop) return bookedStop;
    const linesSync = booked.pages[0]?.page.sync;
    const pending = await reader.pending(account.id, guard).catch((err) => {
      // The pending lines only ever weigh the balance: without them it is weighed as it is.
      if (err instanceof BankLinkError && err.code === 'unavailable') return null;
      throw err;
    });
    const pendingStop = stoppedBy(pending);
    if (pendingStop) return pendingStop;
    read.fetchedAt = earlier(account.sync.synchronizedAt, linesSync?.synchronizedAt ?? null);
    // Ponto's fetches stopped (too long ago, or the last one failed): what is settled still goes in, then it is behind.
    const fetched = read.fetchedAt ? Date.parse(read.fetchedAt) : null;
    const stale =
      fetched === null ||
      as.now.getTime() - fetched > FETCH_STALE_MS ||
      fetchFailed(account.sync) ||
      fetchFailed(linesSync);
    // Ponto fetched again while its pages were read: the pages may hold two fetches' lines, so nothing is weighed.
    const moved = (list: { pages: readonly PontoPage[] } | null) =>
      new Set(list?.pages.map((p) => p.page.sync.synchronizedAt) ?? []).size > 1;
    const settledOr = (through: FinanceDate | null | undefined): AccountRead =>
      stale
        ? behind('stale', through)
        : {
            ...read,
            outcome: { status: 'current', behind: null, ...(through !== undefined ? { through } : {}) },
          };
    // More lines than the box reads: statement files fill its days, and it says so rather than that a line is odd.
    if (!booked.complete) return behind(booked.tooLong ? 'too_many' : 'unreadable');
    if (moved(booked) || moved(pending)) return { ...settledOr(undefined), wait: { reason: 'page_time' } };
    const transactions = booked.pages.flatMap((p) => p.page.transactions);
    const pendingLines =
      pending?.complete === true ? pending.pages.flatMap((p) => p.page.transactions) : null;
    const { start } = before;
    let reached: FinanceDate | null | undefined;
    let lastFrom: FinanceDate | null = null;
    // The last day proved without a gap so far, and how far a day the link would count now is: as far as statements
    // and the link's own check of this pass (`checked`) hold every day since.
    let proved = later(before.through, start?.day ?? null);
    const contiguous = async (day: FinanceDate | null | undefined, checked?: Span) => {
      if (day === null || day === undefined || proved === null || day <= proved) return day;
      const spans = await statementSpans(this.services.db, bank.id, proved);
      const upTo = reach(proved, checked ? [...spans, checked] : spans) as FinanceDate | null;
      return upTo !== null && upTo < day ? upTo : day;
    };
    const checkedSpan = (from: FinanceDate, to: FinanceDate): Span => ({
      from,
      to,
      opening: null,
      closing: null,
    });
    for (let pass = 0; pass < PASSES_MAX; pass++) {
      const opening = await openingOf(this.services.db, bank.id, start);
      if (opening === 'unknown') return behind('overlap');
      if (opening === 'unfinished') return behind('unfinished');
      // What the statement file the feed opens after holds on its last days, for the feed's first-day check: its last
      // whole day, through the day it names when it ends at the midnight starting that day.
      const fileLastDay =
        opening?.kind === 'statement' && (await fileEndsOn(this.services.db, bank.id, opening.named))
          ? await storedLinesOn(this.services.db, bank.id, opening.toDate, opening.named, 'file')
          : null;
      const result = settle({
        iban: bank.iban,
        account,
        transactions,
        pending: pendingLines,
        pendingInBalance: pendingInBalance(account.institution),
        syncedAt: read.fetchedAt,
        balanceAt: account.balanceAt,
        linesAt: linesSync?.synchronizedAt ?? null,
        pendingAt: pending?.pages[0]?.page.sync.synchronizedAt ?? null,
        now: as.now,
        opening,
        startDate: bank.startDate,
        referenceIsBanks: PONTO_REFERENCE_IS_BANKS,
        fileLastDay,
      });
      if (result.kind === 'behind') return behind(result.behind);
      // Nothing proved yet: the days stay where they were, and a wait that goes on says so (`views.ts`).
      if (result.kind === 'wait')
        return {
          ...settledOr(reached ?? undefined),
          wait: {
            reason: result.wait,
            ...(result.gapMinutes !== undefined ? { gapMinutes: result.gapMinutes } : {}),
          },
        };
      if (result.kind === 'start')
        return {
          ...settledOr(null),
          outcome: {
            ...settledOr(null).outcome,
            through: null,
            start: { day: result.day, closing: result.closing },
          },
        };
      if (result.kind === 'current') {
        // Days the check covered are in; without a check, as far as the statement the feed opens after covers whole.
        const checked =
          opening && result.settled && addDays(opening.toDate, 1) <= result.settled
            ? checkedSpan(addDays(opening.toDate, 1), result.settled)
            : undefined;
        const file =
          opening?.kind === 'statement'
            ? opening.whole
              ? opening.toDate
              : addDays(opening.toDate, -1)
            : undefined;
        return settledOr(
          await contiguous(checked ? (checked.to as FinanceDate) : (file ?? reached ?? undefined), checked),
        );
      }
      if (!opening || result.from === lastFrom) return behind('overlap');
      lastFrom = result.from;
      const file: CamtFile = { messageId: `ponto:${account.id}`, statements: result.statements };
      const { preview, decided } = await previewStatements(
        this.services.db,
        link.burrowId,
        bank.adminId,
        '',
        file,
        statementFiles(this.services, link.burrowId),
        'times',
        false,
      );
      const blocking = preview.problems.filter((p) => p.blocking);
      if (blocking.length > 0)
        return behind(blocking.some((p) => OVERLAP.has(p.code)) ? 'overlap' : 'unreadable');
      const chunks = camtChunks(file, BANK_CHUNK_LINES, decided);
      const [chunk] = chunks;
      if (!chunk || chunks.length !== 1 || chunk.work.type !== 'bank') return behind('unreadable');
      if (consentEnded()) return behind('consent', reached);
      const through = (await contiguous(
        result.through,
        checkedSpan(result.from, result.through),
      )) as FinanceDate;
      const stored = await this.store(link, answer, booked.pages, pending?.pages ?? [], bank, {
        chunk: chunk.work,
        result,
        opening,
        through,
        as,
        basedOn,
        stopAt: consent.stopAt,
      });
      if (stored === 'superseded') return 'superseded';
      if (stored === 'moved') return { ...settledOr(reached), wait: { reason: 'moved' } };
      if (stored === 'overlap') return behind('overlap');
      if (stored === 'consent') return behind('consent', reached);
      read.statements += stored.statements;
      read.lines += stored.lines;
      if (result.balance === 'with_pending') read.balance = 'with_pending';
      else read.balance ??= 'booked';
      reached = through;
      proved = later(proved, through);
      if (!result.more) return settledOr(through);
    }
    // Passes left over go in at the next read; the account is in up to the furthest day reached.
    return settledOr(reached);
  }

  /** Archives one pass's answers and stores its days under the lock; what the store said when it stored nothing. */
  private async store(
    link: LinkRow,
    answer: { account: PontoAccount; raw: string },
    pages: readonly PontoPage[],
    pendingPages: readonly PontoPage[],
    bank: Bank,
    pass: {
      chunk: Parameters<typeof financeBankLinkStore.apply>[2]['work'];
      result: Extract<ReturnType<typeof settle>, { kind: 'store' }>;
      opening: NonNullable<Exclude<Awaited<ReturnType<typeof openingOf>>, string>>;
      /** How far the account is in after it, without a gap. */
      through: FinanceDate;
      as: As;
      basedOn: string;
      stopAt: string | null;
    },
  ): Promise<{ statements: number; lines: number } | 'superseded' | 'moved' | 'overlap' | 'consent'> {
    const { result, as } = pass;
    // The original keeps every page that can hold the stored days' lines, the first one, and the account and pending
    // answers as they came.
    const keepFrom = addDays(result.from, -1);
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
        referenceIsBanks: PONTO_REFERENCE_IS_BANKS,
      },
      answers: {
        account: answer.raw,
        transactions: pages
          .filter(
            (p, i) =>
              i === 0 ||
              p.page.transactions.some((t) => t.executionDate && brusselsDay(t.executionDate) >= keepFrom),
          )
          .map((p) => p.raw),
        pending: pendingPages.map((p) => p.raw),
      },
    });
    const archive = financeArchive(this.services);
    const staged = await archive.stage([bytes], bankLinkFileName(result.from, result.through));
    try {
      const res = await this.services.pipeline.commit(
        financeBankLinkStore,
        {
          linkId: link.id,
          basedOn: pass.basedOn,
          providerAccountId: answer.account.id,
          administrationId: bank.adminId,
          bankAccountId: bank.id,
          document: { staged: staged.staged, mediaType: 'application/json', name: staged.name },
          work: pass.chunk,
          after: {
            kind: pass.opening.kind,
            toDate: pass.opening.toDate,
            whole: pass.opening.whole,
            toAt: pass.opening.toAt === null ? null : new Date(pass.opening.toAt).toISOString(),
            closing: pass.opening.closing,
            statementId: pass.opening.statementId,
          },
          through: pass.through,
          stopAt: pass.stopAt,
        },
        as,
      );
      if (res.status !== 'ok') throw new Error(`bank link store ${res.status}`);
      if (res.result.status !== 'ok') {
        await archive.discard(staged);
        return res.result.status === 'stale' ? 'superseded' : res.result.status;
      }
      return { statements: res.result.statements, lines: res.result.bankLines };
    } catch (err) {
      await archive.discard(staged).catch(() => {});
      const code = (err as { extra?: { details?: { code?: string } } }).extra?.details?.code;
      if (code === 'import_problems') return 'overlap';
      throw err;
    }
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
