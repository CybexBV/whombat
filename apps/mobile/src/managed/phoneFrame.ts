/**
 * What is the person's on this phone, wherever they are (docs/decisions/multi-box.md): their account (its email, its
 * control, signing out and, where the Account screen offers it, deleting it), given by the app around a Whombat's and
 * a home's pages alike, so the Account screen and a home's Settings reach it; and, signed out, the way to sign in.
 * Absent in the demo world and the tests.
 */
import type { ControlApi } from '@whombat/client/managed';
import { createContext, useContext } from 'react';

export interface PhoneAccount {
  email: string;
  control: ControlApi;
  /** Signs out on this phone (asked first by the screen that offers it). */
  signOut: () => void;
  /**
   * Given where the Account screen offers Delete account (Whombat Home; the Whombat app offers it on Your Whombats):
   * what this app does once control has deleted the account, its own sign-out, done when it settles.
   */
  afterDelete?: () => Promise<void>;
}

export interface PhoneFrame {
  /** The account this phone is signed in to; null when it isn't. */
  account: PhoneAccount | null;
  /** Signed out: leaves for the sign-in. */
  onSignIn: (() => void) | null;
  /** Home can refresh an older passkey list without leaving Settings or opening any box. */
  refreshWhombatNames?: (signal: AbortSignal) => Promise<void>;
}

export const PhoneFrameContext = createContext<PhoneFrame | null>(null);

export function usePhoneFrame(): PhoneFrame | null {
  return useContext(PhoneFrameContext);
}
