import type { MessageValue } from '@whombat/core/i18n';

/**
 * What only the phone says while a person connects a device to a Whombat Home box: its steps as one line, pages it opens
 * in the browser, and what works on the web alone. The connectors' own words are the client's (`connectorPageWords`).
 */
export const HOME_CONNECT_EN = {
  'homeConnect.step': 'Step {n} of {of}: {label}',
  'homeConnect.connected': '{name} is connected',
  'homeConnect.cameIn': 'Home hears {names} from now on.',
  'homeConnect.cameInMore': 'Home hears {names} and {count} more from now on.',
  'homeConnect.setUp': 'Set up',
  'homeConnect.checkEach': 'You check each one before it does anything.',
  'homeConnect.look': 'Look',
  'homeConnect.toBrowser': '{label}. Opens in the browser',
  'homeConnect.noBrowser': 'That page didn’t open. You can type {address} in your browser yourself.',
  'homeConnect.copy': 'Copy {text}',
  'homeConnect.copied': 'Copied',
  'homeConnect.moreQuestions': 'More questions',
  'homeConnect.fillIn': 'Fill in the address',
  'homeConnect.askWeb': 'Something else? Ask your own assistant on the web',
  'homeConnect.askWebHint': 'This opens your browser.',
  'homeConnect.bring':
    'Does your Whombat already use this? Then it can come along to Home. You do that on the web.',
  'homeConnect.bringAll':
    'What your Whombat is already connected to can come along to Home, such as cameras or a home battery. You do that on the web.',
  'homeConnect.bringOpen': 'Bring it along on the web',
  'homeConnect.bringTitle': 'From your Whombat, on the web',
  'homeConnect.bringLead':
    '{site} opens in your browser. Sign in there and open the assistant page of {home}.',
  'homeConnect.bringPick':
    'Choose your Whombat. You see what can come along before you say yes, and you confirm with your passkey.',
  'homeConnect.adding': 'Home is adding them…',
  'homeConnect.added': { one: '1 added', other: '{count} added' },
  'homeConnect.addedSome': '{added} of {of} added',
  'homeConnect.addedNone': 'None added yet',
  'homeConnect.addedOne': 'Added',
  'homeConnect.notAdded': 'Home couldn’t add this one. Try it on its own.',
  'homeConnect.changed': 'This one changed in the meantime. Look again.',
  'homeConnect.onItsOwn': 'Try on its own',
  'homeConnect.allTools': 'Everything Home saw, and what you ignored',
  'homeConnect.pressTogether': 'Add all {count}',
  'homeConnect.allOfThem': 'All of them',
  'homeConnect.search': 'Search',
} as const satisfies Record<string, MessageValue>;

export const HOME_CONNECT_NL: Record<keyof typeof HOME_CONNECT_EN, MessageValue> = {
  'homeConnect.step': 'Stap {n} van {of}: {label}',
  'homeConnect.connected': '{name} is verbonden',
  'homeConnect.cameIn': 'Home hoort {names} vanaf nu.',
  'homeConnect.cameInMore': 'Home hoort {names} en nog {count} vanaf nu.',
  'homeConnect.setUp': 'Instellen',
  'homeConnect.checkEach': 'Je controleert ze eerst zelf. Daarna doen ze pas iets.',
  'homeConnect.look': 'Bekijken',
  'homeConnect.toBrowser': '{label}. Opent in de browser',
  'homeConnect.noBrowser': 'Die pagina ging niet open. Je kunt {address} ook zelf in je browser typen.',
  'homeConnect.copy': '{text} kopiëren',
  'homeConnect.copied': 'Gekopieerd',
  'homeConnect.moreQuestions': 'Meer vragen',
  'homeConnect.fillIn': 'Vul het adres in',
  'homeConnect.askWeb': 'Iets anders? Vraag het je eigen assistent op het web',
  'homeConnect.askWebHint': 'Dit opent je browser.',
  'homeConnect.bring': 'Gebruikt je Whombat dit al? Dan kan het mee naar Home. Dat doe je op het web.',
  'homeConnect.bringAll':
    'Waar je Whombat al mee verbonden is, kan mee naar Home, zoals camera’s of een thuisbatterij. Dat doe je op het web.',
  'homeConnect.bringOpen': 'Neem het mee op het web',
  'homeConnect.bringTitle': 'Van je Whombat, op het web',
  'homeConnect.bringLead': '{site} opent in je browser. Log daar in en open de assistentpagina van {home}.',
  'homeConnect.bringPick':
    'Kies je Whombat. Je ziet wat er mee kan voordat je ja zegt, en je bevestigt met je passkey.',
  'homeConnect.adding': 'Home voegt ze toe…',
  'homeConnect.added': { one: '1 toegevoegd', other: '{count} toegevoegd' },
  'homeConnect.addedSome': '{added} van de {of} toegevoegd',
  'homeConnect.addedNone': 'Nog niets toegevoegd',
  'homeConnect.addedOne': 'Toegevoegd',
  'homeConnect.notAdded': 'Home kon deze niet toevoegen. Probeer hem apart.',
  'homeConnect.changed': 'Deze is intussen veranderd. Kijk nog een keer.',
  'homeConnect.onItsOwn': 'Apart proberen',
  'homeConnect.allTools': 'Alles wat Home zag, en wat je negeerde',
  'homeConnect.pressTogether': 'Alle {count} toevoegen',
  'homeConnect.allOfThem': 'Allemaal',
  'homeConnect.search': 'Zoeken',
};
