/**
 * Automations that act without AI (direct-automations.md): why a step can't run now and how it went, on the run page
 * and in `{{steps.<id>.text}}`. `{name}` and `{label}` are names, never translated.
 */
import { splitPairs } from './pairs';

export const AUTOMATIONS = splitPairs({
  'automations.direct.cantDirect': ['This can’t be done directly.', 'Dit kan niet direct worden gedaan.'],
  'automations.direct.noServers': [
    'Whombat can’t reach {name}: no servers are connected.',
    'Whombat kan {name} niet bereiken: er zijn geen servers gekoppeld.',
  ],
  'automations.direct.gone': ['{name} isn’t connected any more.', '{name} is niet meer gekoppeld.'],
  'automations.direct.onlyHome': [
    'Only Home Assistant can be acted on directly this way.',
    'Alleen Home Assistant kan op deze manier direct worden aangestuurd.',
  ],
  'automations.direct.serversAway': [
    'Whombat can’t reach your servers just now.',
    'Whombat kan je servers nu niet bereiken.',
  ],
  'automations.direct.cantDo': ['{name} can’t do that.', '{name} kan dat niet.'],
  'automations.direct.setNot': ['{name} is set not to do this.', '{name} is ingesteld om dit niet te doen.'],
  'automations.direct.signIn': [
    '{name} needs you to sign in again; you can do that in Settings → Connections.',
    '{name} wil dat je opnieuw inlogt; dat kan in Instellingen → Koppelingen.',
  ],
  'automations.direct.lookOnly': [
    '{name} is set up to look only: the agent can read through it but not change anything. A person can switch it to Manage in Settings → Connections.',
    '{name} staat op alleen kijken: de assistent kan erdoor lezen maar niets wijzigen. Je kunt het in Instellingen → Koppelingen op Beheren zetten.',
  ],
  'automations.direct.noAssistant': ['The assistant isn’t available.', 'De assistent is niet beschikbaar.'],
  'automations.direct.httpError': [
    '{name} answered with an error (HTTP {status}).',
    '{name} antwoordde met een fout (HTTP {status}).',
  ],
  'automations.direct.saidNo': ['{name} said it couldn’t do it.', '{name} zei dat het niet lukte.'],
  'automations.direct.failed': ['Couldn’t {what}: {reason}', '{what} lukte niet: {reason}'],
  'automations.direct.maybeRestarted': [
    '{reason} It may or may not have restarted. Check, then say what happened.',
    '{reason} Misschien is hij herstart, misschien niet. Kijk het na en zeg wat er gebeurde.',
  ],
  'automations.direct.maybeRan': [
    '{reason} It may or may not have happened. Check, then say what happened.',
    '{reason} Misschien is het gebeurd, misschien niet. Kijk het na en zeg wat er gebeurde.',
  ],
  'automations.direct.askedFirst': ['Asked you first: {what}', 'Eerst aan jou gevraagd: {what}'],
  'automations.direct.unreachable': [
    'Couldn’t reach {name} at {time}, so nothing was sent to it.',
    'Whombat kon {name} om {time} niet bereiken, dus er is niets naar gestuurd.',
  ],
  'automations.direct.offAfterRestart': [
    'Whombat restarted while shutting down {name}. At {time} {name} couldn’t be reached, so it’s off or its network is down.',
    'Whombat startte opnieuw tijdens het uitzetten van {name}. Om {time} was {name} niet bereikbaar, dus hij staat uit of zijn netwerk ligt eruit.',
  ],
  'automations.direct.noEntity': ['{name} has no {target}.', '{name} heeft geen {target}.'],
  'automations.direct.noMachine': ['{name} has no machine {target}.', '{name} heeft geen machine {target}.'],
  'automations.direct.noServer': [
    'There’s no server {name} on this Whombat.',
    'Er is geen server {name} op deze Whombat.',
  ],
  'automations.direct.offThere': [
    '{name} is set not to allow this from Whombat.',
    '{name} staat dit niet toe vanuit Whombat.',
  ],
  'automations.direct.noAnswer': [
    '{name} didn’t say in time whether it worked.',
    '{name} zei niet op tijd of het lukte.',
  ],
  'automations.direct.notConfirmed': [
    'Sent “{what}” at {time}, but {name} didn’t say in time whether it worked, so it may not have happened.',
    'Om {time} “{what}” gestuurd, maar {name} zei niet op tijd of het lukte, dus misschien is het niet gebeurd.',
  ],
  'automations.direct.changedSinceYes': [
    '{name} changed since you said yes (its address, account or sign-in), so nothing was sent.',
    '{name} is veranderd sinds je ja zei (het adres, account of de inlog), dus er is niets gestuurd.',
  ],
  'automations.direct.maybeDone': [
    'Whombat stopped partway through this, so it may not have happened; check, then say what happened.',
    'Whombat stopte halverwege, dus misschien is het niet gebeurd; kijk het na en zeg wat er gebeurde.',
  ],

  // House automations: what an automation says in Chat, and the lines of What Whombat watches.
  'automations.house.turningOffStalled': [
    '“{name}” is still turning off: the house isn’t answering. It stops as soon as the house is back.',
    '“{name}” gaat nog uit: het huis antwoordt niet. Hij stopt zodra het huis er weer is.',
  ],
  'automations.house.notAllowedAnyMore': [
    '“{name}” is off now: one of its devices may no longer be used by automations. It switches back on by itself once that’s allowed again.',
    '“{name}” staat nu uit: een van de apparaten mag niet meer door automatiseringen worden gebruikt. Hij gaat vanzelf weer aan zodra dat weer mag.',
  ],
  'automations.house.allowedAgain': [
    '“{name}” is on again: its devices may be used by automations again.',
    '“{name}” staat weer aan: de apparaten mogen weer door automatiseringen worden gebruikt.',
  ],
  // Home Assistant turned brought-over automations back on: what the assistant says about one look at it.
  'automations.house.haBackOn.restart': [
    'Home Assistant turned “{name}” back on after a restart, so I switched it off there again.',
    'Home Assistant zette “{name}” na een herstart weer aan, dus ik heb hem daar weer uitgezet.',
  ],
  'automations.house.haBackOn.itself': [
    'Home Assistant turned “{name}” back on, so I switched it off there again.',
    'Home Assistant zette “{name}” weer aan, dus ik heb hem daar weer uitgezet.',
  ],
  'automations.house.haBackOn.restartMany': [
    'Home Assistant turned {count} of your brought-over automations back on after a restart, so I switched them off there again: {names}.',
    'Home Assistant zette {count} van je overgezette automatiseringen na een herstart weer aan, dus ik heb ze daar weer uitgezet: {names}.',
  ],
  'automations.house.haBackOn.itselfMany': [
    'Home Assistant turned {count} of your brought-over automations back on, so I switched them off there again: {names}.',
    'Home Assistant zette {count} van je overgezette automatiseringen weer aan, dus ik heb ze daar weer uitgezet: {names}.',
  ],
  'automations.house.haBackOn.restartHint': [
    'Removing “initial_state: true” in Home Assistant stops this.',
    'Haal “initial_state: true” in Home Assistant weg, dan gebeurt dit niet meer.',
  ],
  'automations.house.haBackOn.person': [
    'Someone turned “{name}” back on in Home Assistant, so it runs twice now: there and in Whombat. Switch one of them off.',
    'Iemand zette “{name}” in Home Assistant weer aan, dus hij draait nu twee keer: daar en in Whombat. Zet er één uit.',
  ],
  'automations.house.haBackOn.couldNot': [
    'Home Assistant turned “{name}” back on and I couldn’t switch it off there, so it runs twice now. Switch one of them off.',
    'Home Assistant zette “{name}” weer aan en ik kon hem daar niet uitzetten, dus hij draait nu twee keer. Zet er één uit.',
  ],
  'automations.house.haBackOn.keepsComingBack': [
    'Home Assistant keeps turning “{name}” back on, so I stopped switching it off there. It runs twice now: switch one of them off.',
    'Home Assistant zet “{name}” steeds weer aan, dus ik zet hem daar niet meer uit. Hij draait nu twee keer: zet er één uit.',
  ],
  'automations.house.haBackOn.unknown': [
    '“{name}” is on again in Home Assistant and I can’t tell who turned it on, so I left it on. It runs twice now: switch one of them off.',
    '“{name}” staat weer aan in Home Assistant en ik kan niet zien wie dat deed, dus ik heb hem aangelaten. Hij draait nu twee keer: zet er één uit.',
  ],
  'automations.house.haBackOn.personMany': [
    'Someone turned {count} of your brought-over automations back on in Home Assistant, so they run twice now: there and in Whombat. Switch one of each off: {names}.',
    'Iemand zette {count} van je overgezette automatiseringen in Home Assistant weer aan, dus ze draaien nu twee keer: daar en in Whombat. Zet er van elk één uit: {names}.',
  ],
  'automations.house.haBackOn.couldNotMany': [
    'Home Assistant turned {count} of your brought-over automations back on and I couldn’t switch them off there, so they run twice now. Switch one of each off: {names}.',
    'Home Assistant zette {count} van je overgezette automatiseringen weer aan en ik kon ze daar niet uitzetten, dus ze draaien nu twee keer. Zet er van elk één uit: {names}.',
  ],
  'automations.house.haBackOn.twiceMany': [
    '{count} of your brought-over automations are on again in Home Assistant, so they run twice now: there and in Whombat. Switch one of each off: {names}.',
    '{count} van je overgezette automatiseringen staan weer aan in Home Assistant, dus ze draaien nu twee keer: daar en in Whombat. Zet er van elk één uit: {names}.',
  ],
  'automations.house.haBackOn.nothingRuns': [
    'Nothing runs “{name}” now: I switched it off in Home Assistant just as Whombat’s was turned off. Turn one of them back on.',
    '“{name}” draait nu nergens: ik zette hem in Home Assistant uit net toen die van Whombat werd uitgezet. Zet er één weer aan.',
  ],
  'automations.house.haBackOn.nothingRunsMany': [
    'Nothing runs {count} of your brought-over automations now: I switched them off in Home Assistant just as Whombat’s were turned off. Turn one of each back on: {names}.',
    '{count} van je overgezette automatiseringen draaien nu nergens: ik zette ze in Home Assistant uit net toen die van Whombat werden uitgezet. Zet er van elk één weer aan: {names}.',
  ],
  'automations.house.haBackOn.andMore': ['{names} and {count} more', '{names} en nog {count}'],
  'automations.house.haBackOn.andLast': ['{names} and {last}', '{names} en {last}'],
  'automations.house.askAgent': ['Over to you, from “{name}”.', 'Aan jou, van “{name}”.'],
  'automations.house.approvalAction': ['continue “{name}”', 'verdergaan met “{name}”'],
  'automations.house.approvalExplainer': [
    '“{name}” is a house automation. It waits here until you say yes.',
    '“{name}” is een huisautomatisering. Hij wacht hier tot je ja zegt.',
  ],
  'automations.house.approvalCard': ['Before I go on: {title}', 'Voordat ik verderga: {title}'],
  'automations.house.approvalAsked': [
    'Asked you to say yes before going on',
    'Vroeg je om ja te zeggen voordat hij verdergaat',
  ],
  'automations.house.delayedNotice': [
    'At {time}, while Whombat was away: {message}',
    'Om {time}, toen Whombat weg was: {message}',
  ],
  'automations.house.watch.failed.title': [
    'A house automation didn’t work',
    'Een huisautomatisering werkte niet',
  ],
  'automations.house.watch.failed.body': [
    '“{name}” didn’t finish its last run.',
    '“{name}” maakte de laatste keer niet af wat hij moest doen.',
  ],
  'automations.house.watch.refused.title': [
    'A house automation was stopped',
    'Een huisautomatisering werd tegengehouden',
  ],
  'automations.house.watch.refused.body': [
    '“{name}” tried something automations may not do, so Whombat stopped it.',
    '“{name}” probeerde iets wat automatiseringen niet mogen, dus Whombat hield hem tegen.',
  ],
  'automations.house.watch.deadline.title': [
    'A watering valve or siren is still on',
    'Een sproeiklep of sirene staat nog aan',
  ],
  'automations.house.watch.deadline.body': [
    '{device} didn’t switch off when its time was up. Switch it off now.',
    '{device} ging niet uit toen de tijd om was. Zet hem nu uit.',
  ],
  'automations.house.watch.deadline.someDevice': ['A watering valve or siren', 'Een sproeiklep of sirene'],
  'automations.house.watch.someAutomation': ['A house automation', 'Een huisautomatisering'],
});
