/**
 * The readers of the accountant's files (see `types.ts`). Stand-ins until the readers are built: every file reads as
 * `other`, unread, and no ZIP is accepted.
 */
import type { AccountantFileInput, AccountantRead, AccountantZipReview } from './types';

export type * from './types';

export async function readAccountantFile(input: AccountantFileInput): Promise<AccountantRead> {
  void input;
  return {
    kind: 'other',
    topic: 'other',
    role: 'attachment',
    readSource: null,
    sure: false,
    period: null,
    fiscalYear: null,
    reference: null,
    stampedAt: null,
    identifiers: { vatNumbers: [], rsins: [], kvks: [], names: [], privatePerson: false },
    facts: [],
    problems: [],
    pages: null,
    submission: null,
  };
}

/** Reads a ZIP held for review at `path`: its files, each read once, never written anywhere. */
export async function reviewAccountantZip(path: string): Promise<AccountantZipReview> {
  void path;
  return { ok: false, problem: { code: 'unreadable', at: null } };
}

/** The bytes of the chosen files of a ZIP held for review, one at a time, read again from the ZIP. */
export async function* accountantZipFiles(
  path: string,
  wanted: ReadonlySet<string>,
): AsyncGenerator<{ path: string; bytes: Buffer }> {
  void path;
  void wanted;
}
