/**
 * Signing in to the account from this app, as the app it is (docs/decisions/product-apps.md): the Home app asks control
 * for Home's own email link and redeems links and QR codes as Home's, so control lets a sign-in finish only in the app
 * that asked for it. The Whombat app says nothing about itself, so its requests stay exactly what every control takes.
 * Pure: no React Native.
 */
import {
  type ControlApi,
  type ControlAppOptions,
  type PhoneSignInLink,
  parsePhoneSignInLink,
  verifyOnce,
} from '@whombat/client/managed';
import type { AppProduct } from '@whombat/protocol/session';
import { PRODUCT } from '../product';
import { homePhoneSignInLink } from './incomingHome';

/** What this app tells control about itself: `{app: 'home'}` in the Home app, nothing in Whombat's. */
export function signInAppOptions(product: AppProduct = PRODUCT): ControlAppOptions | undefined {
  return product === 'home' ? { app: 'home' } : undefined;
}

/** Asks control to email a sign-in link that opens this app (Home's `/home/auth/verify`, Whombat's `/auth/verify`). */
export function requestProductSignInLink(
  control: Pick<ControlApi, 'requestSignInLink'>,
  input: { email: string; next?: string; code?: string },
  product: AppProduct = PRODUCT,
): Promise<void> {
  const options = signInAppOptions(product);
  return options
    ? control.requestSignInLink(input.email, input.next, input.code, options)
    : control.requestSignInLink(input.email, input.next, input.code);
}

/** Exchanges an email link's token once, as this app's: control refuses one asked for the other app. */
export function verifyProductSignIn(
  env: { control: Pick<ControlApi, 'verifySignIn'> },
  token: string,
  product: AppProduct = PRODUCT,
) {
  const options = signInAppOptions(product);
  return options ? verifyOnce(env, token, options) : verifyOnce(env, token);
}

/** A scanned or pasted QR sign-in code, only when it is this app's; null for the other app's. */
export function productPhoneSignInLink(
  text: string,
  uiOrigins: readonly string[],
  product: AppProduct = PRODUCT,
): PhoneSignInLink | null {
  return product === 'home' ? homePhoneSignInLink(text, uiOrigins) : parsePhoneSignInLink(text, uiOrigins);
}
