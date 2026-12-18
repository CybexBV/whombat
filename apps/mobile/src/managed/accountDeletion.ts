/**
 * Deleting the person's Whombat account from the phone (docs/app/decisions/app-managed.md, “Deleting the cloud
 * account”): the words of the screen in the app it shows in, and the one way it is sent. The account is one for
 * Whombat and Whombat Home, so Home's words say it goes from both apps and that the homes stay: this phone opens them
 * with its own key, never with the account. Only the person's own typed email, the account's, sends the request; a
 * refusal is said and changes nothing; once control has deleted the account the app's own sign-out runs.
 */
import { type ControlApi, deleteAccountErrorKey } from '@whombat/client/managed';
import type { AppProduct } from '@whombat/protocol/session';
import { mobileTranslator } from '../i18n/translate';
import { PRODUCT } from '../product';
import { managedCopy } from './copy';

export type DeleteAccountRefusal = ReturnType<typeof deleteAccountErrorKey>;

/** What the deletion screen says, and what the Account screen says around it. */
export interface DeleteAccountWords {
  /** The quiet button that opens the screen. */
  entry: string;
  kicker: string;
  title: string;
  sub: string;
  /** Dusty's tip under the screen; none in Whombat Home, which has no assistant. */
  tip?: string;
  deleted: string;
  deletedItems: readonly string[];
  kept: string;
  keptItems: readonly string[];
  email: string;
  go: string;
  deleting: string;
  /** Said where the account was, once it is gone. */
  done: string;
  errors: Readonly<Record<DeleteAccountRefusal, string>>;
}

export function deleteAccountWords(locale?: string, product: AppProduct = PRODUCT): DeleteAccountWords {
  const shared = managedCopy(locale, product).account;
  const { t } = mobileTranslator(locale);
  const words: DeleteAccountWords = {
    entry: shared.deleteEntry,
    kicker: shared.kicker,
    title: shared.title,
    sub: shared.sub,
    tip: shared.tip,
    deleted: shared.deleted,
    deletedItems: shared.deletedItems,
    kept: shared.kept,
    keptItems: shared.keptItems,
    email: shared.email,
    go: shared.go,
    deleting: shared.deleting,
    done: t('accountDelete.done'),
    errors: shared.errors,
  };
  if (product !== 'home') return words;
  return {
    ...words,
    sub: t('accountDelete.home.sub'),
    tip: undefined,
    deletedItems: [
      t('accountDelete.home.deleted.sessions'),
      t('accountDelete.home.deleted.plan'),
      t('accountDelete.home.deleted.notifications'),
    ],
    keptItems: [t('accountDelete.home.kept.homes'), ...shared.keptItems],
    done: t('accountDelete.home.done'),
    errors: {
      ...shared.errors,
      org_has_devices: t('accountDelete.home.errors.orgHasDevices'),
      subscription_live: t('accountDelete.home.errors.subscriptionLive'),
    },
  };
}

/** Whether `typed` is the account's `email`: the same address in any case, spaces around it left out. */
export function confirmsEmail(typed: string, email: string): boolean {
  const mine = email.trim().toLowerCase();
  return mine.length > 0 && typed.trim().toLowerCase() === mine;
}

/**
 * Deletes the account the person confirmed by typing its email, and nothing else. Typed wrong, nothing is sent. A
 * refusal from control comes back as its words and leaves everything as it was (still signed in, nothing forgotten).
 * Once control has deleted the account, `afterDelete` runs: the app's own sign-out, which never touches a box, a
 * home, the phone's keys or the other app. Null then.
 */
export async function deleteConfirmedAccount(input: {
  control: Pick<ControlApi, 'deleteAccount'>;
  /** The account's email, which the person types to confirm. */
  email: string;
  typed: string;
  words: Pick<DeleteAccountWords, 'errors'>;
  afterDelete: () => Promise<void> | void;
}): Promise<string | null> {
  const { control, email, typed, words, afterDelete } = input;
  if (!confirmsEmail(typed, email)) return words.errors.email_mismatch;
  try {
    await control.deleteAccount(typed.trim());
  } catch (e) {
    return words.errors[deleteAccountErrorKey(e)];
  }
  await afterDelete();
  return null;
}
