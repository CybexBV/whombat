/**
 * The day stored mail came in, looked up again in the mailbox (docs/architecture/finance.md, "Mail intake"). Finance
 * keeps each message's own date with the documents it stored, which decides the VAT return a late purchase invoice goes
 * in; mail stored before it kept that date has none, and a stored message is never read again by the intake. A round,
 * at the start and with Finance's hourly rounds, on each box with Finance on, asks the mailbox for those messages'
 * headers through their mail source's connection, signed by Finance's mail signer as the intake is, and stores the date
 * in batches (`finance_mail_dated`), which also dates Whombat's own drafts of those documents again. A round takes the
 * box's mailboxes in turn (the first waiting message of each before the second of any), so a mailbox that can't be
 * asked for a while doesn't keep the others' mail waiting.
 *
 * Every copy stored under the same Message-ID takes the same day, from a copy that has one already without asking. The
 * round's cap picks messages, and each picked message brings every waiting copy of it, also those past the cap, so all
 * its places are asked: one place that can't be asked doesn't stop the next from giving the day. A message that went,
 * left its folder or has no date is marked as asked, so nobody asks again and the owner is asked instead; that takes an
 * answer from every place it was stored from, so one a mailbox couldn't be asked about this round waits for the next,
 * also when that place's source is paused or its connection signed out (it isn't asked then).
 * A source whose mail source or connection went, is paused or signed out, or that reads another folder now, is left as
 * it is (`mailDayToLookUp`), and so is everything while Finance is off: both are checked again before the round signs
 * in to a place's mailbox and right before every request to it, a retry after a wait or a new sign-in too, as the owner
 * may change the source or switch Finance off while a round goes; Finance off ends the box's round, and the command
 * keeps no answer for a row that stopped passing.
 * The mailbox is asked one message at a time, waiting while it says it is busy as the intake does; one that keeps
 * saying so ends this round for that mailbox, and the next round goes on.
 */
import type { ConnectorProvider } from '@whombat/core';
import { and, asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { folderMailReader } from '../../connectors/folder-mail';
import {
  ConnectionUnavailableError,
  type FolderMailReader,
  GoogleApiError,
  MailFolderGoneError,
  mailHeaderMs,
} from '../../connectors/types';
import { connections, financeDocumentSources, financeModule } from '../../db/schema/index';
import type { Services } from '../../services';
import { financeMailDated, MAIL_DATED_MAX, MAIL_DATED_ROWS_MAX } from '../commands/mail';
import { loggedError } from '../log';
import { financeEnabled } from '../module';
import { mailDayAwaited, mailDayToLookUp } from '../vat-filing/arrival';
import { BUSY_WAITS_MS, isRateLimited, patiently, sleepFor } from './busy';
import { isFinanceOff } from './intake';
import { financeMailPrincipal } from './principal';

/** How many source rows of a box one round reads at most to pick its messages; the next round goes on. */
export const MAIL_DATED_PER_ROUND = 1_000;
/** The most one round waits in all for one busy mailbox: one round of the waits. */
const WAIT_MAX_MS = 3 * 60_000;
/** Messages that fail one after another before a mailbox is left for this round. */
const FAILS_IN_A_ROW_MAX = 3;

/** A place stopped being one Finance reads (taken out, paused, signed out) before its mailbox was asked. */
class NoLongerRead extends Error {}

/** Finance was switched off while the round went: nothing more is asked on this box. */
class FinanceOff extends Error {}

export interface MailDatedOptions {
  /** Source rows of a box read per round (tests give fewer). */
  perRound?: number;
  /** Messages per command. */
  batch?: number;
  busyWaitsMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}

export interface MailDatedRun {
  dated: number;
  missing: number;
  redrafted: number;
  /** Messages the mailbox couldn't be asked about this round (asked again in the next). */
  failed: number;
}

/** One stored mail document's source row whose day is looked up. */
interface PendingRow {
  id: number;
  connectionId: string;
  folderId: string | null;
  messageId: string | null;
  rfcMessageId: string | null;
}

const REF = financeDocumentSources.sourceRef;
const PENDING_ROW = {
  id: financeDocumentSources.id,
  connectionId: sql<string>`${REF}->>'connectionId'`,
  folderId: sql<string | null>`${REF}->>'folderId'`,
  messageId: sql<string | null>`${REF}->>'messageId'`,
  rfcMessageId: sql<string | null>`${REF}->>'rfcMessageId'`,
};

/** Which message a row is a copy of: its Message-ID, else its mail in its mailbox, else the row alone. */
const messageKeyOf = (r: PendingRow): string =>
  r.rfcMessageId ? `rfc:${r.rfcMessageId}` : `mail:${r.connectionId}:${r.messageId ?? r.id}`;

/** One place a message was stored from: its connection's folder, the message there, and the rows stored from it. */
interface Place {
  connectionId: string;
  folderId: string;
  messageId: string;
  rows: number[];
}

/** One message (every copy of it under the same Message-ID): its rows, and where the mailbox can be asked. */
interface Message {
  rows: number[];
  asks: Place[];
  /** The day another copy has already. */
  known: string | null;
}

/** A mailbox one round asks: its reader and sign-in, and how it is going. */
interface Mailbox {
  reader: FolderMailReader;
  provider: ConnectorProvider;
  accountId: string;
  token: string;
  signedInAgain: boolean;
  waitedMs: number;
  failsInARow: number;
  /** Left for this round: it kept saying it is busy, its sign-in went, or it kept failing. */
  done: boolean;
}

/** Looks up the day of stored mail without one on every box with Finance on. */
export async function dateStoredMail(
  services: Services,
  signal?: AbortSignal,
  options: MailDatedOptions = {},
): Promise<MailDatedRun> {
  const total: MailDatedRun = { dated: 0, missing: 0, redrafted: 0, failed: 0 };
  if (services.schemaAccess === 'read-only') return total;
  const boxes = await services.db
    .selectDistinct({ burrowId: financeDocumentSources.burrowId })
    .from(financeDocumentSources)
    .innerJoin(financeModule, eq(financeModule.burrowId, financeDocumentSources.burrowId))
    .where(and(eq(financeModule.enabled, true), mailDayToLookUp()));
  for (const { burrowId } of boxes) {
    if (signal?.aborted) break;
    try {
      const run = await dateBoxMail(services, burrowId, signal, options);
      total.dated += run.dated;
      total.missing += run.missing;
      total.redrafted += run.redrafted;
      total.failed += run.failed;
    } catch (err) {
      services.log.warn({ err: loggedError(err), burrowId }, 'finance mail: stored mail wasn’t dated');
    }
  }
  if (total.dated + total.missing + total.failed > 0)
    services.log.info(total, 'finance mail: the days stored mail came in were looked up');
  return total;
}

async function dateBoxMail(
  services: Services,
  burrowId: string,
  signal: AbortSignal | undefined,
  options: MailDatedOptions,
): Promise<MailDatedRun> {
  const run: MailDatedRun = { dated: 0, missing: 0, redrafted: 0, failed: 0 };
  const picked: PendingRow[] = await services.db
    .select(PENDING_ROW)
    .from(financeDocumentSources)
    .where(and(eq(financeDocumentSources.burrowId, burrowId), mailDayToLookUp()))
    // Each mailbox in turn, oldest first: a mailbox that stays busy or signed out would otherwise fill every round
    // with its own rows, and the box's other mailboxes would never be asked.
    .orderBy(
      sql`row_number() over (partition by ${REF}->>'connectionId' order by ${financeDocumentSources.id})`,
      asc(financeDocumentSources.id),
    )
    .limit(options.perRound ?? MAIL_DATED_PER_ROUND);
  if (picked.length === 0) return run;
  const messages = await messagesOf(services, burrowId, await withEveryCopy(services, burrowId, picked));
  const actorId = await financeMailPrincipal.ensure(services, burrowId);
  const mailboxes = new Map<string, Mailbox | null>();
  const batch = Math.min(options.batch ?? MAIL_DATED_MAX, MAIL_DATED_MAX);
  let found: { sourceRowIds: number[]; receivedAt: string | null }[] = [];

  const commit = async (): Promise<boolean> => {
    if (found.length === 0) return true;
    const items = found;
    found = [];
    try {
      const res = await services.pipeline.commit(financeMailDated, { found: items }, { burrowId, actorId });
      if (res.status !== 'ok') return false;
      run.dated += res.result.dated;
      run.missing += res.result.missing;
      run.redrafted += res.result.redrafted;
      return true;
    } catch (err) {
      // Finance went off meanwhile: nothing more is asked.
      if (isFinanceOff(err)) return false;
      throw err;
    }
  };

  for (const message of messages) {
    if (signal?.aborted) break;
    let receivedAt: string | null | undefined;
    try {
      receivedAt = message.known ?? (await askMailbox(services, burrowId, message, mailboxes, run, options));
    } catch (err) {
      // Finance went off meanwhile: nothing more is asked, and what was found isn't kept.
      if (err instanceof FinanceOff) return run;
      throw err;
    }
    if (receivedAt === undefined) continue;
    // A message stored more often than one item holds goes in parts.
    for (let i = 0; i < message.rows.length; i += MAIL_DATED_ROWS_MAX) {
      found.push({ sourceRowIds: message.rows.slice(i, i + MAIL_DATED_ROWS_MAX), receivedAt });
      if (found.length >= batch && !(await commit())) return run;
    }
  }
  await commit();
  return run;
}

/**
 * The picked rows with every other waiting copy of their messages, also those the round's cap left out and those whose
 * place can't be asked now (its source paused, its connection signed out): a message is asked in all its places, and
 * marked missing only once every one of them answered. A place that can't be asked counts as not asked yet; it isn't
 * asked (`askMailbox` checks each place first).
 */
async function withEveryCopy(
  services: Services,
  burrowId: string,
  picked: readonly PendingRow[],
): Promise<PendingRow[]> {
  const rfcIds = [...new Set(picked.flatMap((r) => (r.rfcMessageId ? [r.rfcMessageId] : [])))];
  const mailIds = [...new Set(picked.flatMap((r) => (!r.rfcMessageId && r.messageId ? [r.messageId] : [])))];
  if (rfcIds.length === 0 && mailIds.length === 0) return [...picked];
  const rfc = sql<string | null>`${REF}->>'rfcMessageId'`;
  const more: PendingRow[] = await services.db
    .select(PENDING_ROW)
    .from(financeDocumentSources)
    .where(
      and(
        eq(financeDocumentSources.burrowId, burrowId),
        mailDayAwaited(),
        or(
          rfcIds.length > 0 ? inArray(rfc, rfcIds) : undefined,
          mailIds.length > 0
            ? and(sql`coalesce(${rfc}, '') = ''`, inArray(sql`${REF}->>'messageId'`, mailIds))
            : undefined,
        ),
      ),
    )
    .orderBy(asc(financeDocumentSources.id));
  const keys = new Set(picked.map(messageKeyOf));
  const seen = new Set(picked.map((r) => r.id));
  return [...picked, ...more.filter((r) => !seen.has(r.id) && keys.has(messageKeyOf(r)))];
}

/**
 * The pending rows as messages: copies under one Message-ID together, else one message per mail; each with the day a
 * copy already has, if any does.
 */
async function messagesOf(
  services: Services,
  burrowId: string,
  rows: readonly PendingRow[],
): Promise<Message[]> {
  const out = new Map<string, Message>();
  for (const r of rows) {
    const key = messageKeyOf(r);
    const message = out.get(key) ?? { rows: [], asks: [], known: null };
    message.rows.push(r.id);
    if (r.folderId && r.messageId) {
      const place = message.asks.find(
        (a) => a.connectionId === r.connectionId && a.folderId === r.folderId && a.messageId === r.messageId,
      );
      if (place) place.rows.push(r.id);
      else
        message.asks.push({
          connectionId: r.connectionId,
          folderId: r.folderId,
          messageId: r.messageId,
          rows: [r.id],
        });
    }
    out.set(key, message);
  }
  const rfcIds = [...new Set(rows.flatMap((r) => (r.rfcMessageId ? [r.rfcMessageId] : [])))];
  if (rfcIds.length > 0) {
    const rfc = sql<string>`${REF}->>'rfcMessageId'`;
    const known = await services.db
      .select({ rfc, at: sql<string>`min(${REF}->>'receivedAt')` })
      .from(financeDocumentSources)
      .where(
        and(
          eq(financeDocumentSources.burrowId, burrowId),
          eq(financeDocumentSources.source, 'mail'),
          inArray(rfc, rfcIds),
          isNotNull(sql`${REF}->>'receivedAt'`),
        ),
      )
      .groupBy(rfc);
    for (const k of known) {
      const message = out.get(`rfc:${k.rfc}`);
      if (message && Number.isFinite(Date.parse(k.at))) message.known = new Date(k.at).toISOString();
    }
  }
  return [...out.values()];
}

/**
 * Asks the mailbox for a message's date, each place it was stored from in turn until one gives it: the date (ISO), null
 * when every place was asked and none could say (gone, out of its folder, no date), or undefined when a place couldn't
 * be asked this round (its mailbox busy, failing or signed out, or its folder no longer one Finance reads): only every
 * place's answer marks it. Throws `FinanceOff` once Finance is switched off.
 */
async function askMailbox(
  services: Services,
  burrowId: string,
  message: Message,
  mailboxes: Map<string, Mailbox | null>,
  run: MailDatedRun,
  options: MailDatedOptions,
): Promise<string | null | undefined> {
  // A row that names no message can't be asked: nothing will say its day.
  if (message.asks.length === 0) return null;
  let unanswered = false;
  let failed = false;
  for (const at of message.asks) {
    // The owner may switch Finance off, take this folder out of it, pause its source or sign out at any moment, also
    // while the round waits for a busy mailbox or a new sign-in: checked before signing in to its mailbox and right
    // before every request, each retry too.
    const stillAsked = async () => {
      if (!(await stillLookedUp(services, burrowId, at.rows))) throw new NoLongerRead();
    };
    if (!(await stillLookedUp(services, burrowId, at.rows))) {
      unanswered = true;
      continue;
    }
    const mailbox = await mailboxFor(services, at.connectionId, mailboxes);
    if (!mailbox || mailbox.done) {
      unanswered = true;
      continue;
    }
    try {
      const header = await ask(services, mailbox, options, stillAsked, async () => {
        await stillAsked();
        return mailbox.reader.folderMessage(mailbox.token, at.folderId, at.messageId);
      });
      mailbox.failsInARow = 0;
      // A message the mailbox gives no date for says nothing: the next place may, else it couldn't be dated.
      const day = header ? mailHeaderMs(header) : Number.NaN;
      if (Number.isFinite(day)) return new Date(day).toISOString();
    } catch (err) {
      if (err instanceof FinanceOff) throw err;
      if (err instanceof NoLongerRead) {
        unanswered = true;
        continue;
      }
      // Its folder went: the message is out of it, as the owner sees.
      if (err instanceof MailFolderGoneError) continue;
      if (isRateLimited(err) || err instanceof ConnectionUnavailableError) mailbox.done = true;
      else if (++mailbox.failsInARow >= FAILS_IN_A_ROW_MAX) mailbox.done = true;
      services.log.warn(
        { err: loggedError(err), connectionId: at.connectionId },
        'finance mail: a stored message’s day couldn’t be looked up; tried again later',
      );
      // Another place may still give the day this round.
      failed = true;
      unanswered = true;
    }
  }
  if (failed) run.failed += 1;
  return unanswered ? undefined : null;
}

/**
 * Whether Finance still looks up the day of any of these source rows: their folder still read, on, signed in. Throws
 * `FinanceOff` when Finance is off on the box.
 */
async function stillLookedUp(
  services: Services,
  burrowId: string,
  rowIds: readonly number[],
): Promise<boolean> {
  if (!(await financeEnabled(services.db, burrowId))) throw new FinanceOff();
  const [row] = await services.db
    .select({ id: financeDocumentSources.id })
    .from(financeDocumentSources)
    .where(and(inArray(financeDocumentSources.id, [...rowIds]), mailDayToLookUp()))
    .limit(1);
  return row !== undefined;
}

/** The mailbox of a connection, signed in once per round; null when it can't be read now. */
async function mailboxFor(
  services: Services,
  connectionId: string,
  mailboxes: Map<string, Mailbox | null>,
): Promise<Mailbox | null> {
  if (mailboxes.has(connectionId)) return mailboxes.get(connectionId) ?? null;
  let mailbox: Mailbox | null = null;
  const [conn] = await services.db.select().from(connections).where(eq(connections.id, connectionId));
  const reader = conn ? folderMailReader(services, conn.provider) : null;
  if (conn?.status === 'active' && conn.services.includes('mail') && reader) {
    try {
      const token = await services.google.tokens.accessFor(conn.accountId, conn.provider);
      mailbox = {
        reader,
        provider: conn.provider,
        accountId: conn.accountId,
        token,
        signedInAgain: false,
        waitedMs: 0,
        failsInARow: 0,
        done: false,
      };
    } catch (err) {
      services.log.warn(
        { err: loggedError(err), connectionId },
        'finance mail: a mailbox couldn’t be signed in to date stored mail',
      );
    }
  }
  mailboxes.set(connectionId, mailbox);
  return mailbox;
}

/**
 * A call to the mailbox that waits while it says it is busy, at most `WAIT_MAX_MS` in all for this mailbox this round,
 * and buys a new sign-in once when Google refuses the one it has (a long round can outlive it), after `stillAsked`
 * passes again.
 */
async function ask<T>(
  services: Services,
  mailbox: Mailbox,
  options: MailDatedOptions,
  stillAsked: () => Promise<void>,
  call: () => Promise<T>,
): Promise<T> {
  const sleep = options.sleep ?? sleepFor;
  const patient = () =>
    patiently(
      call,
      options.busyWaitsMs ?? BUSY_WAITS_MS,
      (ms) => {
        mailbox.waitedMs += ms;
        return sleep(ms);
      },
      (ms) => mailbox.waitedMs + ms <= WAIT_MAX_MS,
      () => services.clock().getTime(),
    );
  try {
    return await patient();
  } catch (err) {
    if (!(err instanceof GoogleApiError && err.status === 401) || mailbox.signedInAgain) throw err;
    mailbox.signedInAgain = true;
    await stillAsked();
    mailbox.token = await services.google.tokens.accessFor(mailbox.accountId, mailbox.provider, {
      forceRefresh: true,
    });
    return patient();
  }
}
