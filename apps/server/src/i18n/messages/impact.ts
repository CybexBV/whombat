import { splitPairs } from './pairs';

/** Advice shown only to the owner on a pending maintenance request. */
export const IMPACT = splitPairs({
  'impact.advice.backup': [
    'A backup was running. I’d wait for it to finish.',
    'Er liep een back-up. Ik zou wachten tot die klaar is.',
  ],
  'impact.advice.transfer': [
    'A file transfer was in progress. I’d wait for it to finish.',
    'Er werden bestanden overgezet. Ik zou wachten tot dat klaar is.',
  ],
  'impact.advice.task': [
    'A task was running. I’d wait for it to finish.',
    'Er liep een taak. Ik zou wachten tot die klaar is.',
  ],
  'impact.advice.recording': [
    'A camera was recording. I’d check before interrupting it.',
    'Een camera nam op. Ik zou eerst kijken of je de opname kunt onderbreken.',
  ],
  'impact.advice.streaming': [
    'Someone was streaming. I’d wait until they’re done.',
    'Iemand was aan het streamen. Ik zou wachten tot die klaar is.',
  ],
  'impact.mayInterrupt': ['This could interrupt {names}.', 'Dit kan {names} onderbreken.'],
  'impact.checked': ['Active on {date} at {time} · {uses}.', 'Actief op {date} om {time} · {uses}.'],
  'impact.use': ['{name} ({counts})', '{name} ({counts})'],
  'impact.streaming': [
    { one: '{n} stream', other: '{n} streams' },
    { one: '{n} stream', other: '{n} streams' },
  ],
  'impact.recording': [
    { one: '{n} camera recording', other: '{n} cameras recording' },
    { one: '{n} camera neemt op', other: '{n} camera’s nemen op' },
  ],
  'impact.backup': [
    { one: '{n} backup', other: '{n} backups' },
    { one: '{n} back-up', other: '{n} back-ups' },
  ],
  'impact.transfer': [
    { one: '{n} transfer', other: '{n} transfers' },
    { one: '{n} overdracht', other: '{n} overdrachten' },
  ],
  'impact.task': [
    { one: '{n} task', other: '{n} tasks' },
    { one: '{n} taak', other: '{n} taken' },
  ],
  'impact.more': ['{shown} and {n} more', '{shown} en nog {n}'],
  'impact.open': [
    'Open the approval to see what this could interrupt.',
    'Open de aanvraag om te zien wat dit kan onderbreken.',
  ],
  'impact.partial': [
    'I couldn’t find everything on the map. Check which apps are included.',
    'Ik kon niet alles op de kaart vinden. Kijk welke apps erbij horen.',
  ],
  'impact.unknown': [
    'I couldn’t check what this might interrupt. Check what’s in use before you decide.',
    'Ik kon niet nagaan wat dit kan onderbreken. Kijk wat er in gebruik is voordat je beslist.',
  ],
  'impact.gaps': [
    { one: '{n} missing reading', other: '{n} missing readings' },
    { one: '{n} ontbrekende meting', other: '{n} ontbrekende metingen' },
  ],
  'impact.area.host': ['Server report', 'Serverrapport'],
  'impact.area.guest': ['VMs and containers', 'VM’s en containers'],
  'impact.area.storage': ['Storage', 'Opslag'],
  'impact.area.network': ['Network', 'Netwerk'],
  'impact.area.placement': ['Where this runs', 'Waar dit op draait'],
  'impact.area.connection': ['Connection', 'Koppeling'],
  'impact.area.device': ['Device', 'Apparaat'],
  'impact.area.activity': ['Current activity', 'Huidige activiteit'],
  'impact.area.backup': ['Backups', 'Back-ups'],
  'impact.area.inventory': ['Dependency map', 'Afhankelijkheden'],
  'impact.reason.unavailable': [
    'I couldn’t get a reading. Check the connection.',
    'Ik kon geen gegevens ophalen. Controleer de verbinding.',
  ],
  'impact.reason.stale': [
    'I couldn’t get a recent reading. Refresh the map in Infrastructure.',
    'Ik kon geen recente meting ophalen. Vernieuw de kaart in Infrastructuur.',
  ],
  'impact.reason.timeout': [
    'I didn’t get an answer in time. Try again in a moment.',
    'Ik kreeg niet op tijd antwoord. Probeer het zo nog eens.',
  ],
  'impact.reason.permission': [
    'I don’t have access. Check the account’s read permissions.',
    'Ik heb geen toegang. Controleer de leesrechten van het account.',
  ],
  'impact.reason.ambiguous': [
    'I found several possible matches. Check which one is in use.',
    'Ik vond meerdere mogelijkheden. Kijk welke in gebruik is.',
  ],
  'impact.reason.unsupported': [
    'I can’t check this directly. Check it in the app or on the server.',
    'Ik kan dit niet zelf controleren. Kijk in de app of op de server.',
  ],
  'impact.reason.incomplete': [
    'I couldn’t check everything. Refresh the map in Infrastructure.',
    'Ik kon niet alles controleren. Vernieuw de kaart in Infrastructuur.',
  ],
  'impact.reason.limit': [
    'There was too much to check at once. Check what’s in use directly.',
    'Ik kon niet alles in één keer controleren. Kijk zelf wat er in gebruik is.',
  ],
  'impact.reason.unlinked': [
    'I couldn’t match this to the map. Check what it connects to.',
    'Ik kon dit niet op de kaart plaatsen. Kijk waarmee het verbonden is.',
  ],
  'impact.reason.offline': [
    'The source is offline. Check that Whombat can reach it.',
    'De bron is offline. Controleer of Whombat erbij kan.',
  ],
  'impact.window': ['Your quiet hours are {window} ({zone}).', 'Je rustige uren zijn {window} ({zone}).'],
  'impact.quiet': [
    'If this can wait, I’d use your quiet hours, {window} ({zone}).',
    'Als dit kan wachten, zou ik je rustige uren kiezen, {window} ({zone}).',
  ],
});
