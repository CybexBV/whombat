import { treeCatalogs } from '../tree';

/**
 * Setting up a new Matter device with the phone in Whombat Home's own app: the phone reaches it over Bluetooth, puts it
 * on the home's network and gives the Home box a code of its own. Plain English and informal-“je” Dutch.
 */
export const HOME_PHONE_MATTER_WORDS = treeCatalogs(
  'homePhoneMatter',
  {
    title: 'New device?',
    lead: 'Your phone sets it up over Bluetooth and puts it on your home network. Then your Home box adds it.',
    before:
      'Switch the device on and keep it and its Matter code close by. A Thread device also needs a border router at home, such as an Apple TV 4K or a Google Nest Hub.',
    start: 'Set up with this phone',
    again: 'Try again with this phone',
    busy: 'Follow the steps on your phone',
    already: 'Already set up in another app?',
    alreadyLead: 'Scan or type the new code that app gives you when you share the device.',
    update: 'Update Google Play services on this phone to set up new devices here.',
    renameFailed: '{name} was added, but its new name wasn’t saved.',
    stops: {
      cancelled: 'Setup was closed before the device was added.',
      no_device:
        'Your phone couldn’t reach the device. Hold your phone close, put the device in pairing mode and try again.',
      wifi: 'The device couldn’t join your Wi-Fi. Check that your phone is on your home Wi-Fi and try again.',
      thread:
        'The device couldn’t join a Thread network. Check that your border router is on and that this phone knows its network.',
      permission: 'Your phone needs permission to find nearby devices. Allow it and try again.',
      code: 'That code didn’t work. Use the Matter code on the device itself.',
      full: 'The device is already in as many homes or apps as it can hold. Remove it from one first.',
      phone: 'Your phone couldn’t finish setting up the device. Reset the device and try again.',
      not_shared:
        'The device is on your network, but your phone couldn’t pass it to your Home box. Check that your phone is on the home Wi-Fi, reset the device and try again.',
      offline:
        'The device is on your network, but your Home box couldn’t be reached. Reset the device and try again.',
      unavailable: 'This phone can’t set up Matter devices now. Use the code from another app instead.',
    },
  },
  {
    title: 'Nieuw apparaat?',
    lead: 'Je telefoon stelt het in via Bluetooth en zet het op je thuisnetwerk. Daarna voegt je Home box het toe.',
    before:
      'Zet het apparaat aan en houd het en de Matter-code bij de hand. Een Thread-apparaat heeft thuis ook een borderrouter nodig, zoals een Apple TV 4K of een Google Nest Hub.',
    start: 'Instellen met deze telefoon',
    again: 'Opnieuw proberen met deze telefoon',
    busy: 'Volg de stappen op je telefoon',
    already: 'Al ingesteld in een andere app?',
    alreadyLead: 'Scan of typ de nieuwe code die je in die app krijgt als je het apparaat deelt.',
    update: 'Werk Google Play-services op deze telefoon bij om hier nieuwe apparaten in te stellen.',
    renameFailed: '{name} is toegevoegd, maar de nieuwe naam is niet bewaard.',
    stops: {
      cancelled: 'Het instellen is gesloten voordat het apparaat was toegevoegd.',
      no_device:
        'Je telefoon kon het apparaat niet bereiken. Houd je telefoon dichtbij, zet het apparaat in de koppelstand en probeer het opnieuw.',
      wifi: 'Het apparaat kon niet op je Wi-Fi komen. Kijk of je telefoon op je Wi-Fi thuis zit en probeer het opnieuw.',
      thread:
        'Het apparaat kon niet op een Thread-netwerk komen. Kijk of je borderrouter aan staat en of deze telefoon het netwerk kent.',
      permission:
        'Je telefoon heeft toestemming nodig om apparaten in de buurt te vinden. Sta dat toe en probeer het opnieuw.',
      code: 'Die code werkte niet. Gebruik de Matter-code op het apparaat zelf.',
      full: 'Het apparaat zit al in zoveel huizen of apps als het aankan. Verwijder het eerst uit een daarvan.',
      phone:
        'Je telefoon kon het instellen niet afmaken. Zet het apparaat terug naar de fabrieksinstellingen en probeer het opnieuw.',
      not_shared:
        'Het apparaat zit op je netwerk, maar je telefoon kon het niet doorgeven aan je Home box. Kijk of je telefoon op je Wi-Fi thuis zit, zet het apparaat terug naar de fabrieksinstellingen en probeer het opnieuw.',
      offline:
        'Het apparaat zit op je netwerk, maar je Home box was niet bereikbaar. Zet het apparaat terug naar de fabrieksinstellingen en probeer het opnieuw.',
      unavailable:
        'Deze telefoon kan nu geen Matter-apparaten instellen. Gebruik de code uit een andere app.',
    },
  },
);
