import type { DeviceRow, HomeCallInput } from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_PHONE_MATTER_WORDS } from '../i18n/messages/homePhoneMatter';

/** What the phone gives the Home box with a device's code, and what comes back. */
export type MatterCommissionCall = HomeCallInput<'matter.commission'>;
export type MatterCommissioned = DeviceRow;

/** The words for setting up a new Matter device with the phone (`apps/mobile/src/homeBoxApp/phoneMatter.ts`). */
export function homePhoneMatterWords(locale?: string | null) {
  return clientTree(locale, HOME_PHONE_MATTER_WORDS);
}
