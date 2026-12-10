import type { MigrationSummary } from '@whombat/client/managed';
import type { HostedOpenIntent } from '../HostedDirectEnroll';

export type MigrationStep = 'welcome' | 'key' | 'boxes' | 'tidy';

export interface PasskeyMigrationController {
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
  inlineEnroll: HostedOpenIntent | null;
  closeInlineEnroll: () => void;
  onInlineEnrolled: (device: string) => void;
  refresh: () => Promise<void>;
  unlockWithPasskey: () => Promise<void>;
  connectBoxViaBridge: (device: string) => Promise<void>;
  connectBoxViaScreen: (device: string) => void;
  connectBoxViaKit: (device: string) => void;
  linkAllConnected: () => Promise<void>;
  /** True after a `reuse` link prompt fails or is cancelled because the hinted passkey isn't on this device. */
  hintMissingOffer: boolean;
  /** Creates a brand-new `app.whombat.com` passkey across connected Whombats and atomically replaces the account's key hint once created. */
  replaceMissingKey: () => Promise<void>;
  verifyBackups: (device: string) => Promise<void>;
  retireLegacyOnBox: (device: string) => Promise<void>;
  retireAllReady: () => Promise<void>;
  removeLegacyControlPasskeys: () => Promise<void>;
  finish: () => void;
  exit: () => void;
}
