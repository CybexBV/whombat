import { treeCatalogs } from '../tree';

/**
 * A device's settings in House (`../../house/setting.ts`): a choice (a select) or a number with its range, which only
 * the owner sees and changes. Shared by web and mobile.
 */
export const HOUSE_CONTROLS_WORDS = treeCatalogs(
  'houseControls',
  {
    change: 'Change',
    set: 'Set',
    cancel: 'Cancel',
    notKnown: 'Not known yet',
    range: '{min} to {max}',
    rangeFrom: 'From {min}',
    rangeUpTo: 'Up to {max}',
    chooseLabel: 'Choose {name}',
    numberLabel: 'New value for {name}',
    needNumber: 'Type a number.',
    outOfRange: 'Pick a number from {min} to {max}.',
    belowMin: 'Pick {min} or more.',
    aboveMax: 'Pick {max} or less.',
    settingTo: 'Setting to {value}…',
    notTaken: 'The device didn’t take {value}.',
  },
  {
    change: 'Aanpassen',
    set: 'Instellen',
    cancel: 'Annuleren',
    notKnown: 'Nog niet bekend',
    range: '{min} tot {max}',
    rangeFrom: 'Vanaf {min}',
    rangeUpTo: 'Tot {max}',
    chooseLabel: 'Kies {name}',
    numberLabel: 'Nieuwe waarde voor {name}',
    needNumber: 'Typ een getal.',
    outOfRange: 'Kies een getal van {min} tot {max}.',
    belowMin: 'Kies {min} of meer.',
    aboveMax: 'Kies {max} of minder.',
    settingTo: 'Bezig met instellen op {value}…',
    notTaken: 'Het apparaat heeft {value} niet overgenomen.',
  },
);
