/**
 * What is the person's on this phone, wherever they are (docs/decisions/multi-box.md): their account (its email, its
 * control, signing out), given by the app around a Whombat's and a home's pages alike, so the Account screen and a
 * home's Settings reach it; and, signed out, the way to sign in. Absent in the demo world and the tests.
 */
import type { ControlApi } from '@whombat/client/managed';
import { createContext, useContext } from 'react';

export interface PhoneAccount {
  email: string;
  control: ControlApi;
  /** Signs out on this phone (asked first by the screen that offers it). */
  signOut: () => void;
}

export interface PhoneFrame {
  /** The account this phone is signed in to; null when it isn't. */
  account: PhoneAccount | null;
  /** Signed out: leaves for the sign-in. */
  onSignIn: (() => void) | null;
}

export const PhoneFrameContext = createContext<PhoneFrame | null>(null);

export function usePhoneFrame(): PhoneFrame | null {
  return useContext(PhoneFrameContext);
}
