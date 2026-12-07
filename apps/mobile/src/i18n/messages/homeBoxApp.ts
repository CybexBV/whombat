import type { MessageValue } from '@whombat/core/i18n';

/**
 * The phone's own words for a Whombat Home box as a box of its own (docs/decisions/home.md). Everything the web says
 * too is the client's `homeBoxAppWords`; here only what a phone says differently.
 */
export const HOME_BOX_APP_EN = {
  'homeBoxApp.inviteDone': 'This phone is now one of your ways into {home}.',
  'homeBoxApp.share': 'Share the link',
  'homeBoxApp.version': 'Version',
  'homeBoxApp.key': 'Its key',
  'homeBoxApp.role': 'Your role',
};

export const HOME_BOX_APP_NL: Record<keyof typeof HOME_BOX_APP_EN, MessageValue> = {
  'homeBoxApp.inviteDone': 'Deze telefoon is nu een van je toegangen tot {home}.',
  'homeBoxApp.share': 'Link delen',
  'homeBoxApp.version': 'Versie',
  'homeBoxApp.key': 'Zijn sleutel',
  'homeBoxApp.role': 'Je rol',
};
