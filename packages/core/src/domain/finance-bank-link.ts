/**
 * Finance's bank link (session minor 53, stage 1b): the owner's own read-only Ponto integration brings each bank
 * account's booked lines in by itself, one statement per settled day, through the same import path as a CAMT file.
 * Kept in a file of its own so `domain/finance.ts` stays under the file-size cap. Pure.
 *
 * The apps see a link only through these shapes, never its client secret: a link is the provider, the end of its client
 * id (so the owner recognises it on the provider's own site), whether it can read, and each account the provider gives
 * with where it stands in the books.
 */
import { z } from 'zod';
import { idSchema } from '../ids.js';
import { FinanceAdministrationId, FinanceBankAccountId, FinanceDate, Iban } from './finance-types.js';

export const FinanceBankLinkId = idSchema('fbl');
export type FinanceBankLinkId = z.infer<typeof FinanceBankLinkId>;

/** Who the box reads the bank through. Only the owner's own Ponto integration today; Ponto Connect can join later. */
export const BankLinkProvider = z.enum(['ponto']);
export type BankLinkProvider = z.infer<typeof BankLinkProvider>;

/**
 * What keeps a whole link from reading: `refused`, the provider refused the client ID and secret (the integration was
 * deleted or its secret made again); `can_pay`, the integration isn't proven to only read (it may also start payments),
 * so the box doesn't use it; `unavailable`, the provider didn't answer (tried again 30 minutes on; after a day it needs
 * the owner); `failed`, the last read stopped on an error of Whombat's own (tried again at the next read; after a day it
 * needs the owner).
 */
export const BankLinkProblem = z.enum(['refused', 'can_pay', 'unavailable', 'failed']);
export type BankLinkProblem = z.infer<typeof BankLinkProblem>;

/**
 * Where one account the link gives stands: `current`, its settled days are in; `behind`, the last read stored nothing
 * for it (“bank link behind”, with `behind` saying why); `waiting`, not read yet; `not_in_books`, its IBAN is none of
 * the businesses' bank accounts, so it is left alone.
 */
export const BankLinkAccountStatus = z.enum(['current', 'behind', 'waiting', 'not_in_books']);
export type BankLinkAccountStatus = z.infer<typeof BankLinkAccountStatus>;

/**
 * Why an account is behind: `balance`, the bank's balance and the lines didn't add up, so a line is missing (a statement
 * file fills the days); `overlap`, the days overlap a statement imported before in a way Whombat can't tell apart;
 * `unreadable`, the provider's answer had a line Whombat can't read as the account's (another currency, a missing day);
 * `consent`, the bank's consent ended and the provider stopped reading the bank; `stale`, the provider hasn't fetched
 * from the bank for over two days, or its last fetch failed; `stalled`, its last day in the books hasn't moved on for
 * two days past when a working feed would have moved it, whatever the reason (a statement file fills the days);
 * `gone`, the provider stopped giving an account the link brought days for (the owner can take it off the link);
 * `unfinished`, the last statement imported for the account didn't finish, so the link can't start after it;
 * `partial`, the last statement imported for it ends partway through its last day, so the link can't start after it;
 * `too_many`, the provider holds more of its lines than the box reads (over 20,000), so statement files fill its days.
 */
export const BankLinkBehind = z.enum([
  'balance',
  'overlap',
  'unreadable',
  'consent',
  'stale',
  'gone',
  'unfinished',
  'partial',
  'stalled',
  'too_many',
]);
export type BankLinkBehind = z.infer<typeof BankLinkBehind>;

/** The bank's consent for one account: `ending` from 15 days before its end, `ended` after it, `unknown` unsaid. */
export const BankLinkConsent = z.enum(['ok', 'ending', 'ended', 'unknown']);
export type BankLinkConsent = z.infer<typeof BankLinkConsent>;

/** One account the link gives, and where it stands in the books. */
export const FinanceBankLinkAccount = z.object({
  /** The account's IBAN, when the provider names it by one. */
  iban: Iban.nullable(),
  /** The bank's own name for the account (its product or description), for the owner to recognise it. */
  name: z.string().max(120),
  /** The provider's kind of account (`checking`, `savings`, `card`), when it says. */
  subtype: z.string().max(40).nullable(),
  /** The business's bank account with this IBAN; null when it has none (`not_in_books`). */
  bankAccountId: FinanceBankAccountId.nullable(),
  administrationId: FinanceAdministrationId.nullable(),
  status: BankLinkAccountStatus,
  /** Why it is behind; null unless `status` is `behind`. */
  behind: BankLinkBehind.nullable(),
  /** When it went behind and stayed so (the To do and Inbox item waits a day before it shows). */
  behindSince: z.string().datetime().nullable(),
  /**
   * When the bank's consent ends, as the provider expects it. A consent the bank ended earlier is `ended` while this
   * still lies ahead, and one can end without a date: the apps then say it ended without one.
   */
  consentEndsAt: z.string().datetime().nullable(),
  consent: BankLinkConsent,
  /** The last settled day the link read for it: its lines up to this day are in the books. */
  through: FinanceDate.nullable(),
  /**
   * The first day the link brings in, when it started without a statement before it (the bank's balance proved the
   * day before); the days before it come from a statement file. Null when a statement comes before the link's days.
   */
  from: FinanceDate.nullable(),
  /** The provider's last successful fetch from the bank for this account (not the box's last read of the provider). */
  fetchedAt: z.string().datetime().nullable(),
});
export type FinanceBankLinkAccount = z.infer<typeof FinanceBankLinkAccount>;

/** A link as the apps see it: never its secret. */
export const FinanceBankLink = z.object({
  id: FinanceBankLinkId,
  provider: BankLinkProvider,
  /** The last four characters of the client ID, to find the integration on the provider's own site. */
  clientIdEnd: z.string().max(8),
  createdAt: z.string().datetime(),
  /** The last time the box read the provider. */
  lastReadAt: z.string().datetime().nullable(),
  /** When it reads next: after the provider's own next fetch from the bank. */
  nextReadAt: z.string().datetime().nullable(),
  problem: BankLinkProblem.nullable(),
  /** Since when `problem` has kept it from reading. */
  problemSince: z.string().datetime().nullable(),
  accounts: z.array(FinanceBankLinkAccount).max(50),
  /** What the last read that stored something brought in, over all its accounts (counts only). */
  lastStored: z
    .object({
      at: z.string().datetime(),
      statements: z.number().int().min(0),
      lines: z.number().int().min(0),
    })
    .nullable(),
});
export type FinanceBankLink = z.infer<typeof FinanceBankLink>;

/** The most links a box keeps: one per Ponto organisation, so one per business. */
export const FINANCE_BANK_LINKS_MAX = 20;

/**
 * Every link, whether the storage that holds the sealed credentials and the key that opens them is encrypted (the link
 * warns unless it is known to be), and whether this box may make a new link.
 */
export const FinanceBankLinks = z.object({
  links: z.array(FinanceBankLink).max(FINANCE_BANK_LINKS_MAX),
  /** `true` encrypted, `false` not, `null` can't tell: the apps warn unless it is `true`. */
  diskEncrypted: z.boolean().nullable(),
  /**
   * Whether this box is in the bank link's pilot, which support turns on: only then is a new link made. Links made
   * already keep reading either way.
   */
  pilot: z.boolean(),
});
export type FinanceBankLinks = z.infer<typeof FinanceBankLinks>;

/**
 * A link that needs the owner, as To do shows it (from session minor 53): its consent ends soon or ended, it can't
 * read, or an account it should cover is behind. Names the accounts by their IBAN and name, never an amount.
 */
export const FinanceTodoBankLink = z.object({
  linkId: FinanceBankLinkId,
  provider: BankLinkProvider,
  /** The businesses whose bank accounts it covers. */
  administrationIds: z.array(FinanceAdministrationId).max(50),
  /** What keeps it from reading; `unavailable` only once the provider hasn't answered for over a day. */
  problem: BankLinkProblem.nullable(),
  problemSince: z.string().datetime().nullable(),
  /** The earliest consent end of its accounts that is `ending` or `ended`; null when none is. */
  consent: z.enum(['ending', 'ended']).nullable(),
  /** When it ends or ended; null when an ended consent has no date, or the bank ended it before its date. */
  consentEndsAt: z.string().datetime().nullable(),
  /** Accounts in the books that have been behind for over a day. */
  behind: z
    .array(
      z.object({
        bankAccountId: FinanceBankAccountId,
        /** The business whose bank account it is: a statement imported for it goes to that business. */
        administrationId: FinanceAdministrationId,
        iban: Iban,
        name: z.string().max(120),
        behind: BankLinkBehind,
        through: FinanceDate.nullable(),
      }),
    )
    .max(50),
});
export type FinanceTodoBankLink = z.infer<typeof FinanceTodoBankLink>;
