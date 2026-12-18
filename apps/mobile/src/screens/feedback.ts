/**
 * Alerts for mutations that did not go through (keys-engine outcomes and transport errors: `showFailure`,
 * `showHeldBack`), and a quiet note for one that did but whose effect is elsewhere (`showNotice`).
 */
import { type CommitResult, type LookFixOutcome, problemText } from '@whombat/client';
import { licenceRefusalText } from '@whombat/client/managed';
import { useMemo } from 'react';
import { Alert } from 'react-native';
import { mobileTranslator, useI18n } from '../i18n';
import { showFailure, showHeldBack, showNotice } from '../ui/feedback';

export { showFailure, showHeldBack, showNotice };

/**
 * A change that didn't go through: one held back (a key it needs, a person's OK first) says why in its own alert, any
 * other outcome or error is a failure with `text`.
 */
export function showNotThrough(
  result: CommitResult<unknown> | null,
  text: string,
  locale?: string | null,
): void {
  const held = result ? outcomeText(result, locale) : null;
  if (held) showHeldBack(held);
  else showFailure(text, locale);
}

/** A look's step that didn't go through: a refusal or a failure in an alert; one no longer needed is a quiet note. */
export function showLookFix(outcome: LookFixOutcome, text: string, locale?: string | null): void {
  if (outcome === 'gone') showNotice(text);
  else showFailure(text, locale);
}

export function outcomeText(
  result: CommitResult<unknown>,
  locale?: string | null,
): { title: string; body: string } | null {
  const tr = mobileTranslator(locale);
  switch (result.status) {
    case 'ok':
      return null;
    case 'blocked':
      return {
        title: tr.t('screens2.feedback.blockedTitle'),
        body: tr.t('screens2.feedback.blockedBody', { key: result.keyNeeded.label }),
      };
    case 'pending_approval':
      return {
        title: tr.t('screens2.feedback.pendingTitle'),
        body: tr.t('screens2.feedback.pendingBody', { number: result.approvalNumber }),
      };
  }
}

export function errorText(error: unknown, locale?: string | null): string {
  // The appliance's subscription ended, or the plan's limit is reached.
  const licence = licenceRefusalText(error, locale);
  if (licence) return licence;
  return problemText(error, mobileTranslator(locale).t('screens2.feedback.wentWrong'), locale);
}

export function useDecisionFeedback() {
  const { rawLocale } = useI18n();
  return useMemo(
    () => ({
      onResult: (result: CommitResult<unknown>) => {
        const text = outcomeText(result, rawLocale);
        if (text) Alert.alert(text.title, text.body);
      },
      onError: (error: unknown) => showFailure(errorText(error, rawLocale), rawLocale),
      /** The server's own words for a refusal (a guide card's act). */
      onText: (text: string) => showFailure(text, rawLocale),
    }),
    [rawLocale],
  );
}
