/**
 * The words of the account sign-in screens (`SignInScreen`, `VerifyScreen`) for the app they show in: Whombat's own,
 * or, in Whombat Home's build, the same steps named for Whombat Home. Both apps sign in to the one account; only what
 * the screen calls the app and where its code is found differ.
 */
import { mobileTranslator } from '../i18n/translate';
import { PRODUCT } from '../product';
import { managedCopy } from './copy';

export type SignInProduct = 'whombat' | 'home';

export function signInWords(locale?: string, product: SignInProduct = PRODUCT) {
  const words = managedCopy(locale).signIn;
  if (product !== 'home') return words;
  const { t } = mobileTranslator(locale);
  return {
    ...words,
    title: t('productNav.homeSignIn.title'),
    tip: t('productNav.homeSignIn.tip'),
    scanSub: t('productNav.homeSignIn.scanSub'),
    scanTip: t('productNav.homeSignIn.scanTip'),
  };
}
