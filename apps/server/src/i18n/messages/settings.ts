/**
 * The assistant's settings cards (`settings/tools.ts`, `settings/typed.ts`): the button to a page, and the card where the
 * person types what only they may type for a change (a Wi-Fi password, a key, a PIN, the code a screen shows).
 */
import { splitPairs } from './pairs';

export const SETTINGS = splitPairs({
  'settings.open.page': ['Open {page}', 'Open {page}'],
  'settings.open.settings': ['Settings', 'Instellingen'],
  'settings.open.it': ['Open it', 'Openen'],
  'settings.typed.body': [
    'Type it here yourself. It goes straight into this setting: the chat and {name} never see it.',
    'Typ het hier zelf. Het gaat meteen naar deze instelling: de chat en {name} zien het nooit.',
  ],
  'settings.typed.field.wifiPassword': ['Wi-Fi password', 'Wifi-wachtwoord'],
  'settings.typed.field.password': ['Password', 'Wachtwoord'],
  'settings.typed.field.backupPassword': ['Password of the backups', 'Wachtwoord van de back-ups'],
  'settings.typed.field.apiKey': ['API key', 'API-sleutel'],
  'settings.typed.field.pin': ['PIN', 'Pincode'],
  'settings.typed.field.secretAccessKey': ['Secret access key', 'Geheime toegangssleutel'],
  'settings.typed.field.token': ['Token or password', 'Token of wachtwoord'],
  'settings.typed.field.clientSecret': ['Client secret', 'Clientgeheim'],
  'settings.typed.field.oneTimeCode': ['One-time code', 'Eenmalige code'],
  'settings.typed.field.accessKeyId': ['Access key ID', 'ID van de toegangssleutel'],
  'settings.typed.field.screenCode': ['Code on the screen', 'Code op het scherm'],
  'settings.typed.field.linkCode': ['Link code', 'Koppelcode'],
  'settings.typed.field.hostKey': ['The server’s key', 'De sleutel van de server'],
  'settings.typed.optional': ['Leave empty if there is none', 'Laat leeg als er geen is'],
  'settings.typed.submit': ['Save', 'Opslaan'],
  'settings.typed.decline': ['Not now', 'Niet nu'],
  'settings.typed.done': ['Done', 'Klaar'],
  'settings.typed.failed': ['Didn’t work', 'Lukte niet'],
  'settings.typed.declined': ['Not now', 'Niet nu'],
  'settings.typed.missing': ['Type it first.', 'Typ het eerst.'],
  'settings.typed.wrong': ['That doesn’t look right. Type it again.', 'Dat klopt niet. Typ het opnieuw.'],
  'settings.typed.unavailable': [
    'This Whombat can’t change its settings right now.',
    'Deze Whombat kan zijn instellingen nu niet wijzigen.',
  ],
});
