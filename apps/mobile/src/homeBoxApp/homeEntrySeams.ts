/**
 * Where Whombat Home's own entry (`HomeProductApp`) meets code the two-app split changes beside it: the account calls
 * that name the app they are for, the passkey sign-in that lets this phone in at homes only, and the background update
 * check that follows the homes' channel. Each is written so it works with today's calls and with the ones that name the
 * app, so swapping in the final call changes this file only.
 */
import type { OwnHomeBoxStore } from '@whombat/client/home-box-app';
import { type ControlApi, type ControlSession, type SyncStorage, verifyOnce } from '@whombat/client/managed';
import type { ComponentProps, ComponentType, ReactElement } from 'react';
import type { ManagedEnvironment } from '../managed/env';
import { PASSKEYS } from '../managed/passkeyEnv';
import { redeemPhoneToken } from '../managed/phoneSignIn';
import { SignInScreen } from '../managed/screens';
import { watchAppUpdates } from '../managed/watchAppUpdates';

/** What the account calls send so control answers for Whombat Home: its sign-in link and its phone sign-in. */
export const HOME_APP = { app: 'home' } as const;
type HomeApp = typeof HOME_APP;

/** Where the emailed link goes on the web when it is opened in a browser: Home's own entry, never Whombat's list. */
export const HOME_WEB_START = '/homebox';

/** Asks control to mail a sign-in link that opens Whombat Home (`/home/auth/verify`), not Whombat. */
export function requestHomeSignInLink(
  control: Pick<ControlApi, 'requestSignInLink'>,
  email: string,
): Promise<void> {
  const request: (email: string, next?: string, code?: string, options?: HomeApp) => Promise<void> =
    control.requestSignInLink.bind(control);
  return request(email, HOME_WEB_START, undefined, HOME_APP);
}

/** The emailed link's token, exchanged once for this app's account session. */
export function verifyHomeSignIn(
  env: { control: Pick<ControlApi, 'verifySignIn'> },
  token: string,
): Promise<ControlSession> {
  const product = productSignIn();
  if (product) return product(env, token, 'home');
  const verify: (
    env: { control: Pick<ControlApi, 'verifySignIn'> },
    token: string,
    options?: HomeApp,
  ) => Promise<ControlSession> = verifyOnce;
  return verify(env, token, HOME_APP);
}

/** The computer's QR code, exchanged once for this app's account session. Home never lets the phone in at a Whombat. */
export function redeemHomePhoneSignIn(
  control: Pick<ControlApi, 'redeemPhoneHandoff'>,
  token: string,
): Promise<{ session: ControlSession; handoffId: string }> {
  const redeem: (
    control: Pick<ControlApi, 'redeemPhoneHandoff'>,
    token: string,
    product?: 'home',
  ) => Promise<{ session: ControlSession; handoffId: string }> = redeemPhoneToken;
  return redeem(control, token, 'home');
}

/** Your passkey for homes only: lets this phone in at the list's Home boxes, never at a Whombat, and opens one. */
export type HomePasskeySignIn = (input: { env: ManagedEnvironment; onOpenHome: (box: string) => void }) => {
  run(): Promise<void>;
  screen: ReactElement | null;
};

/**
 * The homes-only passkey sign-in, where this phone has passkeys and the app has the sign-in (the account work's
 * `managed/YourPasskeySignInHome.tsx`); null otherwise, and the first screen offers no passkey. The same for the app's
 * whole run, so it may be called as a hook.
 */
export const useHomePasskeySignIn: HomePasskeySignIn | null = PASSKEYS ? homePasskeySignIn() : null;

function homePasskeySignIn(): HomePasskeySignIn | null {
  try {
    // A missing module is no sign-in: the passkey button stays away rather than enrolling this phone at Whombats.
    const mod = require('../managed/YourPasskeySignInHome') as { useHomePasskeySignIn?: HomePasskeySignIn };
    return mod.useHomePasskeySignIn ?? null;
  } catch {
    return null;
  }
}

type ProductSignIn = (
  env: { control: Pick<ControlApi, 'verifySignIn'> },
  token: string,
  product: 'home',
) => Promise<ControlSession>;

/** The account work's sign-in that names the app (`managed/signInProduct.ts`), where it is there. */
function productSignIn(): ProductSignIn | null {
  try {
    const mod = require('../managed/signInProduct') as { verifyProductSignIn?: ProductSignIn };
    return mod.verifyProductSignIn ?? null;
  } catch {
    return null;
  }
}

/** The background check for a newer Home app, once per run, on the channel this phone's homes follow. */
export function watchHomeAppUpdates(storage: SyncStorage, controlUrl: string, homes: OwnHomeBoxStore): void {
  const watch: (storage: SyncStorage, controlUrl: string, homes: OwnHomeBoxStore) => void = watchAppUpdates;
  watch(storage, controlUrl, homes);
}

/** The account's sign-in screen with a way back to Home's first screen (`onBack`, the account work's new prop). */
export const HomeSignInScreen = SignInScreen as ComponentType<
  ComponentProps<typeof SignInScreen> & { onBack?: () => void }
>;
