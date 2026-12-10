import type { MigrationSummary } from '@whombat/client/managed';
import type { MobileDirectEnrollIntent } from '../MobileDirectEnroll';

export type MigrationStep = 'welcome' | 'key' | 'boxes' | 'tidy';

export type MigrationConfirmAction =
  | { kind: 'retire-box'; device: string; boxName: string; names: readonly string[] }
  | { kind: 'retire-all'; names: readonly string[] }
  | { kind: 'remove-control'; names: readonly string[] };

export interface MobilePasskeyMigrationController {
  step: MigrationStep;
  setStep: (step: MigrationStep) => void;
  loading: boolean;
  busyAction: string | null;
  prompt: string | null;
  error: string | null;
  notice: string | null;
  clearError: () => void;
  summary: MigrationSummary;
  accountEmail: string;
  inlineEnroll: MobileDirectEnrollIntent | null;
  closeInlineEnroll: () => void;
  onInlineEnrolled: (device: string) => void;
  /** Non-null when a destructive retirement action is awaiting native sheet confirmation. */
  confirmAction: MigrationConfirmAction | null;
  confirmProceed: () => Promise<void>;
  confirmCancel: () => void;
  refresh: () => Promise<void>;
  unlockWithPasskey: () => Promise<void>;
  connectBoxViaPair: (device: string) => void;
  connectBoxViaScreen: (device: string) => void;
  connectBoxViaKit: (device: string) => void;
  linkAllConnected: () => Promise<void>;
  /** True after a `reuse` or `adopt` link prompt fails or is cancelled because the hinted passkey isn't on this phone. */
  hintMissingOffer: boolean;
  /** Creates a brand-new `app.whombat.com` passkey across connected Whombats and atomically replaces the account's key hint once created. */
  replaceMissingKey: () => Promise<void>;
  verifyBackups: (device: string) => Promise<void>;
  /** Opens confirmation sheet for retiring older passkeys on one Whombat. */
  retireLegacyOnBox: (device: string) => void;
  /** Opens confirmation sheet for retiring older passkeys on all ready Whombats. */
  retireAllReady: () => void;
  /** Opens confirmation sheet for removing older legacy passkeys from the Control account. */
  removeLegacyControlPasskeys: () => void;
  finish: () => void;
  exit: () => void;
}
