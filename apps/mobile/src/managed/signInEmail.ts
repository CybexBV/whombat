/**
 * The example in the sign-in screen's email field. Whombat's build keeps its work address; Whombat Home's shows a
 * personal one, since a household signs in with whatever address it uses at home. Pure: no React Native.
 */
import type { AppProduct } from '@whombat/protocol/session';
import { mobileTranslator } from '../i18n/translate';
import { PRODUCT } from '../product';

const WHOMBAT_EMAIL_EXAMPLE = 'you@company.com';

export function signInEmailPlaceholder(locale?: string | null, product: AppProduct = PRODUCT): string {
  if (product !== 'home') return WHOMBAT_EMAIL_EXAMPLE;
  return mobileTranslator(locale).t('productNav.homeSignIn.emailPlaceholder');
}
