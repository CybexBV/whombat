import type { MessageValue } from '@whombat/core/i18n';

/**
 * The phone's own words for the familiar move-in from Home Assistant (Home API 2.22, docs/contracts/home-move-in.md).
 * Everything the web says too is the client's `homeMoveInWords`; here only the phone's own lines: where Bring in reads
 * from, picking a start, opening it now, the links, Shadow on a current Home box and a light's On and Off.
 */
export const HOME_MOVE_IN_EN = {
  'homeMoveIn.move.startLine':
    'Bring your home in from Home Assistant, then take over one step at a time, whenever you’re ready.',
  'homeMoveIn.move.shadowLine':
    'Home Assistant runs your home for now. Control is paused, so Home sends nothing. Take over whenever you’re ready.',
  'homeMoveIn.move.rowShadow': 'Shadow · take over whenever you’re ready',

  'homeMoveIn.tryAgain': 'Try again',
  'homeMoveIn.from.title': 'Read your home from',
  'homeMoveIn.from.live': 'Home Assistant',
  'homeMoveIn.from.liveLine': 'Through the Home box’s own connection at {address}.',
  'homeMoveIn.from.both': '{folder}, and the connection',
  'homeMoveIn.from.noFolder':
    'None of your Whombats reads Home Assistant’s folder over SSH, so Home reads the connection alone. Things set up only in YAML and the dashboards people open first may be missing.',
  'homeMoveIn.starts.reading': 'Reading Home Assistant’s dashboards…',
  'homeMoveIn.starts.failed': 'Home Assistant’s dashboards couldn’t be read.',
  'homeMoveIn.starts.recommended': 'Recommended',
  'homeMoveIn.starts.another': 'Choose another dashboard',
  'homeMoveIn.starts.pickDone': 'Done',
  'homeMoveIn.starts.pickTitle': 'Which dashboard should Home open on for you?',
  'homeMoveIn.starts.pages': { one: '1 page', other: '{count} pages' },
  'homeMoveIn.starts.noDashboards': 'Home Assistant has no dashboards to copy.',
  'homeMoveIn.starts.shareYours': 'Everyone here sees your copy',
  'homeMoveIn.starts.shareYoursLine': 'Off: only you see it. Nobody else’s start changes either way.',
  'homeMoveIn.starts.copies': 'What’s copied',
  'homeMoveIn.starts.copyFailed': 'Copying stopped. Try again: what was copied stays and isn’t copied twice.',
  'homeMoveIn.starts.open': 'Open {name} now',
  'homeMoveIn.starts.review': 'Check rooms and devices',
  'homeMoveIn.starts.reviewLine':
    'You can use your dashboard now. Checking rooms and devices can wait until you have a moment.',
  'homeMoveIn.links.starts': 'Your start screens',
  'homeMoveIn.links.startsLine': 'Open Home on the dashboards you know from Home Assistant.',
  'homeMoveIn.links.status': 'What still needs Home Assistant',
  'homeMoveIn.links.statusLine': 'What works, what depends on Home Assistant and what needs a look.',
  'homeMoveIn.shadow.lead':
    'Home listens to your devices directly. It no longer asks Home Assistant for updates. Home Assistant still runs your home. Control is paused until you take over. You can do that at any time.',
  'homeMoveIn.shadow.nothing':
    'Home sends no commands while control is paused. This includes switching lights through Home Assistant.',
  'homeMoveIn.choose.shadowText':
    'Home Assistant keeps running your home. Control stays paused, so Home sends nothing. There’s no score and no waiting period.',
  'homeMoveIn.choose.takeWarn':
    'From the first step Home switches your devices itself. Look first at what still needs Home Assistant.',
  'homeMoveIn.choose.s3': 'Take over whenever you’re ready',
  'homeMoveIn.choose.s4': 'See at any time what still needs Home Assistant',
  'homeMoveIn.status.reading': 'Reading where everything stands…',
  'homeMoveIn.status.things': 'Each thing',
  'homeMoveIn.compat.oneByOne':
    'One light at a time, from its own card. Never a whole room or All lights at once.',
  'homeMoveIn.compat.off': 'Switch it off',
  'homeMoveIn.light.on': 'On',
  'homeMoveIn.light.off': 'Off',
  'homeMoveIn.light.onLabel': 'Switch {name} on',
  'homeMoveIn.light.offLabel': 'Switch {name} off',
};

export const HOME_MOVE_IN_NL: Record<keyof typeof HOME_MOVE_IN_EN, MessageValue> = {
  'homeMoveIn.move.startLine':
    'Haal je huis binnen uit Home Assistant en neem het daarna stap voor stap over, wanneer je er klaar voor bent.',
  'homeMoveIn.move.shadowLine':
    'Home Assistant regelt je huis voorlopig. Bediening is gepauzeerd, dus Thuis stuurt niets. Neem over wanneer je er klaar voor bent.',
  'homeMoveIn.move.rowShadow': 'Meekijken · neem over wanneer je er klaar voor bent',

  'homeMoveIn.tryAgain': 'Opnieuw proberen',
  'homeMoveIn.from.title': 'Lees je huis uit',
  'homeMoveIn.from.live': 'Home Assistant',
  'homeMoveIn.from.liveLine': 'Via de eigen verbinding van de Home-box met {address}.',
  'homeMoveIn.from.both': '{folder}, en de verbinding',
  'homeMoveIn.from.noFolder':
    'Geen van je Whombats leest de map van Home Assistant via SSH, dus Thuis leest alleen de verbinding. Wat alleen in YAML staat en de dashboards die mensen als eerste openen, kunnen ontbreken.',
  'homeMoveIn.starts.reading': 'Dashboards van Home Assistant lezen…',
  'homeMoveIn.starts.failed': 'De dashboards van Home Assistant konden niet gelezen worden.',
  'homeMoveIn.starts.recommended': 'Aanbevolen',
  'homeMoveIn.starts.another': 'Kies een ander dashboard',
  'homeMoveIn.starts.pickDone': 'Klaar',
  'homeMoveIn.starts.pickTitle': 'Op welk dashboard moet Thuis voor jou openen?',
  'homeMoveIn.starts.pages': { one: '1 pagina', other: '{count} pagina’s' },
  'homeMoveIn.starts.noDashboards': 'Home Assistant heeft geen dashboards om te kopiëren.',
  'homeMoveIn.starts.shareYours': 'Iedereen hier ziet je kopie',
  'homeMoveIn.starts.shareYoursLine': 'Uit: alleen jij ziet hem. Niemands start verandert hierdoor.',
  'homeMoveIn.starts.copies': 'Wat er gekopieerd wordt',
  'homeMoveIn.starts.copyFailed':
    'Het kopiëren is gestopt. Probeer het opnieuw: wat al gekopieerd is, blijft en wordt niet nog eens gekopieerd.',
  'homeMoveIn.starts.open': 'Open {name} nu',
  'homeMoveIn.starts.review': 'Ruimtes en apparaten nakijken',
  'homeMoveIn.starts.reviewLine':
    'Je kunt je dashboard nu al gebruiken. Ruimtes en apparaten nakijken kan wachten tot je even tijd hebt.',
  'homeMoveIn.links.starts': 'Je startschermen',
  'homeMoveIn.links.startsLine': 'Open Thuis op de dashboards die je kent uit Home Assistant.',
  'homeMoveIn.links.status': 'Wat Home Assistant nog nodig heeft',
  'homeMoveIn.links.statusLine': 'Wat werkt, wat van Home Assistant afhangt en wat je moet bekijken.',
  'homeMoveIn.shadow.lead':
    'Thuis luistert rechtstreeks naar je apparaten en vraagt geen gegevens op bij Home Assistant. Home Assistant blijft je huis regelen. De bediening is gepauzeerd tot je overneemt. Dat kan op elk moment.',
  'homeMoveIn.shadow.nothing':
    'Tijdens de pauze stuurt Thuis geen opdrachten, ook niet om lampen via Home Assistant te schakelen.',
  'homeMoveIn.choose.shadowText':
    'Home Assistant blijft je huis regelen. Bediening blijft gepauzeerd, dus Thuis stuurt niets. Er is geen score en geen wachttijd.',
  'homeMoveIn.choose.takeWarn':
    'Vanaf de eerste stap schakelt Thuis je apparaten zelf. Kijk eerst wat Home Assistant nog nodig heeft.',
  'homeMoveIn.choose.s3': 'Neem over wanneer je er klaar voor bent',
  'homeMoveIn.choose.s4': 'Zie altijd wat Home Assistant nog nodig heeft',
  'homeMoveIn.status.reading': 'Lezen hoe alles ervoor staat…',
  'homeMoveIn.status.things': 'Elk ding',
  'homeMoveIn.compat.oneByOne':
    'Eén lamp tegelijk, vanaf zijn eigen kaart. Nooit een hele ruimte of Alle lampen tegelijk.',
  'homeMoveIn.compat.off': 'Zet het uit',
  'homeMoveIn.light.on': 'Aan',
  'homeMoveIn.light.off': 'Uit',
  'homeMoveIn.light.onLabel': 'Zet {name} aan',
  'homeMoveIn.light.offLabel': 'Zet {name} uit',
};
