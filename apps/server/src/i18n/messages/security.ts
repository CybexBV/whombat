/**
 * Known security problems in what the person runs (docs/decisions/security-watch.md): the Security page's findings and
 * places, the steps of an update plan, and the words Whombat uses itself when no AI could judge a finding.
 */
import { splitPairs } from './pairs';

export const SECURITY = splitPairs({
  'security.severity.critical': ['Critical', 'Kritiek'],
  'security.severity.high': ['High', 'Hoog'],
  'security.severity.medium': ['Medium', 'Gemiddeld'],
  'security.severity.low': ['Low', 'Laag'],
  'security.severity.unknown': ['Not rated', 'Niet beoordeeld'],
  'security.importance.extraHigh': ['Extra high', 'Extra hoog'],
  'security.advice.version': [
    'Version {version} has a security flaw.',
    'Versie {version} heeft een beveiligingslek.',
  ],
  'security.advice.affected': [
    'The installed versions have a security flaw.',
    'De geïnstalleerde versies hebben een beveiligingslek.',
  ],
  'security.advice.used': ['Attackers are already using it.', 'Aanvallers maken er al misbruik van.'],
  'security.advice.places': ['{count} places', '{count} plekken'],
  'security.advice.more': ['and {count} more', 'en nog {count}'],
  'security.advice.noCve': ['No confirmed CVE', 'Geen bevestigde CVE'],

  'security.advice.routine': [
    'This keeps the software up to date. I haven’t found a specific risk in waiting.',
    'Zo houd je de software bij. Ik heb geen specifiek risico gevonden als je wacht.',
  ],
  'security.advice.pending': [
    'Your server lists a security fix. Waiting leaves the problem open, but I can’t confirm the impact here.',
    'Je server meldt een beveiligingsupdate. Als je wacht, blijft het probleem bestaan. Ik weet niet zeker wat de gevolgen hier zijn.',
  ],
  // A finding.
  'security.title.updates': ['Security updates on {server}', 'Beveiligingsupdates op {server}'],
  'security.words.match': [
    {
      one: 'A known security problem in {name} is in the version you run.',
      other: '{count} known security problems in {name} are in the version you run.',
    },
    {
      one: 'Een bekend beveiligingsprobleem in {name} zit in de versie die jij draait.',
      other: '{count} bekende beveiligingsproblemen in {name} zitten in de versie die jij draait.',
    },
  ],
  'security.words.later': [
    'Your next regular update can take it along.',
    'Je volgende gewone update kan dit meenemen.',
  ],
  'security.words.updates': [
    {
      one: 'A security update is waiting. Whombat can’t tell how serious it is on this system.',
      other: '{count} security updates are waiting. Whombat can’t tell how serious they are on this system.',
    },
    {
      one: 'Er staat een beveiligingsupdate klaar. Whombat kan op dit systeem niet zien hoe ernstig die is.',
      other:
        'Er staan {count} beveiligingsupdates klaar. Whombat kan op dit systeem niet zien hoe ernstig ze zijn.',
    },
  ],
  'security.words.unsure': [
    'Whombat couldn’t work out how much this matters for you.',
    'Whombat kon niet bepalen hoe belangrijk dit voor je is.',
  ],
  'security.fix': ['Update to {version}', 'Werk bij naar {version}'],
  'security.ask': [
    'Does the security problem in {name} affect me, and what should I do? ({ids})',
    'Heb ik last van het beveiligingsprobleem in {name}, en wat moet ik doen? ({ids})',
  ],
  'security.ask.updates': [
    'Which security updates are waiting on {server}, and do any of them matter now?',
    'Welke beveiligingsupdates staan klaar op {server}, en is er een die nu belangrijk is?',
  ],

  // The page's summary.
  'security.summary.now': [
    { one: '1 thing to update now', other: '{count} things to update now' },
    { one: '1 ding om nu bij te werken', other: '{count} dingen om nu bij te werken' },
  ],
  'security.summary.later': [
    { one: '1 for later', other: '{count} for later' },
    { one: '1 voor later', other: '{count} voor later' },
  ],
  'security.summary.fine': [
    'Nothing Whombat can compare has a security problem that needs you.',
    'Niets wat Whombat kan vergelijken heeft een beveiligingsprobleem waar jij iets mee moet.',
  ],
  'security.summary.empty': [
    'Add a server or a service, and Whombat compares it with the public lists.',
    'Voeg een server of dienst toe, dan vergelijkt Whombat die met de openbare lijsten.',
  ],
  'security.note': [
    'Every hour Whombat compares versions with public lists of security problems, on your own box. It can’t see inside machines without its helper, and new problems sometimes don’t name their software yet, so an empty list is no guarantee.',
    'Elk uur vergelijkt Whombat versies met openbare lijsten van beveiligingsproblemen, op je eigen box. In machines zonder zijn helper kan het niet kijken, en nieuwe problemen noemen hun software soms nog niet, dus een lege lijst is geen garantie.',
  ],
  'security.problem': [
    'Whombat couldn’t read all public lists lately. What you see may be behind.',
    'Whombat kon de openbare lijsten de laatste tijd niet allemaal lezen. Wat je ziet kan achterlopen.',
  ],

  // The places.
  'security.place.packages': [
    { one: '1 package compared', other: '{count} packages compared' },
    { one: '1 pakket vergeleken', other: '{count} pakketten vergeleken' },
  ],
  'security.place.updates': [
    'Whombat sees which security updates are waiting here, not how serious they are.',
    'Whombat ziet hier welke beveiligingsupdates klaarstaan, niet hoe ernstig ze zijn.',
  ],
  'security.place.containers': [
    'Only its system and containers: this system has no package list Whombat can read.',
    'Alleen het systeem en de containers: dit systeem heeft geen pakketlijst die Whombat kan lezen.',
  ],
  'security.place.helper': [
    'Whombat’s helper there is still updating. Its packages follow by themselves.',
    'Whombats helper werkt zich daar nog bij. De pakketten volgen vanzelf.',
  ],
  'security.place.off': [
    'Read-only checks are switched off there, so Whombat can’t list what is installed.',
    'Controles die alleen lezen staan daar uit, dus Whombat kan niet zien wat er geïnstalleerd is.',
  ],
  'security.place.mac': [
    'Whombat doesn’t compare Macs. Keep macOS’s own updates on.',
    'Whombat vergelijkt geen Macs. Laat de updates van macOS zelf aanstaan.',
  ],
  'security.place.windows': [
    'Whombat doesn’t compare Windows PCs. Keep Windows Update on.',
    'Whombat vergelijkt geen Windows-pc’s. Laat Windows Update aanstaan.',
  ],
  'security.place.failed': [
    'Whombat couldn’t read what is installed there just now.',
    'Whombat kon net niet lezen wat daar geïnstalleerd is.',
  ],
  'security.place.offline': ['Not reachable now', 'Nu niet bereikbaar'],
  'security.place.services': [
    { one: '1 connected service compared', other: '{count} connected services compared' },
    { one: '1 gekoppelde dienst vergeleken', other: '{count} gekoppelde diensten vergeleken' },
  ],
  'security.place.servicesName': ['Connected services', 'Gekoppelde diensten'],

  // The plan.
  'security.places.several': ['your servers', 'je servers'],
  'security.step.packages': ['Update {what} on {where}', 'Werk {what} bij op {where}'],
  'security.step.container': ['Update {what}', 'Werk {what} bij'],
  'security.step.many': [
    { one: '1 package', other: '{count} packages' },
    { one: '1 pakket', other: '{count} pakketten' },
  ],
  // Told without an AI's words.
  'security.plain.title': [
    '{name} has a serious security problem',
    '{name} heeft een ernstig beveiligingsprobleem',
  ],
  'security.plain.titleMany': [
    '{count} programs have a serious security problem',
    '{count} programma’s hebben een ernstig beveiligingsprobleem',
  ],
  'security.plain.summary': [
    'Waiting leaves the flaw open. I can’t confirm what an attacker could do here.',
    'Als je wacht, blijft het lek open. Ik weet niet zeker wat een aanvaller hier kan doen.',
  ],
});
