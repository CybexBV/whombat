/**
 * One chunk of a running import, as the runner hands it to `finance_import_chunk` (`../commands/imports.ts`): the rows
 * the runner read from the file outside the lock, a few hundred at a time, in the shape the chunk writes them.
 */
import {
  AccountType,
  FinanceDate,
  type ImportPreview,
  type ImportProblem,
  MinorAmount,
  PeriodKey,
  VatRubric,
} from '@whombat/core';
import { z } from 'zod';
import { REFERENCE_CODE_MAX } from './reference-balances';

const Code = z.string().min(1).max(20);
const Day = FinanceDate;

const CounterpartyFactsIn = z.object({
  name: z.string().min(1).max(200),
  vatId: z.string().max(40).nullable().optional(),
  registrationId: z.string().max(40).nullable().optional(),
  iban: z.string().max(40).nullable().optional(),
  country: z.string().max(2).nullable().optional(),
});

const ItemKeyIn = z.object({ code: Code, ref: z.string().min(1).max(140) });

/** The two parts of an opening balance, each posted in ranges of its own: the accounts' balances and the open items. */
export const OpeningPart = z.enum(['balances', 'items']);
export type OpeningPart = z.infer<typeof OpeningPart>;

export const OpeningBalancesWork = z.object({
  lo: Code.nullable(),
  hi: Code.nullable(),
  figures: z
    .array(z.object({ accountCode: Code, name: z.string().max(200).nullable(), amount: MinorAmount }))
    .max(2000),
});

export const OpeningItemsWork = z.object({
  lo: ItemKeyIn.nullable(),
  hi: ItemKeyIn.nullable(),
  figures: z
    .array(
      z.object({
        accountCode: Code,
        itemRef: z.string().min(1).max(140),
        counterpartyId: z.string().min(1).max(40),
        invoiceNumber: z.string().max(80),
        dueDate: Day.nullable().optional(),
        amount: MinorAmount,
      }),
    )
    .max(2000),
});

/** The most statement heads and lines one bank chunk's command takes: a file is cut on both (`camtChunks`). */
export const BANK_CHUNK_STATEMENTS = 500;
export const BANK_CHUNK_LINES = 2000;

export const StatementHead = z.object({
  /** Whether this is the statement's first chunk (it is counted once). */
  first: z.boolean(),
  ref: z.string().min(1).max(80),
  iban: z.string().min(1).max(40),
  currency: z.string().regex(/^[A-Z]{3}$/),
  fromDate: Day,
  toDate: Day,
  /** The statement's own start and end times (ISO instants), when its file gives them. */
  fromAt: z.string().datetime().nullable().optional(),
  toAt: z.string().datetime().nullable().optional(),
  /** Whether the end time was written without a zone (`CamtStatement.toLocal`); absent when not known. */
  toLocal: z.boolean().nullable().optional(),
  openingBalance: MinorAmount,
  closingBalance: MinorAmount,
  /** The statement's own lines in the file, counted and added up (whatever an earlier statement brought already). */
  linesInFile: z.number().int().min(0),
  linesTotal: MinorAmount,
  /** What the statement says, whole: its figures and every one of its lines (`statementFingerprint`). */
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  /**
   * A copy of a statement the file holds before it (the same account, reference and fingerprint): counted as there
   * already, with its lines. Absent on every other statement.
   */
  repeat: z.boolean().optional(),
  /**
   * What the preview weighed the statement's lines against (`evidenceOf`: the other statements over its days). A chunk
   * takes the preview's answers (`repeat` on its lines) only while it is still so; absent, as if there were none.
   */
  evidence: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

export const BankLineIn = z.object({
  /** The statement's place in the chunk's `statements`. */
  statement: z.number().int().min(0),
  bookingDate: Day,
  valueDate: Day.nullable(),
  amount: MinorAmount,
  currency: z.string().regex(/^[A-Z]{3}$/),
  counterpartyName: z.string().max(200).nullable(),
  counterpartyIban: z.string().max(40).nullable(),
  description: z.string().max(500),
  endToEndId: z.string().max(80).nullable(),
  bankRef: z.string().max(80).nullable(),
  lineHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** Its count among the statement's identical lines before it (the count in its hash). */
  occurrence: z.number().int().min(0),
  /**
   * Its count among the statement's lines of the same movement before it (`movementKey`: one bank reference, day and
   * amount). Absent on a chunk cut before it was kept: its `occurrence`.
   */
  movementOccurrence: z.number().int().min(0).optional(),
  /** Its place among the statement's entries, from 1, as a problem names it. */
  position: z.number().int().min(1).optional(),
  /** The preview found another statement brought this movement already: it is skipped, never stored twice. */
  repeat: z.boolean().optional(),
  /** How many payments the statement entry holds (>1 for a known batch); absent or null otherwise. */
  transactionCount: z.number().int().min(2).nullable().optional(),
  /** A line the bank link read: the provider's id for it and the bank's reference as the provider gives it. */
  providerTxId: z.string().min(1).max(80).nullable().optional(),
  providerRef: z.string().max(80).nullable().optional(),
});

/** The most lines one payroll run may have: a run is stored whole in one chunk, so the preview refuses a longer one. */
export const PAYROLL_RUN_LINES_MAX = 2000;

export const PayrollRunIn = z.object({
  runRef: z.string().min(1).max(80),
  /** The line of the file the run starts on: names the run in a problem when its reference doesn't fit. */
  line: z.number().int().min(1).optional(),
  period: PeriodKey,
  lines: z
    .array(
      z.object({
        /** The provider's own account for the line. */
        accountCode: Code.nullable().optional(),
        description: z.string().max(200),
        debit: MinorAmount,
        credit: MinorAmount,
      }),
    )
    .max(PAYROLL_RUN_LINES_MAX),
});

/** A chunk of bank statements and their lines (a statement file's, or the bank link's days). */
export const BankChunkWork = z.object({
  type: z.literal('bank'),
  statements: z.array(StatementHead).max(BANK_CHUNK_STATEMENTS),
  lines: z.array(BankLineIn).max(BANK_CHUNK_LINES),
});
export type BankChunkWork = z.infer<typeof BankChunkWork>;

export const ChunkWork = z.discriminatedUnion('type', [
  /** Accounts of the file's chart the administration lacks. */
  z.object({
    type: z.literal('accounts'),
    accounts: z
      .array(
        z.object({
          code: Code,
          name: z.string().min(1).max(200),
          type: AccountType,
          rgsCode: z.string().max(40).nullable(),
        }),
      )
      .max(500),
  }),
  /** Counterparties of the open items, found or made before the items name them. */
  z.object({ type: z.literal('counterparties'), facts: z.array(CounterpartyFactsIn).max(500) }),
  /** A range of an opening balance's accounts, of its open items, or both. */
  z.object({
    type: z.literal('opening'),
    date: Day,
    balances: OpeningBalancesWork.nullable(),
    items: OpeningItemsWork.nullable(),
    /**
     * The parts of the file's opening whose last range comes after this chunk, a part not started yet included: a
     * chunk that posts keeps each of them recorded as half posted. Absent on a chunk cut before it was kept.
     */
    due: z.array(OpeningPart).max(2).optional(),
  }),
  /** The accountant's month-end balances; the first chunk clears the months the file covers. */
  z.object({
    type: z.literal('reference_balances'),
    clear: z.object({ from: Day, to: Day }).nullable(),
    /** The months the file covers, on every chunk: a later one checks nobody else's figures came in there since. */
    span: z.object({ from: Day, to: Day }),
    rows: z
      .array(
        z.object({
          periodEnd: Day,
          /** As the accountant's file writes it: compared only by this exact code, so wider than Whombat's own. */
          accountCode: z.string().min(1).max(REFERENCE_CODE_MAX),
          accountName: z.string().max(200).nullable(),
          rgsCode: z.string().max(40).nullable(),
          balance: MinorAmount,
        }),
      )
      .max(2000),
  }),
  /** The accountant's VAT return for a period, replacing an earlier import of it. */
  z.object({
    type: z.literal('reference_vat'),
    period: PeriodKey,
    rows: z
      .array(z.object({ rubric: VatRubric, base: MinorAmount.nullable(), vat: MinorAmount.nullable() }))
      .max(100),
  }),
  /** Bank statements and their lines. */
  BankChunkWork,
  /** Payroll runs, each stored once with one draft proposal. */
  z.object({ type: z.literal('payroll'), runs: z.array(PayrollRunIn).max(200) }),
]);
export type ChunkWork = z.infer<typeof ChunkWork>;

/** The most changed payroll runs a preview kept before `payrollSaid` may name (`payrollChanged`). */
export const PAYROLL_CHANGED_MAX = 5000;

/** The most problems a preview keeps and shows (the contract's cap). */
export const PROBLEMS_MAX = 200;

/**
 * What an import's preview read besides the business's version, which running it and each of its chunks need
 * unchanged: a change in between would write something else than the preview showed.
 */
export const ImportDepends = z.object({
  /** The bank accounts the statements go to, by IBAN: each one's ledger account and currency as the preview read. */
  bankAccounts: z
    .array(
      z.object({
        iban: z.string().min(1).max(40),
        id: z.string().min(1).max(80),
        accountId: z.string().min(1).max(80),
        currency: z.string().regex(/^[A-Z]{3}$/),
      }),
    )
    .max(500)
    .optional(),
  /**
   * The opening of the books' first day as the preview compared the file with (`openingRevision`), and its
   * receivables' due dates as other imports left them (`openingDatesRevision`; absent on a preview made before they
   * were kept, which then isn't checked for them).
   */
  opening: z
    .object({
      date: Day,
      revision: z.number().int().min(0),
      dates: z.number().int().min(0).optional(),
    })
    .optional(),
  /**
   * The order a bank statement file's statements are cut into chunks in (`StatementOrder`): `times`, by their days and
   * then the bank's times. Absent on a preview made before it was kept, whose run an earlier release may have started:
   * by their days only, so it goes on at the chunk it stopped at.
   */
  statementOrder: z.literal('times').optional(),
  /**
   * The payroll runs, by their full references, whose warning that they were imported before with another period or
   * other lines the preview's list shows (one each): a chunk leaves exactly these as they were. A run found changed
   * under the lock that isn't here wasn't said.
   */
  payrollSaid: z.array(z.string().min(1).max(80)).max(PROBLEMS_MAX).optional(),
  /**
   * What a preview kept before `payrollSaid`: the changed runs, which its list may say in words two long references
   * share. Read only where the words name one run (`saidRuns`); otherwise the preview is read again.
   */
  payrollChanged: z.array(z.string().min(1).max(80)).max(PAYROLL_CHANGED_MAX).optional(),
});
export type ImportDepends = z.infer<typeof ImportDepends>;

/** A chunk with how many of the file's rows it carries (for the import's progress). */
export interface Chunk {
  work: ChunkWork;
  rows: number;
}

/** What chunks add up to; kept in the import's progress until it is done. */
export interface ImportCounts {
  entries: number;
  accountsAdded: number;
  openItems: number;
  statements: number;
  statementsSkipped: number;
  bankLines: number;
  bankLinesSkipped: number;
  payrollRuns: number;
  payrollRunsSkipped: number;
  payrollRunsChanged: number;
  proposals: number;
  referenceRows: number;
}

export const NO_COUNTS: ImportCounts = {
  entries: 0,
  accountsAdded: 0,
  openItems: 0,
  statements: 0,
  statementsSkipped: 0,
  bankLines: 0,
  bankLinesSkipped: 0,
  payrollRuns: 0,
  payrollRunsSkipped: 0,
  payrollRunsChanged: 0,
  proposals: 0,
  referenceRows: 0,
};

export function addCounts(a: ImportCounts, b: Partial<ImportCounts>): ImportCounts {
  const out = { ...a };
  for (const key of Object.keys(NO_COUNTS) as (keyof ImportCounts)[]) out[key] = a[key] + (b[key] ?? 0);
  return out;
}

/** What a running import keeps in `progress.next`: where to continue, who ran it, what it did so far. */
export interface ImportNext {
  chunk: number;
  /** The person who ran it: its chunks are committed and its bookings approved as them. */
  ranBy: string | null;
  /** Rows per chunk, fixed when it started, so a restart cuts the same chunks. */
  chunkRows: number;
  counts: ImportCounts;
  entryIds: string[];
  /** What the preview was asked besides the file (the VAT period). */
  options: { period?: string | null };
  /**
   * The business's version its preview was read against, moved on only by the import's own chart chunks. Running it,
   * and each chunk, needs the business still at it: a change to its settings or chart in between asks for a new
   * preview. Absent on imports previewed before this was kept.
   */
  basis?: number;
  /** How many times it was started: part of the keys its opening entries are posted under. */
  attempt: number;
  /** The business's last entry number when this run started: another import's opening after it stops this one. */
  floor?: number;
  /**
   * Each payroll run an earlier release's import stored, by its reference: the run's fingerprint. A run keeps its own
   * now (`finance_payroll_runs.fingerprint`); this is read only for a run stored without one.
   */
  runHashes?: Record<string, string>;
  /** What the preview read besides the business's version (absent on imports previewed before it was kept). */
  depends?: ImportDepends;
}

export function importNext(raw: unknown): ImportNext {
  const n = (raw ?? {}) as Partial<ImportNext>;
  return {
    chunk: n.chunk ?? 0,
    ranBy: n.ranBy ?? null,
    chunkRows: n.chunkRows ?? 0,
    counts: { ...NO_COUNTS, ...(n.counts ?? {}) },
    entryIds: n.entryIds ?? [],
    options: n.options ?? {},
    ...(n.basis === undefined ? {} : { basis: n.basis }),
    attempt: n.attempt ?? 0,
    ...(n.floor === undefined ? {} : { floor: n.floor }),
    ...(n.runHashes === undefined ? {} : { runHashes: n.runHashes }),
    ...(n.depends === undefined ? {} : { depends: n.depends }),
  };
}

/**
 * Problems in the order a preview shows them, cut at what it keeps: the blocking ones first (why it can't run), then
 * `said`, the ones running it relies on having shown (a changed payroll run it leaves as it was), then the rest.
 * Each group keeps its own order.
 */
export function shownProblems(
  problems: readonly ImportProblem[],
  said: readonly ImportProblem[] = [],
): ImportProblem[] {
  const all = [...problems, ...said];
  return [
    ...all.filter((p) => p.blocking),
    ...said.filter((p) => !p.blocking),
    ...problems.filter((p) => !p.blocking),
  ].slice(0, PROBLEMS_MAX);
}

/**
 * A preview with every count it doesn't set at zero; problems in the order they are shown, capped as the contract
 * caps them.
 */
export function previewOf(parts: {
  from?: string | null;
  to?: string | null;
  counts?: Partial<ImportPreview['counts']>;
  totals?: ImportPreview['totals'];
  problems: readonly ImportProblem[];
  /** Problems running the import relies on having shown: they come before every other warning. */
  said?: readonly ImportProblem[];
  bank?: ImportPreview['bank'];
}): ImportPreview {
  return {
    from: parts.from ?? null,
    to: parts.to ?? null,
    counts: {
      accounts: 0,
      accountsNew: 0,
      entries: 0,
      lines: 0,
      openItems: 0,
      statements: 0,
      bankLines: 0,
      bankLinesNew: 0,
      payrollRuns: 0,
      ...parts.counts,
    },
    totals: parts.totals ?? { debit: 0, credit: 0 },
    problems: shownProblems(parts.problems, parts.said),
    bank: parts.bank ?? null,
  };
}
