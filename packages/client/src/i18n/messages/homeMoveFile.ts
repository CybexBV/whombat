import { treeCatalogs } from '../tree';

/**
 * Bring in's quiet file part in Migrate from Home Assistant: Home Assistant's configuration folder as a zip the person
 * chooses on their own device, read by Home beside its own connection.
 */
export const HOME_MOVE_FILE_WORDS = treeCatalogs(
  'homeMoveFile',
  {
    line: 'Things set up only in YAML come in with Home Assistant’s configuration folder. Home never opens secrets.yaml from it.',
    choose: 'Add the folder as a zip',
    another: 'Choose another zip',
    opening: 'Opening {name}…',
    sending: 'Sending {name} to Home… {percent}',
    previewing: 'Home is reading {name}…',
    read: 'Home read {name} too, and kept nothing of it.',
    leaveOut: 'Leave the zip out',
    problems: {
      too_big:
        'That file is over {max}. Zip the configuration folder without its database, home-assistant_v2.db.',
      not_zip: 'That isn’t a zip. Zip Home Assistant’s configuration folder and choose that.',
      no_config: 'That zip has no configuration.yaml. Zip the configuration folder itself.',
      unreadable: 'Home couldn’t open that zip. Zip the folder again and choose it.',
      other_home: 'That folder is from another Home Assistant than the one Home reads.',
      not_connected:
        'Home can’t reach Home Assistant just now, and reads the folder only beside it. Try again in a moment.',
      not_allowed: 'Only an owner or admin can add the folder.',
      failed: 'Home couldn’t read that file just now. Try again.',
    },
  },
  {
    line: 'Wat alleen in YAML is ingesteld, komt binnen met de configuratiemap van Home Assistant. Thuis opent daaruit nooit secrets.yaml.',
    choose: 'De map toevoegen als zip',
    another: 'Een andere zip kiezen',
    opening: '{name} openen…',
    sending: '{name} naar Thuis sturen… {percent}',
    previewing: 'Thuis leest {name}…',
    read: 'Thuis las {name} ook, en bewaarde er niets van.',
    leaveOut: 'De zip weglaten',
    problems: {
      too_big:
        'Dat bestand is groter dan {max}. Zip de configuratiemap zonder de database, home-assistant_v2.db.',
      not_zip: 'Dat is geen zip. Zip de configuratiemap van Home Assistant en kies die.',
      no_config: 'Er staat geen configuration.yaml in die zip. Zip de configuratiemap zelf.',
      unreadable: 'Thuis kon die zip niet openen. Zip de map opnieuw en kies hem.',
      other_home: 'Die map komt van een andere Home Assistant dan die Thuis leest.',
      not_connected:
        'Thuis bereikt Home Assistant nu niet, en leest de map alleen samen daarmee. Probeer het zo opnieuw.',
      not_allowed: 'Alleen een eigenaar of beheerder kan de map toevoegen.',
      failed: 'Thuis kon dat bestand nu niet lezen. Probeer het opnieuw.',
    },
  },
);
