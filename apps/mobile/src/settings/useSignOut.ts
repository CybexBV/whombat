/**
 * Sign out, asked first: one tap on a big button signed the phone out of every Whombat at once. The question says what
 * happens; when the open Whombat still has messages it couldn't send, it says those go too (as a switch does), so
 * none are lost unseen. While the sign-out runs the button is busy and a second tap does nothing. In Whombat Home the
 * question says the homes stay on this phone: signing out there leaves only the account, unlike forgetting a home.
 */
import type { AppProduct } from '@whombat/protocol/session';
import { useState } from 'react';
import { Alert } from 'react-native';
import { type AskLeave, leaveChecked } from '../data/leaveUnsent';
import { mobileTranslator } from '../i18n/translate';
import { PRODUCT } from '../product';

export interface SignOut {
  /** The sign-out is running. */
  busy: boolean;
  /** Asks, then signs out on yes. */
  ask: () => void;
}

export function useSignOut(
  signOut: (() => void) | null,
  locale: string | null | undefined,
  product: AppProduct = PRODUCT,
): SignOut {
  const [busy, setBusy] = useState(false);
  const ask = () => {
    if (!signOut || busy) return;
    const { t, tp } = mobileTranslator(locale);
    const now = () => {
      setBusy(true);
      signOut();
    };
    const cancel = { text: t('settings.signOut.cancel'), style: 'cancel' as const };
    // Messages that couldn't be sent yet: the question says they go with the sign-out.
    const unsent: AskLeave = (count) =>
      Alert.alert(t('settings.signOut.unsentTitle'), tp('settings.signOut.unsentBody', count), [
        cancel,
        { text: t('settings.signOut.anyway'), style: 'destructive', onPress: now },
      ]);
    leaveChecked(
      () =>
        Alert.alert(
          t('settings.signOut.title'),
          product === 'home' ? t('homeEntry.signOutBody') : t('settings.signOut.body'),
          [cancel, { text: t('settings.signOut.confirm'), style: 'destructive', onPress: now }],
        ),
      unsent,
    );
  };
  return { busy, ask };
}
