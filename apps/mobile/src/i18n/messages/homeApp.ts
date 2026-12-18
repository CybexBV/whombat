import type { MessageValue } from '@whombat/core/i18n';

/**
 * Words only the Whombat Home app says about itself, where the Whombat app names Whombat: the pop-up for a newer build
 * of the app (`AppUpdatePrompt`).
 */
export const HOME_APP_EN = {
  'homeApp.update.newTitle': 'A new version of Whombat Home',
};

export const HOME_APP_NL: Record<keyof typeof HOME_APP_EN, MessageValue> = {
  'homeApp.update.newTitle': 'Een nieuwe versie van Whombat Home',
};
