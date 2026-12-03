/**
 * The original of the bank link's statements (docs/architecture/finance.md, “The bank link”): Ponto's answers as they
 * came, kept in the archive like a statement file, with the few facts that say which days they were read into. Read
 * again only by this reader, never by the CAMT reader: it gives the same statements, line for line, that the link
 * stored from them, so the import's guards can weigh a later file against every line of them.
 */
import type { FinanceDate } from '@whombat/core';
import { FinanceDate as FinanceDateSchema } from '@whombat/core';
import { z } from 'zod';
import type { CamtFile } from '../formats/camt053';
import { dayStatements, readLines } from './days';
import { readAccount, readTransactions } from './ponto-read';

/** What the archived file says it is. */
export const BANK_LINK_FILE = 'whombat-bank-link/1';

const Envelope = z.object({
  format: z.literal(BANK_LINK_FILE),
  provider: z.literal('ponto'),
  readAt: z.string().datetime(),
  statements: z.object({
    iban: z.string().min(1).max(40),
    currency: z.string().regex(/^[A-Z]{3}$/),
    from: FinanceDateSchema,
    through: FinanceDateSchema,
    opening: z.number().int(),
    /** Whether the bank's balance agreed as it is, or less its pending lines. */
    balance: z.enum(['booked', 'with_pending']),
    /**
     * Whether Ponto's `internalReference` was taken as the bank's own reference when the days were read
     * (`PONTO_REFERENCE_IS_BANKS` then); a file without it was read with it off.
     */
    referenceIsBanks: z.boolean().optional(),
  }),
  /** Ponto's answers, each as the text it sent: the account, and the pages of its booked and pending lines. */
  answers: z.object({
    account: z.string(),
    transactions: z.array(z.string()),
    pending: z.array(z.string()),
  }),
});
export type BankLinkEnvelope = z.infer<typeof Envelope>;

/** The archived file of one pass for one account. */
export function bankLinkFile(envelope: BankLinkEnvelope): Uint8Array {
  // The mark first, so the file is known by its first bytes (`isBankLinkFile`).
  const { format, ...rest } = envelope;
  return new TextEncoder().encode(JSON.stringify({ format, ...rest }));
}

/** The file's name in the archive: its days, never its account. */
export const bankLinkFileName = (from: FinanceDate, through: FinanceDate): string =>
  `bank-link-${from}-${through}.json`;

const MARK = new TextEncoder().encode(`{"format":"${BANK_LINK_FILE}"`);

/** Whether stored bytes are the link's file (it starts with its mark): the CAMT reader never sees them. */
export function isBankLinkFile(bytes: Uint8Array): boolean {
  if (bytes.length < MARK.length) return false;
  for (let i = 0; i < MARK.length; i++) if (bytes[i] !== MARK[i]) return false;
  return true;
}

/** The statements a stored link file holds, as the link stored them; null when it can't be read so. */
export function readBankLinkFile(bytes: Uint8Array): CamtFile | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  const read = Envelope.safeParse(parsed);
  if (!read.success) return null;
  const { statements: s, answers } = read.data;
  const account = readAccount(answers.account);
  if (!account) return null;
  const pages = answers.transactions.map((raw) => readTransactions(raw));
  if (pages.some((p) => p === null)) return null;
  const { lines } = readLines(
    pages.flatMap((p) => p?.transactions ?? []),
    s.currency,
  );
  const statements = dayStatements(
    s.iban,
    s.currency,
    lines,
    s.from,
    s.through,
    s.opening,
    s.referenceIsBanks ?? false,
  );
  if (!statements) return null;
  return { messageId: `ponto:${account.id}:${read.data.readAt}`, statements };
}
