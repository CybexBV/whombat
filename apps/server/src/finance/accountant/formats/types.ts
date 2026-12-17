/**
 * What reading one of the accountant's files gives, and what reviewing a ZIP of them gives: the seam between the readers
 * in this folder and the rest of the accountant's documents (storing, grouping, comparing, AI). The readers only read:
 * they never write, fetch, follow a reference in a file or run anything a file holds.
 */
import type {
  AccountantBatchProblemCode,
  AccountantDocKind,
  AccountantFact,
  AccountantFileProblem,
  AccountantFileRole,
  AccountantIdentifiers,
  AccountantPeriod,
  AccountantReadSource,
  AccountantTopic,
} from '@whombat/core';

/** What the filing gateway (or a portal's receipt) said about a filing. */
export interface AccountantSubmission {
  status: 'on_its_way' | 'accepted' | 'refused';
  /** The gateway's status code (`500`), or null when a receipt names none. */
  code: string | null;
  /** When the status was given (ISO time), when the receipt says. */
  at: string | null;
  /** The gateway's own reference of the delivery (`kenmerk`). */
  reference: string | null;
  /** The filing's own message reference it answers, when it names it (`aanleverkenmerk`). */
  answers: string | null;
  /** What kind of filing it was about, when it says (`berichtsoort`, mapped): lets a receipt find its return. */
  about: AccountantDocKind | null;
}

export interface AccountantRead {
  kind: AccountantDocKind;
  topic: AccountantTopic;
  role: AccountantFileRole;
  /** How the kind was told; null when nothing could tell it (`kind` is then `other`). */
  readSource: AccountantReadSource | null;
  /**
   * Whether the kind is the file's own word (a filing format, the gateway's XML): true; or a guess from its words that AI
   * or the owner may correct: false.
   */
  sure: boolean;
  period: AccountantPeriod | null;
  /** The fiscal year it is about, by the year that year starts in. */
  fiscalYear: number | null;
  /** The filing's own message reference, or a receipt's. */
  reference: string | null;
  /** When the file says it was made or answered. */
  stampedAt: string | null;
  identifiers: AccountantIdentifiers;
  /** At most `FINANCE_ACCOUNTANT_FACTS_MAX`. */
  facts: AccountantFact[];
  problems: AccountantFileProblem[];
  /**
   * The file's text page by page (a PDF's pages, an HTML page or a mail as one page), for AI and for checking a quote;
   * null for a filing format (its facts are its text) or a file without text.
   */
  pages: string[] | null;
  submission: AccountantSubmission | null;
}

export interface AccountantFileInput {
  /** The file's own name (its last path part), for a hint only: never trusted as a kind on its own. */
  name: string;
  bytes: Buffer;
  /** As the archive sniffed it. */
  mediaType: string;
  /**
   * What the owner said the file is, when they said so: its words alone then make it a person's own only when the
   * owner's kind is (a citizen service number in it always does).
   */
  describedAs?: AccountantDocKind | undefined;
}

/** One file of a ZIP as its central directory and a first read of it say. */
export interface AccountantZipEntry {
  /** Its path in the ZIP, cleaned (forward slashes, no `.` or `..` parts); refused entries never reach here. */
  path: string;
  size: number;
  read: AccountantRead;
  sha256: string;
}

export type AccountantZipReview =
  | { ok: true; entries: AccountantZipEntry[]; skipped: { path: string; problem: AccountantFileProblem }[] }
  | { ok: false; problem: { code: AccountantBatchProblemCode; at: string | null } };
