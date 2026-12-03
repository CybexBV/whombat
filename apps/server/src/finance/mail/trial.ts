/**
 * A test run of a mailbox for Finance (docs/architecture/finance.md, "Mail intake"): reads the newest mail of the folders
 * the owner is about to add, the way the mail intake would, and keeps nothing. Each PDF and XML file is read in memory
 * and asked what Finance would do with it, by the intake's own rules: whether it is left alone
 * (`documents/leave-alone.ts`), its kind and which business routing gives it (`routing/facts.ts`), and whether Finance
 * has it already. Nothing is written: no document, no supplier, no record of a message, no event. A run lives in memory
 * on the box a while, for the owner's screen and the assistant to read; a restart forgets it. Root on the box (remote
 * help on Look and fix) lists the runs, starts one the same way and reads one of a run's files again through the root
 * socket (`managed/root-socket.ts`), to test a change without asking the owner.
 */
import { createHash } from 'node:crypto';
import {
  type DossierKind,
  FINANCE_MAIL_TRIAL_ITEMS_MAX,
  FINANCE_MAIL_TRIAL_MAILS,
  type FinanceMailTrial,
  type FinanceMailTrialBody,
  type FinanceMailTrialItem,
  type FinanceMailTrialReason,
  type InvoiceFields,
  mailFromAddress,
  newId,
} from '@whombat/core';
import { normalizeInvoiceNumber, routedAdministration } from '@whombat/core/finance';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { type PdfRead, readPdf } from '../../connectors/pdf-read';
import {
  ConnectionUnavailableError,
  GoogleApiError,
  MailFolderGoneError,
  type MailHeader,
  type MailHeaderAttachment,
  normalizeRfcMessageId,
} from '../../connectors/types';
import { financeAdministrations, financeDocuments } from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import type { Services } from '../../services';
import { financeMediaTypeOf } from '../archive';
import { MAIL_DOCUMENTS_MAX } from '../commands/mail';
import { findCounterparty } from '../counterparties';
import { leavesAlone, mailSourceRow, type SourceRow } from '../documents/leave-alone';
import { liveTwin, theirParty } from '../documents/plan';
import { type Extraction, knownBusinesses, type ReadDeps, readDocumentBytes } from '../documents/read';
import { loggedError } from '../log';
import { kindAndRouting, type RoutingAdministration, routingAdministrations } from '../routing/facts';
import { isDocumentAttachment, SCAN_PAGE } from './cursor';
import { ATTACHMENT_MAX_BYTES, isGone, isRefused } from './intake';
import { folderChoice, foldersOf, type OpenMailbox, openMailbox } from './mailbox';
import { ownerMailConnection } from './sources';

const DAY_MS = 24 * 3_600_000;
/** How far back a run looks for the newest mail: a quiet folder's last invoices are still within a year. */
const LOOK_BACK_MS = 365 * DAY_MS;
/** A run stops by itself after this long (a mailbox that hangs). */
const RUN_MAX_MS = 10 * 60_000;
/** How long a finished run stays to read. */
const KEEP_MS = 30 * 60_000;
/** The runs a box keeps at once (the owner's screen and the assistant may each have one); older ones go. */
const RUNS_PER_BOX = 3;
/**
 * The waits before asking the mailbox again while it says it is busy: Google's truncated exponential backoff, up to
 * 64 seconds, about two minutes in all. Gmail's rate limit outlasted 15 seconds on a 100-mail run.
 */
export const BUSY_WAITS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000];
/** The longest a run waits for the time a mailbox names to try again; a later time ends the waiting. */
const RETRY_AT_MAX_MS = 2 * 60_000;

/** A mailbox's answer that asks to try again in a moment: slow down (a rate limit), or a passing fault of its own. */
export function isBusy(err: unknown): boolean {
  return (
    err instanceof GoogleApiError &&
    (err.reason === 'rate_limited' || err.status === 408 || err.status >= 500)
  );
}

/**
 * How long to wait before asking a busy mailbox again: the schedule's wait, or until the time the mailbox named when
 * that is later. Null when that time is more than two minutes away: a test run doesn't wait that long.
 */
export function busyWait(err: unknown, scheduled: number, now: number): number | null {
  const at = err instanceof GoogleApiError ? err.limit.retryAt : null;
  if (!at) return scheduled;
  const until = at.getTime() - now;
  return until > RETRY_AT_MAX_MS ? null : Math.max(scheduled, until);
}

/**
 * A call to the mailbox, asked again after each of `waits` (or the later time the mailbox names) while it says it is
 * busy and `mayWait` allows the wait. Any other answer, and the last busy one, is thrown.
 */
export async function patiently<T>(
  call: () => Promise<T>,
  waits: readonly number[],
  sleep: (ms: number) => Promise<void>,
  mayWait: (ms: number) => boolean = () => true,
  now: () => number = Date.now,
): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await call();
    } catch (err) {
      const scheduled = waits[i];
      if (!isBusy(err) || scheduled === undefined) throw err;
      const wait = busyWait(err, scheduled, now());
      if (wait === null || !mayWait(wait)) throw err;
      await sleep(wait);
    }
  }
}

const sleepFor = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });

type Folder = FinanceMailTrialBody['folders'][number];

/** Where one listed file came from, so root can read it again (`explain`); beside the view, never in it. */
interface ItemRef {
  messageId: string;
  attachmentId: string | null;
  name: string;
  size: number;
  folder: Folder;
  sender: string | null;
}

interface Run {
  burrowId: string;
  /** What it was started with, so it can be started again the same way. */
  settings: FinanceMailTrialBody;
  provider: string;
  view: FinanceMailTrial;
  /** Per listed item (`view.items`, the same order), where its file came from. */
  refs: ItemRef[];
  startedAt: number;
  finishedAt: number | null;
  stopped: boolean;
  /** Whether a busy mailbox is waited for: not after it stayed busy through every wait, until it answers again. */
  patient: boolean;
  /** Settles when the run ends, however it ends. */
  ended: Promise<void>;
  end: () => void;
}

/** What a run has seen already, so a file or an invoice twice in its mail is said once. */
interface Seen {
  files: Set<string>;
  invoices: Set<string>;
}

const cut = (text: string | null | undefined, max: number): string | null =>
  text ? text.trim().slice(0, max) || null : null;

function receivedAt(header: MailHeader): number {
  const at = Date.parse(header.date);
  return Number.isFinite(at) ? at : 0;
}

/** A run's view before it read anything. */
function fresh(id: string): FinanceMailTrial {
  return {
    id: id as FinanceMailTrial['id'],
    status: 'reading',
    problem: null,
    mails: null,
    read: 0,
    withoutDocuments: 0,
    oldest: null,
    newest: null,
    counts: { in: 0, ask: 0, leftAlone: 0, known: 0, notTaken: 0 },
    items: [],
    more: 0,
  };
}

const COUNT_OF = {
  in: 'in',
  ask: 'ask',
  left_alone: 'leftAlone',
  known: 'known',
  not_taken: 'notTaken',
} as const satisfies Record<FinanceMailTrialItem['outcome'], keyof FinanceMailTrial['counts']>;

function add(run: Run, item: FinanceMailTrialItem, ref: ItemRef): void {
  run.view.counts[COUNT_OF[item.outcome]]++;
  if (run.view.items.length < FINANCE_MAIL_TRIAL_ITEMS_MAX) {
    run.view.items.push(item);
    run.refs.push(ref);
  } else run.view.more++;
}

/** A run as root sees it (the root socket): its view, and what it was started with. */
export interface TrialForRoot {
  burrowId: string;
  startedAt: string;
  finishedAt: string | null;
  settings: FinanceMailTrialBody;
  trial: FinanceMailTrial;
}

/** One file of a run read again, for root: where it came from, everything read from it, and what Finance makes of it. */
export interface TrialFileForRoot {
  item: FinanceMailTrialItem;
  mail: { messageId: string; folderId: string; sender: string | null };
  file: { name: string; size: number; mediaType: string; sha256: string };
  read: Pick<
    Extraction,
    'format' | 'extractor' | 'fields' | 'evidence' | 'pages' | 'pageCount' | 'problem'
  > & {
    /** A PDF's text as rows, the way the field reader takes it (`pdf-fields.ts`). */
    rows: string[];
  };
  kind: DossierKind | null;
  routing: ReturnType<typeof kindAndRouting>['routing'] | null;
  /** Why the intake would leave it alone, or null when it wouldn't. */
  leftAlone: string | null;
  /** The box's businesses, to read routing's ids by. */
  businesses: { id: string; name: string }[];
  /** The file itself, only when asked for. */
  contentBase64?: string;
}

/** A key for one invoice within a run: its kind, the other side as read, and its number. */
function invoiceKey(kind: DossierKind, fields: InvoiceFields, number: string): string {
  const party = theirParty(kind, fields);
  const who = party.vatId ?? party.registrationId ?? party.iban ?? party.name?.trim().toLowerCase() ?? '';
  return `${kind}|${who}|${number}`;
}

/** Every business named belongs to the box: a test run reads nothing for another box's ids. */
async function requireBusinesses(
  services: Services,
  burrowId: string,
  ids: readonly string[],
): Promise<void> {
  const wanted = [...new Set(ids)];
  const found = await services.db
    .select({ id: financeAdministrations.id })
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.burrowId, burrowId), inArray(financeAdministrations.id, wanted)));
  if (found.length !== wanted.length) throw notFound('Administration');
}

export class FinanceMailTrials {
  private readonly runs = new Map<string, Run>();

  constructor(
    private readonly services: Services,
    private readonly readDeps: ReadDeps = {},
    private readonly waits: readonly number[] = BUSY_WAITS_MS,
    private readonly sleep: (ms: number) => Promise<void> = sleepFor,
  ) {}

  /**
   * Checks the mailbox (the owner's own), its folders and the businesses, and starts reading in the background.
   * Answers the run's id; refusals (another person's mailbox, a folder that isn't there, signed out) come right away.
   */
  async start(burrowId: string, body: FinanceMailTrialBody): Promise<string> {
    const conn = await ownerMailConnection(this.services.db, burrowId, body.connectionId);
    await requireBusinesses(
      this.services,
      burrowId,
      body.folders.flatMap((f) => f.administrationIds),
    );
    const listed = new Set((await foldersOf(this.services, conn)).map((f) => folderChoice(f).id));
    if (body.folders.some((f) => !listed.has(f.folderId))) throw notFound('Mail folder');
    const mailbox = await openMailbox(this.services, conn);
    const folders = new Map<string, Folder>();
    for (const f of body.folders) if (!folders.has(f.folderId)) folders.set(f.folderId, f);

    this.prune(burrowId);
    const id = newId('financeMailTrial');
    let end = () => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    const run: Run = {
      burrowId,
      settings: structuredClone(body),
      provider: conn.provider,
      view: fresh(id),
      refs: [],
      startedAt: this.now(),
      finishedAt: null,
      stopped: false,
      patient: true,
      ended,
      end,
    };
    this.runs.set(id, run);
    this.services.background.run('finance mail trial', () =>
      this.read(run, conn.provider, mailbox, [...folders.values()]),
    );
    return id;
  }

  /** A run of this box as it stands, or null when there is none (another box's, long finished, or the box restarted). */
  view(burrowId: string, id: string): FinanceMailTrial | null {
    const run = this.runs.get(id);
    if (!run || run.burrowId !== burrowId) return null;
    const v = run.view;
    return { ...v, counts: { ...v.counts }, items: [...v.items] };
  }

  /** Waits until the run ends or `ms` passed, whichever comes first (the assistant's call waits a while). */
  async waitFor(burrowId: string, id: string, ms: number): Promise<void> {
    const run = this.runs.get(id);
    if (!run || run.burrowId !== burrowId || run.finishedAt !== null) return;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
      timer.unref?.();
    });
    try {
      await Promise.race([run.ended, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Every run the box holds now, the newest first, with what each was started with (root's view). */
  list(): (TrialForRoot & { id: string })[] {
    return [...this.runs.entries()]
      .sort(([, a], [, b]) => b.startedAt - a.startedAt)
      .map(([id, run]) => ({ id, ...this.forRoot(run) }));
  }

  /** One run for root, whichever box's; null when there is none. */
  forRootOf(id: string): TrialForRoot | null {
    const run = this.runs.get(id);
    return run ? this.forRoot(run) : null;
  }

  private forRoot(run: Run): TrialForRoot {
    return {
      burrowId: run.burrowId,
      startedAt: new Date(run.startedAt).toISOString(),
      finishedAt: run.finishedAt === null ? null : new Date(run.finishedAt).toISOString(),
      settings: structuredClone(run.settings),
      trial: this.view(run.burrowId, run.view.id) as FinanceMailTrial,
    };
  }

  /**
   * One of a run's files (`n` counts from 0 in its items) read again from the mailbox, with everything Finance reads
   * from it and what it would do with it; null when the run or the item isn't there (any more). Nothing is written.
   */
  async explain(id: string, n: number, opts: { bytes?: boolean } = {}): Promise<TrialFileForRoot | null> {
    const run = this.runs.get(id);
    const item = run?.view.items[n];
    const ref = run?.refs[n];
    if (!run || !item || !ref) return null;
    const base = {
      item,
      mail: { messageId: ref.messageId, folderId: ref.folder.folderId, sender: ref.sender },
    };
    if (!ref.attachmentId) throw notFound('File');
    const conn = await ownerMailConnection(this.services.db, run.burrowId, run.settings.connectionId);
    const { workspace, token } = await openMailbox(this.services, conn);
    const file = await patiently(
      () =>
        workspace.mailAttachment(token, {
          messageId: ref.messageId,
          attachmentId: ref.attachmentId as string,
        }),
      this.waits,
      this.sleep,
    );
    const bytes = Buffer.from(file.contentBase64, 'base64');
    const admins = await routingAdministrations(this.services.db, run.burrowId);
    let reply: PdfRead | null = null;
    const deps: ReadDeps = {
      known: knownBusinesses(admins),
      readPdf: async (b, max) => {
        reply = await (this.readDeps.readPdf ?? readPdf)(b, max);
        return reply;
      },
    };
    const mediaType = financeMediaTypeOf(bytes, ref.name);
    const read = await readDocumentBytes({ mediaType, originalName: ref.name }, bytes, deps);
    const source = mailSourceRow(
      { provider: run.provider, folderId: ref.folder.folderId, adminIds: ref.folder.administrationIds },
      ref.sender,
    );
    const facts = read.fields ? kindAndRouting(read.fields, admins, [source]) : null;
    const answered = reply as PdfRead | null;
    const rows = answered?.ok ? (answered.pageRows ?? []) : [];
    return {
      ...base,
      file: {
        name: ref.name,
        size: bytes.length,
        mediaType,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      },
      read: {
        format: read.format,
        extractor: read.extractor,
        fields: read.fields,
        evidence: read.evidence,
        pages: read.pages,
        pageCount: read.pageCount,
        problem: read.problem,
        rows,
      },
      kind: facts?.kind ?? null,
      routing: facts?.routing ?? null,
      leftAlone: await leavesAlone(this.services.db, run.burrowId, [source], read),
      businesses: admins.map((a) => ({ id: a.id, name: a.legalName })),
      ...(opts.bytes ? { contentBase64: bytes.toString('base64') } : {}),
    };
  }

  /** Stops a run; what it read so far stays to see. False when there is none. */
  stop(burrowId: string, id: string): boolean {
    const run = this.runs.get(id);
    if (!run || run.burrowId !== burrowId) return false;
    run.stopped = true;
    return true;
  }

  private now(): number {
    return this.services.clock().getTime();
  }

  /**
   * A call to the mailbox that waits while it is busy (`patiently`), never past the run's end. A run whose mailbox
   * stayed busy through every wait asks without waiting until the mailbox answers again, so it ends instead of hanging.
   */
  private async patiently<T>(run: Run, call: () => Promise<T>): Promise<T> {
    const deadline = run.startedAt + RUN_MAX_MS;
    try {
      const value = await patiently(
        call,
        run.patient ? this.waits : [],
        this.sleep,
        (ms) => !run.stopped && this.now() + ms <= deadline,
        () => this.now(),
      );
      run.patient = true;
      return value;
    } catch (err) {
      if (isBusy(err)) run.patient = false;
      throw err;
    }
  }

  /** Forgets runs finished a while ago, and stops this box's oldest so a new one keeps it at `RUNS_PER_BOX`. */
  private prune(burrowId: string): void {
    const now = this.now();
    for (const [id, run] of this.runs)
      if (run.finishedAt !== null && now - run.finishedAt > KEEP_MS) this.runs.delete(id);
    const mine = [...this.runs.entries()]
      .filter(([, r]) => r.burrowId === burrowId)
      .sort(([, a], [, b]) => a.startedAt - b.startedAt);
    for (const [id, run] of mine.slice(0, Math.max(0, mine.length - (RUNS_PER_BOX - 1)))) {
      run.stopped = true;
      this.runs.delete(id);
    }
  }

  private async read(
    run: Run,
    provider: string,
    mailbox: OpenMailbox,
    folders: readonly Folder[],
  ): Promise<void> {
    const deadline = run.startedAt + RUN_MAX_MS;
    try {
      const mails = await this.newestMail(run, mailbox, folders);
      run.view.mails = mails.length;
      const times = mails.map((m) => receivedAt(m.header)).filter((t) => t > 0);
      if (times.length) {
        run.view.newest = new Date(Math.max(...times)).toISOString();
        run.view.oldest = new Date(Math.min(...times)).toISOString();
      }
      const admins = await routingAdministrations(this.services.db, run.burrowId);
      const seen: Seen = { files: new Set(), invoices: new Set() };
      for (const mail of mails) {
        if (run.stopped || this.now() > deadline) {
          run.stopped = true;
          break;
        }
        await this.readMail(run, provider, mailbox, mail.header, mail.folder, admins, seen);
        run.view.read++;
      }
      run.view.status = run.stopped ? 'stopped' : 'done';
    } catch (err) {
      run.view.status = 'failed';
      run.view.problem =
        err instanceof MailFolderGoneError
          ? 'folder_gone'
          : err instanceof ConnectionUnavailableError
            ? 'needs_reconnect'
            : 'unavailable';
      this.services.log.warn(
        { problem: run.view.problem, read: run.view.read, err: loggedError(err) },
        'finance mail: a test run stopped',
      );
    } finally {
      run.finishedAt = this.now();
      run.end();
      this.services.log.info(
        { status: run.view.status, mails: run.view.read, ...run.view.counts },
        'finance mail: a test run finished',
      );
    }
  }

  /** The newest mail over the folders (at most `FINANCE_MAIL_TRIAL_MAILS`, the newest first), each once. */
  private async newestMail(
    run: Run,
    { reader, token }: OpenMailbox,
    folders: readonly Folder[],
  ): Promise<{ header: MailHeader; folder: Folder }[]> {
    const since = new Date(this.now() - LOOK_BACK_MS);
    const found = new Map<string, { header: MailHeader; folder: Folder }>();
    for (const folder of folders) {
      let pageToken: string | null = null;
      let listed = 0;
      do {
        const page = await this.patiently(run, () =>
          reader.folderPage(token, folder.folderId, { since, pageToken, limit: SCAN_PAGE }),
        );
        for (const header of page.headers) {
          listed++;
          // The same mail in two folders (the inbox and all received mail) is read once, for the first folder.
          const key = normalizeRfcMessageId(header.messageId) ?? `id:${header.id}`;
          if (!found.has(key)) found.set(key, { header, folder });
        }
        pageToken = page.nextPageToken;
      } while (pageToken && listed < FINANCE_MAIL_TRIAL_MAILS && !run.stopped);
    }
    return [...found.values()]
      .sort((a, b) => receivedAt(b.header) - receivedAt(a.header))
      .slice(0, FINANCE_MAIL_TRIAL_MAILS);
  }

  /** One mail: each of its PDF and XML files fetched into memory and judged; a mail without any is only counted. */
  private async readMail(
    run: Run,
    provider: string,
    { reader, workspace, token }: OpenMailbox,
    header: MailHeader,
    folder: Folder,
    admins: readonly RoutingAdministration[],
    seen: Seen,
  ): Promise<void> {
    let attachments = header.attachments;
    if (attachments === null)
      attachments =
        (await this.patiently(run, () => reader.folderMessage(token, folder.folderId, header.id)))
          ?.attachments ?? [];
    const documents = attachments.filter(isDocumentAttachment).slice(0, MAIL_DOCUMENTS_MAX);
    if (documents.length === 0) {
      run.view.withoutDocuments++;
      return;
    }
    const sender = mailFromAddress(header.from)?.toLowerCase().slice(0, 320) || null;
    const source = mailSourceRow(
      { provider, folderId: folder.folderId, adminIds: folder.administrationIds },
      sender,
    );
    const at = receivedAt(header);
    for (const a of documents) {
      const ref: ItemRef = {
        messageId: header.id,
        attachmentId: a.id || null,
        name: a.name || 'document',
        size: a.size,
        folder,
        sender,
      };
      const item: FinanceMailTrialItem = {
        outcome: 'not_taken',
        reason: null,
        receivedAt: at ? new Date(at).toISOString() : null,
        sender: cut(sender, 200),
        subject: cut(header.subject, 200) ?? '',
        fileName: cut(a.name, 200) ?? 'document',
        kind: null,
        party: null,
        invoiceNumber: null,
        issueDate: null,
        total: null,
        currency: null,
        administrationIds: [],
      };
      const bytes = await this.fetch(run, token, workspace, header, a);
      if (typeof bytes === 'string') add(run, { ...item, reason: bytes }, ref);
      else
        add(
          run,
          await this.judge(run.burrowId, item, a.name || 'document', bytes, source, admins, seen),
          ref,
        );
    }
  }

  /**
   * An attachment's bytes, or why Finance couldn't take it. A busy mailbox is waited for; one that signed out ends the
   * run.
   */
  private async fetch(
    run: Run,
    token: string,
    workspace: OpenMailbox['workspace'],
    header: MailHeader,
    a: MailHeaderAttachment,
  ): Promise<Buffer | FinanceMailTrialReason> {
    if (!a.id) return 'refused';
    if (a.size > ATTACHMENT_MAX_BYTES) return 'too_large';
    try {
      const id = { messageId: header.id, attachmentId: a.id };
      const file = await this.patiently(run, () => workspace.mailAttachment(token, id));
      const bytes = Buffer.from(file.contentBase64, 'base64');
      if (bytes.length === 0) return 'refused';
      return bytes.length > ATTACHMENT_MAX_BYTES ? 'too_large' : bytes;
    } catch (err) {
      if (err instanceof ConnectionUnavailableError) throw err;
      if (isGone(err) || isRefused(err)) return 'refused';
      this.services.log.warn({ err: loggedError(err) }, 'finance mail: a test run couldn’t fetch a file');
      return 'failed';
    }
  }

  /**
   * What Finance would do with one file, in the intake's order: left alone, then a file it has, then what reading it
   * into a dossier would give (a business, or a question which; the same invoice again is a copy).
   */
  private async judge(
    burrowId: string,
    item: FinanceMailTrialItem,
    name: string,
    bytes: Buffer,
    source: SourceRow,
    admins: readonly RoutingAdministration[],
    seen: Seen,
  ): Promise<FinanceMailTrialItem> {
    const db = this.services.db;
    const read = await readDocumentBytes(
      { mediaType: financeMediaTypeOf(bytes, name), originalName: name },
      bytes,
      { ...this.readDeps, known: knownBusinesses(admins) },
    );
    const fields = read.fields;
    const facts = fields ? kindAndRouting(fields, admins, [source]) : null;
    const shown: FinanceMailTrialItem =
      fields && facts
        ? {
            ...item,
            kind: facts.kind,
            party: cut(theirParty(facts.kind, fields).name, 200),
            invoiceNumber: cut(fields.invoiceNumber, 100),
            issueDate: fields.issueDate,
            total: fields.totalGross ?? fields.amountDue,
            currency: fields.currency,
          }
        : item;

    const left = await leavesAlone(db, burrowId, [source], read);
    if (left)
      return {
        ...shown,
        outcome: 'left_alone',
        reason: left === 'private' ? 'private' : fields ? 'not_invoice' : 'no_text',
      };

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (seen.files.has(sha256) || (await this.stored(burrowId, sha256)))
      return { ...shown, outcome: 'known', reason: 'same_file' };
    seen.files.add(sha256);

    if (!fields || !facts) return { ...shown, outcome: 'in', reason: 'unreadable' };
    const { kind, routing } = facts;
    const adminId = routedAdministration(routing);
    const number = normalizeInvoiceNumber(fields.invoiceNumber);
    if (number) {
      const key = invoiceKey(kind, fields, number);
      if (
        seen.invoices.has(key) ||
        (adminId && (await this.liveCopy(burrowId, adminId, kind, fields, number)))
      )
        return { ...shown, outcome: 'known', reason: 'same_invoice' };
      seen.invoices.add(key);
    }
    if (routing.decision === 'ask')
      return { ...shown, outcome: 'ask', reason: routing.reason, administrationIds: routing.candidates };
    return { ...shown, outcome: 'in', administrationIds: adminId ? [adminId] : [] };
  }

  /** Whether the archive holds these bytes already. */
  private async stored(burrowId: string, sha256: string): Promise<boolean> {
    const [hit] = await this.services.db
      .select({ one: sql`1` })
      .from(financeDocuments)
      .where(and(eq(financeDocuments.burrowId, burrowId), eq(financeDocuments.sha256, sha256)))
      .limit(1);
    return hit !== undefined;
  }

  /** Whether the business has this invoice already: the same supplier (or customer), kind and number, live. */
  private async liveCopy(
    burrowId: string,
    adminId: string,
    kind: DossierKind,
    fields: InvoiceFields,
    number: string,
  ): Promise<boolean> {
    const party = theirParty(kind, fields);
    const found = await findCounterparty(this.services.db, burrowId, {
      name: party.name?.trim() ?? '',
      vatId: party.vatId,
      registrationId: party.registrationId,
      iban: party.iban,
      country: party.address?.country ?? null,
    });
    if (!found) return false;
    const twin = await liveTwin(this.services.db, {
      id: '',
      burrowId,
      adminId,
      counterpartyId: found.id,
      kind,
      invoiceNumberNorm: number,
    });
    return twin !== null;
  }
}

const trials = new WeakMap<Services, FinanceMailTrials>();

/** The server's test runs of mailboxes. */
export function financeMailTrialsFor(services: Services, readDeps?: ReadDeps): FinanceMailTrials {
  let found = trials.get(services);
  if (!found) {
    found = new FinanceMailTrials(services, readDeps);
    trials.set(services, found);
  }
  return found;
}
