/**
 * Finance's own mail intake (docs/architecture/finance.md, "Mail intake"): reads the folders or labels the owner
 * picked, one source at a time, and stores each message's PDF and XML attachments as Finance documents. Separate from
 * mail automations: its own poll, its own place in each folder (`finance_mail_sources.cursor`), its own record of each
 * message (`finance_mail_items`). It only lists and reads the chosen folder's mail; nothing is sent, marked, moved or
 * labelled. It runs only while Finance is on, signed by Whombat's Finance mail signer.
 *
 * What Finance leaves alone (`documents/leave-alone.ts`: an attachment from the inbox that isn't an invoice, a private
 * invoice) is read here first and never stored: the message counts as one without documents then.
 *
 * Nothing is lost or stored twice when the box stops half-way: a message's documents and its record are one commit,
 * and the place in the folder moves only after every message before it has its record (stored, a retry queued, gone,
 * or without documents). After a stop the same messages come again and their records say they are done.
 *
 * When Gmail asks to slow down or has a passing fault, the intake waits and asks again, as the test run does
 * (`busy.ts`). A mailbox that keeps asking to slow down ends the run where it is, with the message it was reading still
 * to do: the next run goes on from there, and the source shows a problem only when that goes on for half an hour.
 */
import { type ConnectorProvider, mailFromAddress } from '@whombat/core';
import { and, asc, count, eq, gte, inArray, lte } from 'drizzle-orm';
import { folderMailReader } from '../../connectors/folder-mail';
import { providerWorkspace } from '../../connectors/providers';
import {
  ConnectionUnavailableError,
  type FolderMailReader,
  GoogleApiError,
  type GoogleWorkspace,
  MailFolderGoneError,
  type MailHeader,
  mailHeaderMs,
  normalizeRfcMessageId,
  receivedAtOrAfter,
} from '../../connectors/types';
import {
  burrows,
  connections,
  financeMailItems,
  financeMailSources,
  financeModule,
} from '../../db/schema/index';
import { ApiError } from '../../lib/errors';
import type { Services } from '../../services';
import { financeArchive, type StagedDocument } from '../archive';
import { dayStartMs, financeMailRecord, financeMailSetState, MAIL_DOCUMENTS_MAX } from '../commands/mail';
import { anyPrivateSupplier, fromAllMail, leavesAlone, mailSourceRow } from '../documents/leave-alone';
import { forgetExtraction, rememberExtraction } from '../documents/process';
import { type Extraction, knownBusinesses, type ReadDeps, readDocumentBytes } from '../documents/read';
import type { KnownBusiness } from '../formats/pdf-parties';
import { loggedError } from '../log';
import { routingAdministrations } from '../routing/facts';
import { BUSY_WAITS_MS, isRateLimited, patiently, sleepFor } from './busy';
import {
  type IntakeCursor,
  isDocumentAttachment,
  nextScan,
  readCursor,
  retryDelayMs,
  SCAN_PAGE,
  sameFeed,
  startScan,
} from './cursor';
import { financeMailPrincipal } from './principal';
import type { MailSourceProblem, MailSourceRow } from './sources';

const DEFAULT_POLL_MS = 5 * 60_000;
/** Pages and feed reads one source gets per run before it lets the others go (it goes on in the next run). */
const STEPS_PER_RUN = 4;
/** Failed messages tried again per source and run. */
const RETRIES_PER_RUN = 20;
/** A message that failed this often makes the source show `read_failed`. */
const READ_FAILED_AFTER = 3;
/** A feed that only moved (no message for Finance) is written at most this often. */
const QUIET_WRITE_MS = 60 * 60_000;
/**
 * The most one run of a source waits in all while the mailbox says it is busy: one round of the waits, so a run stays
 * well within its five minutes.
 */
const RUN_WAIT_MAX_MS = 3 * 60_000;
/** How long a mailbox may keep saying it is busy before its source shows it couldn't be reached. */
const BUSY_PROBLEM_AFTER_MS = 30 * 60_000;
/** The largest attachment Finance takes from mail: what the mail connections hand over. */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

export interface FinanceMailIntakeOptions {
  pollIntervalMs?: number;
  /** How a document is read before it is kept (tests give their own PDF reader). */
  read?: ReadDeps;
  /** The waits while the mailbox says it is busy, and how to wait (tests give short ones). */
  busyWaitsMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}

/** What one run of one source knows. */
interface Run {
  row: MailSourceRow;
  burrowId: string;
  actorId: string;
  provider: ConnectorProvider;
  /** The mail connection's account, to buy a new sign-in with when Google refuses this run's. */
  accountId: string;
  token: string;
  /** Whether this run bought a new sign-in already. */
  signedInAgain?: boolean;
  reader: FolderMailReader;
  workspace: GoogleWorkspace;
  /** The source's `updatedAt` as this run last saw or wrote it (the owner changing it stops the run). */
  basedOn: string;
  lastSuccessAt: number | null;
  /** The problem the source shows after this run (`read_failed` while messages keep failing), or null. */
  problem: MailSourceProblem | null;
  /** Whether the owner called any supplier's invoice private, once this run asked. */
  anyPrivate?: boolean;
  /** The owner's businesses as the PDF reader knows them, once this run read a document. */
  known?: KnownBusiness[];
  /** How long this run waited for a busy mailbox so far. */
  waitedMs: number;
}

/** A staged document with the attachment it came from, and any reading already done to decide whether to keep it. */
type Staged = StagedDocument & { attachmentId: string; read?: Extraction | null };

/** The run stops: the source changed or went, or Finance went off. Nothing is wrong. */
class StopRun extends Error {}

/** When the oldest message of a page arrived (ms), or null when none says. */
function oldestOf(headers: readonly MailHeader[]): number | null {
  let oldest: number | null = null;
  for (const h of headers) {
    const at = mailHeaderMs(h);
    if (Number.isFinite(at) && (oldest === null || at < oldest)) oldest = at;
  }
  return oldest;
}

export function isGone(err: unknown): boolean {
  if (err instanceof GoogleApiError) return err.status === 404 || err.reason === 'not_found';
  if (err instanceof ApiError) return err.code === 'not_found';
  return false;
}

/** An attachment the provider won't hand over at all (too large, nothing to download): trying again won't help. */
export function isRefused(err: unknown): boolean {
  return err instanceof ApiError && (err.code === 'bad_request' || err.code === 'too_large');
}

/** A refusal because Finance is off on the box: whatever was being read stops, nothing is wrong. */
export function isFinanceOff(err: unknown): boolean {
  return (
    err instanceof ApiError && (err.extra.details as { code?: string } | undefined)?.code === 'finance_off'
  );
}

export class FinanceMailIntake {
  private readonly pollIntervalMs: number;
  private readonly readDeps: ReadDeps;
  private started = false;
  private readonly inFlight = new Set<string>();
  private readonly again = new Set<string>();
  /** Since when each source's mailbox has kept saying it is busy (forgotten at its next good run). */
  private readonly busySince = new Map<string, number>();
  private readonly busyWaits: readonly number[];
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly services: Services,
    options: FinanceMailIntakeOptions = {},
  ) {
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_MS;
    this.readDeps = options.read ?? {};
    this.busyWaits = options.busyWaitsMs ?? BUSY_WAITS_MS;
    this.sleep = options.sleep ?? sleepFor;
  }

  /** Reads every source on a timer from now on, and once now. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.services.housekeeping.add('finance mail', this.pollIntervalMs, () => this.pollOnce());
    this.nudge();
  }

  /** Reads one source (or every source) soon, without waiting: after the owner added one or asked for a backfill. */
  nudge(sourceId?: string): void {
    if (!this.started) return;
    this.services.background.run('finance mail', () =>
      sourceId ? this.syncSource(sourceId) : this.pollOnce(),
    );
  }

  /** Reads every enabled source of every box with Finance on. Returns how many messages got a record. */
  async pollOnce(): Promise<number> {
    if (this.services.schemaAccess === 'read-only') return 0;
    const rows = await this.services.db
      .select({ id: financeMailSources.id })
      .from(financeMailSources)
      .innerJoin(financeModule, eq(financeModule.burrowId, financeMailSources.burrowId))
      .where(and(eq(financeMailSources.enabled, true), eq(financeModule.enabled, true)));
    const results = await Promise.allSettled(rows.map((r) => this.syncSource(r.id)));
    let handled = 0;
    for (const [i, r] of results.entries()) {
      if (r.status === 'fulfilled') handled += r.value;
      else
        this.services.log.warn(
          { mailSourceId: rows[i]?.id, err: loggedError(r.reason) },
          'finance mail: a source failed',
        );
    }
    return handled;
  }

  /** Reads one source, one run at a time per source. Returns how many messages got a record. */
  async syncSource(sourceId: string): Promise<number> {
    if (this.inFlight.has(sourceId)) {
      this.again.add(sourceId);
      return 0;
    }
    this.inFlight.add(sourceId);
    try {
      const [found] = await this.services.db
        .select({ source: financeMailSources, enabled: financeModule.enabled })
        .from(financeMailSources)
        .innerJoin(financeModule, eq(financeModule.burrowId, financeMailSources.burrowId))
        .where(eq(financeMailSources.id, sourceId));
      if (!found?.enabled || !found.source.enabled) return 0;
      return await this.syncOne(found.source);
    } finally {
      this.inFlight.delete(sourceId);
      if (this.again.delete(sourceId) && this.started)
        this.services.background.run('finance mail again', () => this.syncSource(sourceId));
    }
  }

  private async syncOne(row: MailSourceRow): Promise<number> {
    const services = this.services;
    const actorId = await financeMailPrincipal.ensure(services, row.burrowId);
    const [conn] = await services.db.select().from(connections).where(eq(connections.id, row.connectionId));
    const base = { row, burrowId: row.burrowId, actorId, basedOn: row.updatedAt.toISOString() };
    if (conn?.status !== 'active' || !conn.services.includes('mail'))
      return this.fail(base, 'needs_reconnect');
    const reader = folderMailReader(services, conn.provider);
    if (!reader) return this.fail(base, 'unavailable');
    let token: string;
    try {
      token = await services.google.tokens.accessFor(conn.accountId, conn.provider);
    } catch (err) {
      return this.fail(
        base,
        err instanceof ConnectionUnavailableError ? 'needs_reconnect' : 'unavailable',
        err,
      );
    }
    const [stuck] = await services.db
      .select({ n: count() })
      .from(financeMailItems)
      .where(
        and(
          eq(financeMailItems.sourceId, row.id),
          eq(financeMailItems.status, 'retry'),
          gte(financeMailItems.attempts, READ_FAILED_AFTER),
        ),
      );
    const run: Run = {
      ...base,
      provider: conn.provider,
      accountId: conn.accountId,
      token,
      reader,
      workspace: providerWorkspace(services, conn.provider),
      lastSuccessAt: row.lastSuccessAt?.getTime() ?? null,
      problem: Number(stuck?.n ?? 0) > 0 ? 'read_failed' : null,
      waitedMs: 0,
    };
    let handled = 0;
    try {
      const [burrow] = await services.db
        .select({ timeZone: burrows.timeZone })
        .from(burrows)
        .where(eq(burrows.id, row.burrowId));
      const fromMs = dayStartMs(row.activeFrom, burrow?.timeZone ?? 'UTC');
      let cursor = readCursor(row.cursor);
      if (!cursor.feed) {
        // The feed starts before the first look through the folder, so mail arriving during that look is seen.
        cursor = {
          feed: await this.ask(run, () => reader.folderFeedStart(run.token, row.folderId)),
          scan: startScan(cursor.scan, fromMs),
        };
        await this.save(run, cursor);
      }
      handled += await this.retryDue(run);
      for (let step = 0; step < STEPS_PER_RUN; step++) {
        const feed = cursor.feed;
        if (!feed) break;
        if (cursor.scan) {
          const scan = cursor.scan;
          const page = await this.ask(run, () =>
            reader.folderPage(run.token, row.folderId, {
              since: new Date(scan.sinceMs),
              pageToken: scan.pageToken,
              limit: SCAN_PAGE,
            }),
          );
          const taken = await this.takeAll(run, page.headers, scan.sinceMs);
          handled += taken;
          cursor = { ...cursor, scan: nextScan(scan, page.nextPageToken, taken, oldestOf(page.headers)) };
          await this.save(run, cursor);
          continue;
        }
        const changes = await this.ask(run, () =>
          reader.folderChanges(run.token, row.folderId, feed, { since: new Date(fromMs) }),
        );
        if (changes.reset) {
          // The provider forgot where the feed was: look through the folder again from the start day. Messages
          // already done are skipped by their records, so nothing is stored twice.
          services.log.info({ mailSourceId: row.id }, 'finance mail: the folder’s feed started over');
          cursor = { feed: changes.cursor, scan: startScan(null, fromMs) };
          await this.save(run, cursor);
          continue;
        }
        const taken = await this.takeAll(run, changes.headers, fromMs);
        handled += taken;
        const moved = !sameFeed(feed, changes.cursor);
        cursor = { ...cursor, feed: changes.cursor };
        const quietDue =
          run.lastSuccessAt === null || services.clock().getTime() - run.lastSuccessAt >= QUIET_WRITE_MS;
        if (
          changes.headers.length > 0 ||
          changes.more ||
          (run.row.error?.code ?? null) !== run.problem ||
          (moved && quietDue)
        )
          await this.save(run, cursor);
        if (!changes.more) {
          this.busySince.delete(row.id);
          return handled;
        }
      }
      // More waits in this folder: go on soon, after the other sources had their turn.
      this.busySince.delete(row.id);
      this.again.add(row.id);
      return handled;
    } catch (err) {
      if (err instanceof StopRun) return handled;
      if (isFinanceOff(err)) return handled;
      if (isRateLimited(err) && this.stillCalm(row.id, err)) return handled;
      const problem: MailSourceProblem =
        err instanceof MailFolderGoneError
          ? 'folder_gone'
          : err instanceof ConnectionUnavailableError
            ? 'needs_reconnect'
            : 'unavailable';
      await this.fail(run, problem, err);
      return handled;
    }
  }

  /**
   * A call to the mailbox that waits while it says it is busy, at most `RUN_WAIT_MAX_MS` in all this run. The last busy
   * answer is thrown. The call reads `run.token` when it runs: a run that waited or read a long while can outlive the
   * sign-in it started with (Google's last an hour), so when Google refuses it the run buys a new one, once, and asks
   * again.
   */
  private async ask<T>(run: Run, call: () => Promise<T>): Promise<T> {
    const patient = () =>
      patiently(
        call,
        this.busyWaits,
        (ms) => {
          run.waitedMs += ms;
          return this.sleep(ms);
        },
        (ms) => run.waitedMs + ms <= RUN_WAIT_MAX_MS,
        () => this.services.clock().getTime(),
      );
    try {
      return await patient();
    } catch (err) {
      if (!(err instanceof GoogleApiError && err.status === 401) || run.signedInAgain) throw err;
      run.signedInAgain = true;
      run.token = await this.services.google.tokens.accessFor(run.accountId, run.provider, {
        forceRefresh: true,
      });
      return patient();
    }
  }

  /**
   * Whether a source whose mailbox still says it is busy after the waits shows nothing yet: the next run goes on from
   * where this one stopped. Only a mailbox busy for half an hour makes the source show it couldn't be reached.
   */
  private stillCalm(sourceId: string, err: unknown): boolean {
    const now = this.services.clock().getTime();
    const since = this.busySince.get(sourceId) ?? now;
    this.busySince.set(sourceId, since);
    if (now - since >= BUSY_PROBLEM_AFTER_MS) return false;
    this.services.log.info(
      { mailSourceId: sourceId, err: loggedError(err) },
      'finance mail: the mailbox asked to slow down; reading goes on in the next run',
    );
    return true;
  }

  /** Records what went wrong with a source (once: an unchanged problem writes nothing). */
  private async fail(
    run: Pick<Run, 'row' | 'burrowId' | 'actorId' | 'basedOn'>,
    problem: MailSourceProblem,
    err?: unknown,
  ): Promise<number> {
    if (err !== undefined)
      this.services.log.warn(
        { mailSourceId: run.row.id, problem, err: loggedError(err) },
        'finance mail: a source could not be read',
      );
    if (run.row.error?.code === problem) return 0;
    await this.services.pipeline
      .commit(
        financeMailSetState,
        { sourceId: run.row.id, basedOn: run.basedOn, problem, succeeded: false },
        { burrowId: run.burrowId, actorId: run.actorId },
      )
      .catch((e: unknown) => {
        if (!isFinanceOff(e)) throw e;
      });
    return 0;
  }

  /** Saves the source's place in its folder. Stops the run when the owner changed or removed the source meanwhile. */
  private async save(run: Run, cursor: IntakeCursor): Promise<void> {
    const res = await this.services.pipeline.commit(
      financeMailSetState,
      { sourceId: run.row.id, basedOn: run.basedOn, cursor, problem: run.problem, succeeded: true },
      { burrowId: run.burrowId, actorId: run.actorId },
    );
    if (res.status !== 'ok' || res.result.status !== 'ok' || !res.result.updatedAt) throw new StopRun();
    // The mailbox answered: reading moved on, so a busy spell starts counting again.
    this.busySince.delete(run.row.id);
    run.basedOn = res.result.updatedAt;
    run.lastSuccessAt = Date.parse(res.result.updatedAt);
    run.row = { ...run.row, error: run.problem ? { code: run.problem } : null };
  }

  /** Messages of a page or the feed that have no record yet, in order. Returns how many got one. */
  private async takeAll(run: Run, headers: readonly MailHeader[], sinceMs: number): Promise<number> {
    const fresh = headers.filter((h) => receivedAtOrAfter(h.date, new Date(sinceMs)));
    if (fresh.length === 0) return 0;
    const known = await this.services.db
      .select({ messageId: financeMailItems.messageId })
      .from(financeMailItems)
      .where(
        and(
          eq(financeMailItems.sourceId, run.row.id),
          inArray(
            financeMailItems.messageId,
            fresh.map((h) => h.id),
          ),
        ),
      );
    const done = new Set(known.map((k) => k.messageId));
    let taken = 0;
    for (const header of fresh) {
      if (done.has(header.id)) continue;
      done.add(header.id);
      await this.take(run, header, 0);
      taken++;
    }
    return taken;
  }

  /** Failed messages whose time came: read again, or marked gone when they left the folder. */
  private async retryDue(run: Run): Promise<number> {
    const due = await this.services.db
      .select()
      .from(financeMailItems)
      .where(
        and(
          eq(financeMailItems.sourceId, run.row.id),
          eq(financeMailItems.status, 'retry'),
          lte(financeMailItems.nextAttemptAt, this.services.clock()),
        ),
      )
      .orderBy(asc(financeMailItems.nextAttemptAt))
      .limit(RETRIES_PER_RUN);
    for (const item of due) {
      const header = await this.ask(run, () =>
        run.reader.folderMessage(run.token, run.row.folderId, item.messageId),
      );
      if (!header)
        await this.record(run, { messageId: item.messageId, rfcMessageId: null }, 'gone', item.attempts);
      else await this.take(run, header, item.attempts);
    }
    return due.length;
  }

  /**
   * One message: its PDF and XML attachments staged outside any transaction, then stored with its record in one
   * commit. A read that fails queues a retry; a message deleted meanwhile is `gone`.
   */
  private async take(run: Run, header: MailHeader, attempts: number): Promise<void> {
    // A mail without a date of its own is stored without one: the lookup then finds the mailbox can't say.
    const received = mailHeaderMs(header);
    const id = {
      messageId: header.id,
      rfcMessageId: normalizeRfcMessageId(header.messageId) ?? null,
      sender: mailFromAddress(header.from)?.toLowerCase().slice(0, 320) || null,
      receivedAt: Number.isFinite(received) ? new Date(received).toISOString() : null,
    };
    const staged: Staged[] = [];
    let outcome: 'stored' | 'gone' | 'no_documents' | 'skipped';
    try {
      outcome = await this.stage(run, header, staged, id.sender);
    } catch (err) {
      await this.discard(staged);
      // The mailbox kept asking to slow down: the run ends here and the next one reads this message, rather than
      // marking it and every message after it as failed. A fault that outlasted the waits is this message's own.
      if (isRateLimited(err)) throw err;
      this.services.log.warn(
        { mailSourceId: run.row.id, attempts: attempts + 1, err: loggedError(err) },
        'finance mail: a message could not be read; it is tried again later',
      );
      return this.record(run, id, 'retry', attempts + 1);
    }
    if (outcome !== 'stored') await this.discard(staged);
    return this.record(run, id, outcome, attempts, outcome === 'stored' ? staged : []);
  }

  /**
   * Stages a message's PDF and XML attachments into `staged` and says what became of the message: `skipped` when it
   * had some but none could be taken (too large, refused, empty, or gone from a message that is still there), a gap the
   * owner sees. What Finance leaves alone isn't staged; a message with only such documents is `no_documents`. Throws
   * when it couldn't be read (the caller queues a retry).
   */
  private async stage(
    run: Run,
    header: MailHeader,
    staged: Staged[],
    sender: string | null,
  ): Promise<'stored' | 'gone' | 'no_documents' | 'skipped'> {
    let attachments = header.attachments;
    if (attachments === null) {
      const full = await this.ask(run, () =>
        run.reader.folderMessage(run.token, run.row.folderId, header.id),
      );
      if (!full) return 'gone';
      attachments = full.attachments ?? [];
    }
    const archive = financeArchive(this.services);
    const ask = this.leaveAlone(run, sender);
    let left = 0;
    let leftAlone = 0;
    // Documents the message has that Finance couldn't take: with none taken, the message is a gap, not mail without
    // invoices.
    let refused = 0;
    for (const a of attachments) {
      if (!isDocumentAttachment(a)) continue;
      if (!a.id) {
        refused++;
        continue;
      }
      // One record holds this many documents: more would be refused every time and keep the folder from moving on.
      if (staged.length >= MAIL_DOCUMENTS_MAX) {
        left++;
        continue;
      }
      const attachmentId = a.id;
      if (a.size > ATTACHMENT_MAX_BYTES) {
        this.services.log.warn({ mailSourceId: run.row.id }, 'finance mail: an attachment was too large');
        refused++;
        continue;
      }
      let bytes: Buffer;
      try {
        const file = await this.ask(run, () =>
          run.workspace.mailAttachment(run.token, { messageId: header.id, attachmentId }),
        );
        bytes = Buffer.from(file.contentBase64, 'base64');
      } catch (err) {
        if (isGone(err)) {
          // The message went, or only this attachment did: ask the folder which.
          if (!(await this.ask(run, () => run.reader.folderMessage(run.token, run.row.folderId, header.id))))
            return 'gone';
          refused++;
          continue;
        }
        if (isRefused(err)) {
          this.services.log.warn(
            { mailSourceId: run.row.id, err: loggedError(err) },
            'finance mail: an attachment could not be had',
          );
          refused++;
          continue;
        }
        throw err;
      }
      if (bytes.length === 0 || bytes.length > ATTACHMENT_MAX_BYTES) {
        refused++;
        continue;
      }
      const name = (a.name || 'document').slice(0, 255);
      const one = await archive.stage([bytes], name);
      let checked: { leave: boolean; read: Extraction | null };
      try {
        checked = await ask(one, bytes);
      } catch (err) {
        await archive.discard(one);
        throw err;
      }
      if (checked.leave) {
        await archive.discard(one);
        leftAlone++;
        continue;
      }
      staged.push({ ...one, attachmentId: attachmentId.slice(0, 2048), read: checked.read });
    }
    if (left > 0)
      this.services.log.warn(
        { mailSourceId: run.row.id, stored: staged.length, left },
        'finance mail: a message had more documents than Finance takes from one message',
      );
    if (leftAlone > 0)
      this.services.log.info(
        { mailSourceId: run.row.id, stored: staged.length, leftAlone },
        'finance mail: documents that are no invoice of the businesses were left alone',
      );
    return staged.length > 0 ? 'stored' : refused > 0 ? 'skipped' : 'no_documents';
  }

  /**
   * Whether Finance leaves one of a message's documents alone (`documents/leave-alone.ts`). Reading it costs a PDF read,
   * so it is read only when the answer may be yes: from the inbox or all received mail, or once the owner called any
   * supplier's invoice private. When kept, the reading is handed over to `documents/process.ts` so the file is read once.
   */
  private leaveAlone(run: Run, sender: string | null) {
    const db = this.services.db;
    const source = mailSourceRow(run.row, sender);
    const sources = [source];
    const allMail = fromAllMail(source);
    let worthReading: Promise<boolean> | null = null;
    const worth = async () => {
      run.anyPrivate ??= await anyPrivateSupplier(db, run.burrowId);
      return allMail || run.anyPrivate;
    };
    return async (
      file: StagedDocument,
      bytes: Uint8Array,
    ): Promise<{ leave: boolean; read: Extraction | null }> => {
      worthReading ??= worth();
      if (!(await worthReading)) return { leave: false, read: null };
      run.known ??= knownBusinesses(await routingAdministrations(db, run.burrowId));
      const read = await readDocumentBytes({ mediaType: file.mediaType, originalName: file.name }, bytes, {
        ...this.readDeps,
        known: run.known,
      });
      return { leave: (await leavesAlone(db, run.burrowId, sources, read)) !== null, read };
    };
  }

  private async record(
    run: Run,
    id: {
      messageId: string;
      rfcMessageId: string | null;
      sender?: string | null;
      receivedAt?: string | null;
    },
    status: 'stored' | 'retry' | 'gone' | 'no_documents' | 'skipped',
    attempts: number,
    staged: Staged[] = [],
  ): Promise<void> {
    const now = this.services.clock();
    const remembered: string[] = [];
    for (const s of staged) {
      if (s.read) {
        rememberExtraction(this.services, run.burrowId, s.staged.sha256, s.read);
        remembered.push(s.staged.sha256);
      }
    }
    let used = false;
    try {
      const res = await this.services.pipeline.commit(
        financeMailRecord,
        {
          sourceId: run.row.id,
          messageId: id.messageId.slice(0, 400),
          rfcMessageId: id.rfcMessageId ? id.rfcMessageId.slice(0, 998) : null,
          sender: id.sender ?? null,
          receivedAt: id.receivedAt ?? null,
          status,
          attempts,
          nextAttemptAt:
            status === 'retry' ? new Date(now.getTime() + retryDelayMs(attempts)).toISOString() : null,
          documents: staged.map((s) => ({
            staged: { token: s.staged.token, size: s.staged.size, sha256: s.staged.sha256 },
            mediaType: s.mediaType.slice(0, 100),
            name: s.name,
            attachmentId: s.attachmentId,
          })),
          readFrom: { connectionId: run.row.connectionId, folderId: run.row.folderId },
          basedOn: run.basedOn,
        },
        { burrowId: run.burrowId, actorId: run.actorId },
      );
      used = res.status === 'ok' && res.result.status !== 'no_source' && res.result.used;
      if (res.status === 'ok' && res.result.status === 'no_source') throw new StopRun();
    } finally {
      if (!used) {
        for (const sha256 of remembered) forgetExtraction(this.services, run.burrowId, sha256);
      }
      // Stored files were moved into the archive; what wasn't used goes.
      await this.discard(staged);
    }
  }

  private async discard(staged: readonly StagedDocument[]): Promise<void> {
    const archive = financeArchive(this.services);
    await Promise.all(staged.map((s) => archive.discard(s)));
  }
}

const intakes = new WeakMap<Services, FinanceMailIntake>();

/** The server's one mail intake. */
export function financeMailIntakeFor(services: Services): FinanceMailIntake {
  let intake = intakes.get(services);
  if (!intake) {
    intake = new FinanceMailIntake(services);
    intakes.set(services, intake);
  }
  return intake;
}
