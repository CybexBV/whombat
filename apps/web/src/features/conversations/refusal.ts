/**
 * What a write that didn't go through says (contracts CT-172; AP-465…AP-473): the server's own words where it has
 * some, or why the commit waits.
 */
import { ApiError, type CommitResult, OutcomeUnknownError, problemText } from '@whombat/client';
import { licenceRefusalText } from '@whombat/client/managed';
import { liveT } from '../../i18n/live';
import { currentLocale } from '../../i18n/provider';

/** A screen's own words for the refusals it explains better than the general ones. */
export interface RefusalWords {
  /** The request may have gone through before the connection dropped. */
  outcomeUnknown?: string;
  /** The Whombat doesn't have this (404, 501); `false` lets the server's words through instead. */
  notFound?: string | false;
  /** The person may not do this (403). */
  forbidden?: string;
  /** Read the server's error the long way (`problemText`), which turns bare codes into a sentence. */
  problem?: boolean;
}

/** A refusal in the server's words where it has some, else `fallback`. */
export function refusalText(err: unknown, fallback: string, words: RefusalWords = {}): string {
  // Nothing is retried by itself: the person decides whether to try again.
  if (words.outcomeUnknown !== undefined && err instanceof OutcomeUnknownError) return words.outcomeUnknown;
  const licence = licenceRefusalText(err, currentLocale());
  if (licence) return licence;
  if (err instanceof ApiError) {
    if (words.notFound !== false && (err.status === 404 || err.status === 501))
      return words.notFound ?? liveT('actionText.notOnThisWhombat');
    if (err.status === 403 && words.forbidden !== undefined) return words.forbidden;
    if (words.problem) return problemText(err, fallback, currentLocale());
    return err.message || fallback;
  }
  return fallback;
}

/** A commit that didn't happen yet: waiting for a person, or a key the agent lacks. */
export function outcomeText(result: Exclude<CommitResult<unknown>, { status: 'ok' }>): string {
  if (result.status === 'pending_approval') return liveT('messages.needsApprovalAsked');
  return liveT('messages.blockedKey', { key: result.keyNeeded.label });
}
