import type { MessageValue } from '@whombat/core/i18n';

export const PHONE_PLACES_EN = {
  'phonePlaces.title': 'Use this phone for {home}?',
  'phonePlaces.choice': 'Share my place automatically (recommended)',
  'phonePlaces.body':
    'Everyone in {home} can see when you’re home, at a saved place or away. This phone checks your location in the background and sends only the matching place or Away. Live location is a separate choice.',
  'phonePlaces.bodyArrival':
    'Everyone in {home} can see when you’re home, at a saved place, almost home or away. This phone checks your location in the background and sends only the matching place or Away and, from halfway home, how many minutes you still need. Your route stays on this phone. Live location is a separate choice.',
  'phonePlaces.permissions':
    'Allow precise location while using the app, then choose Always or Allow all the time. You can pause updates here at any time.',
  'phonePlaces.enable': 'Use this phone',
  'phonePlaces.next': 'Continue',
  'phonePlaces.skip': 'Not now',
  'phonePlaces.pause': 'Pause place updates',
  'phonePlaces.offline':
    'You can pause this phone now. Your last place may still show in Home until it expires.',
  'phonePlaces.other': 'This will replace your other phone for automatic updates.',
  'phonePlaces.active': 'This phone updates your place automatically.',
  'phonePlaces.failed': 'Couldn’t update your settings. Check your connection and try again.',
  'phonePlaces.denied':
    'Automatic updates need precise location access all the time. You can change this in your phone settings.',
  'phonePlaces.settings': 'Open phone settings',
  'phonePlaces.off': 'Turn on location services on this phone first.',
  'phonePlaces.missing': 'Ask an owner or admin to set the Home location first.',
  'phonePlaces.limit': 'This phone can’t watch more homes. Stop updates for another home first.',
  'phonePlaces.overflow':
    'This phone can’t watch every place in the background. Open the app to check the other places.',
  'phonePlaces.waiting': 'Waiting for an accurate location or a connection to Home.',
  'phonePlaces.unavailable': 'Background location is unavailable on this phone.',
};
export const PHONE_PLACES_NL: Record<keyof typeof PHONE_PLACES_EN, MessageValue> = {
  'phonePlaces.title': 'Deze telefoon gebruiken voor {home}?',
  'phonePlaces.choice': 'Mijn plek automatisch delen (aanbevolen)',
  'phonePlaces.body':
    'Iedereen in {home} ziet wanneer je thuis, op een bewaarde plek of weg bent. Deze telefoon controleert je locatie op de achtergrond en stuurt alleen de bijbehorende plek of Weg. Je kiest apart of je je live locatie deelt.',
  'phonePlaces.bodyArrival':
    'Iedereen in {home} ziet wanneer je thuis, op een bewaarde plek, bijna thuis of weg bent. Deze telefoon controleert je locatie op de achtergrond en stuurt alleen de bijbehorende plek of Weg en vanaf halverwege naar huis hoeveel minuten je nog nodig hebt. Je route blijft op deze telefoon. Je kiest apart of je je live locatie deelt.',
  'phonePlaces.permissions':
    'Sta je exacte locatie toe tijdens het gebruik van de app en kies daarna Altijd of Altijd toestaan. Je kunt updates hier op elk moment pauzeren.',
  'phonePlaces.enable': 'Deze telefoon gebruiken',
  'phonePlaces.next': 'Verder',
  'phonePlaces.skip': 'Nu niet',
  'phonePlaces.pause': 'Plekupdates pauzeren',
  'phonePlaces.offline':
    'Je kunt updates op deze telefoon nu pauzeren. Je laatste plek kan nog in Home staan tot die verloopt.',
  'phonePlaces.other': 'Voor automatische updates vervangt deze telefoon je andere telefoon.',
  'phonePlaces.active': 'Deze telefoon werkt je plek automatisch bij.',
  'phonePlaces.failed':
    'Je instellingen zijn niet bijgewerkt. Controleer je verbinding en probeer het opnieuw.',
  'phonePlaces.denied':
    'Voor automatische updates is altijd toegang tot je exacte locatie nodig. Dit kun je aanpassen in je telefooninstellingen.',
  'phonePlaces.settings': 'Telefooninstellingen openen',
  'phonePlaces.off': 'Zet eerst locatievoorzieningen aan op deze telefoon.',
  'phonePlaces.missing': 'Vraag een eigenaar of beheerder om eerst de locatie van Thuis in te stellen.',
  'phonePlaces.limit': 'Deze telefoon kan niet meer huizen volgen. Stop eerst updates voor een ander huis.',
  'phonePlaces.overflow':
    'Deze telefoon kan niet alle plekken op de achtergrond volgen. Open de app om de andere plekken te controleren.',
  'phonePlaces.waiting': 'Wachten op een nauwkeurige locatie of een verbinding met Home.',
  'phonePlaces.unavailable': 'Locatie op de achtergrond is niet beschikbaar op deze telefoon.',
};
