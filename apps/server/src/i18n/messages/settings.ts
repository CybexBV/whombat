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
  'settings.typed.field.hostKey': ['The server’s key', 'De sleutel van de server'],
  'settings.typed.optional': ['Leave empty if there is none', 'Laat leeg als er geen is'],
  'settings.typed.submit': ['Save', 'Opslaan'],
  'settings.typed.decline': ['Not now', 'Niet nu'],
  'settings.typed.done': ['Done', 'Klaar'],
  'settings.typed.started': ['Started', 'Gestart'],
  'settings.typed.checkFailed': [
    'It ran, but its check didn’t pass. The page says why.',
    'Het is gedaan, maar de controle lukte niet. Op de pagina staat waarom.',
  ],
  'settings.typed.failed': ['Didn’t work', 'Lukte niet'],
  'settings.typed.declined': ['Not now', 'Niet nu'],
  'settings.typed.missing': ['Type it first.', 'Typ het eerst.'],
  'settings.typed.wrong': ['That doesn’t look right. Type it again.', 'Dat klopt niet. Typ het opnieuw.'],
  'settings.typed.unavailable': [
    'This Whombat can’t change its settings right now.',
    'Deze Whombat kan zijn instellingen nu niet wijzigen.',
  ],
  'settings.typed.moved': [
    '{name} changed since this card was made (its address or sign-in), so nothing was sent.',
    '{name} is veranderd sinds deze kaart er staat (het adres of de aanmelding), dus er is niets verstuurd.',
  ],
  'settings.permission.tool.can': ['Allowed', 'Toegestaan'],
  'settings.permission.tool.ask': ['Asks', 'Vraagt'],
  'settings.permission.tool.off': ['Off', 'Uit'],
  'settings.permission.only': ['(only {list})', '(alleen {list})'],
  'settings.permission.repos': ['repositories {list}', 'repository’s {list}'],
  'settings.permission.branches': ['branches {list}', 'branches {list}'],
  'settings.permission.environments': ['environments {list}', 'omgevingen {list}'],
  'settings.permission.connectionsIn': ['connections {list}', 'koppelingen {list}'],
  'settings.permission.none': ['none', 'geen'],
  'settings.permission.automation': ['Automation: {name}', 'Automatisering: {name}'],
  'settings.permission.vault': ['Vault: {name}', 'Kluis: {name}'],
});
