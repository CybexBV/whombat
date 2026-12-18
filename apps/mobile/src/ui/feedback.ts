/**
 * Shared user feedback helpers for Whombat and Whombat Home: a brief non-modal notice for a quiet success
 * (`showNotice`), and modal alerts when an action fails or is held back (`showFailure`, `showHeldBack`). Kept apart
 * from Whombat's commit/licence outcome helpers in `screens/feedback.ts` so Home carries no work screens.
 */
import { Alert, Platform, ToastAndroid } from 'react-native';
import { showToast } from '../data/toast';
import { mobileTranslator } from '../i18n';

/**
 * A short, non-modal note that something went through where the screen doesn't show it: Android's toast, or on iPhone
 * the app's own toast, which goes by itself.
 */
export function showNotice(text: string): void {
  if (Platform.OS === 'android') ToastAndroid.show(text, ToastAndroid.SHORT);
  else showToast(text);
}

/**
 * Something the person did didn't go through: an alert they tap away, so it can't flash by unseen as a toast can.
 * `showNotice` is only for successes.
 */
export function showFailure(text: string, locale?: string | null): void {
  Alert.alert(mobileTranslator(locale).t('screens2.feedback.failedTitle'), text);
}

/** A change held back (a key it needs, a person's OK first): its title and why, in an alert. */
export function showHeldBack(text: { title: string; body: string }): void {
  Alert.alert(text.title, text.body);
}
