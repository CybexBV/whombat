/**
 * How many of a file's rows one chunk of an import commits: a few hundred, so each chunk's command takes well under
 * a second while it holds the box's write lock.
 */
export const CHUNK_ROWS = {
  /** Accounts of an opening balance (or open items) compared and posted as one entry. */
  opening: 300,
  /** Accounts of an audit file's chart added to the administration's. */
  accounts: 200,
  /** Counterparties of open items found or made. */
  counterparties: 200,
  /** Bank lines. */
  bank: 300,
  /** Payroll runs, each with its draft. */
  payroll: 50,
  /** The accountant's month-end balances. */
  reference: 500,
} as const;

export type ChunkSizes = { [K in keyof typeof CHUNK_ROWS]: number };

/** The sizes an import runs with: the defaults, or one size for everything (tests cut small chunks). */
export function chunkSizes(rows: number): ChunkSizes {
  if (rows <= 0) return { ...CHUNK_ROWS };
  return { opening: rows, accounts: rows, counterparties: rows, bank: rows, payroll: rows, reference: rows };
}

/** The provider a payroll CSV's runs are kept under: the file doesn't name one. */
export const PAYROLL_PROVIDER = 'csv';
