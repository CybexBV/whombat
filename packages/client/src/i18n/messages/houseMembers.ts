import { treeCatalogs } from '../tree';

/**
 * House for the household (`../../house/members.ts`): the owner's People rows and each member's House permissions in
 * House settings, and the words a member's own House page says differently from the owner's.
 */
export const HOUSE_MEMBERS_WORDS = treeCatalogs(
  'houseMembers',
  {
    /** One word per permission, joined with “ · ” on a member's row in House settings. */
    short: {
      see: 'See',
      use: 'Use',
      doors: 'Doors',
      cameras: 'Cameras',
      alerts: 'Alerts',
      technical: 'Technical',
    },
    /** A member's row when they don't see House at all. */
    noHouse: 'Doesn’t see House',
    note: 'What {assistant} does for each of them follows their access in Settings → People.',
    editor: {
      title: 'What {name} may do',
      rows: {
        see: { label: 'See House', hint: 'Rooms, lights and what’s on' },
        use: { label: 'Use', hint: 'Lights, blinds and heating, within your limits' },
        doors: { label: 'Doors and gates', hint: 'Open, close, lock and unlock' },
        cameras: { label: 'Camera stills', hint: 'Stills from the cameras' },
        alerts: { label: 'Alerts', hint: 'A leak, smoke or a warm freezer, as it happens' },
        technical: { label: 'Technical', hint: 'Heat pump, solar, battery and the grid' },
      },
      seeFirst: 'The rest needs See House.',
      forYouTitle: 'Their For you starts with',
      forYouCount: '{count} of {max}',
      forYouHint: '{name} changes it after that.',
      forYouEmpty: 'Nothing picked yet.',
      forYouAdd: 'Add',
      forYouRemove: 'Remove {name}',
      forYouPick: 'Pin',
      forYouDevice: 'A device',
      access: '{access}: {hint}',
      accessWhere: 'Change it in Settings → People.',
      people: 'People',
      save: 'Save',
      saved: 'Saved. {name} sees it at once.',
    },
    page: {
      ownRow: '{name}’s own row',
      picked: '{owner} picked these for you. Pin or remove things here.',
      pickedNoOwner: 'Picked for you. Pin or remove things here.',
      notShared: '{owner} hasn’t shared House with you.',
      notSharedNoOwner: 'House isn’t shared with you yet.',
      editHint: 'At most eight tiles. Remove one, or add a room or a door.',
      rooms: { one: '{count} room', other: '{count} rooms' },
    },
  },
  {
    short: {
      see: 'Zien',
      use: 'Bedienen',
      doors: 'Deuren',
      cameras: 'Camera’s',
      alerts: 'Waarschuwingen',
      technical: 'Techniek',
    },
    noHouse: 'Ziet Huis niet',
    note: 'Wat {assistant} voor elk van hen doet, volgt hun toegang in Instellingen → Mensen.',
    editor: {
      title: 'Wat {name} mag',
      rows: {
        see: { label: 'Huis zien', hint: 'Kamers, lampen en wat er aan staat' },
        use: { label: 'Bedienen', hint: 'Lampen, zonwering en verwarming, binnen jouw grenzen' },
        doors: { label: 'Deuren en poorten', hint: 'Openen, sluiten, op slot en van het slot' },
        cameras: { label: 'Camerabeelden', hint: 'Stilstaande beelden van de camera’s' },
        alerts: { label: 'Waarschuwingen', hint: 'Een lek, rook of een warme vriezer, zodra het gebeurt' },
        technical: { label: 'Techniek', hint: 'Warmtepomp, zonnepanelen, accu en het net' },
      },
      seeFirst: 'De rest heeft Huis zien nodig.',
      forYouTitle: 'Hun Voor jou begint met',
      forYouCount: '{count} van {max}',
      forYouHint: '{name} past het daarna zelf aan.',
      forYouEmpty: 'Nog niets gekozen.',
      forYouAdd: 'Toevoegen',
      forYouRemove: '{name} weghalen',
      forYouPick: 'Vastzetten',
      forYouDevice: 'Een apparaat',
      access: '{access}: {hint}',
      accessWhere: 'Pas het aan in Instellingen → Mensen.',
      people: 'Mensen',
      save: 'Bewaren',
      saved: 'Bewaard. {name} ziet het meteen.',
    },
    page: {
      ownRow: 'De eigen rij van {name}',
      picked: '{owner} koos deze voor je. Zet hier dingen vast of haal ze weg.',
      pickedNoOwner: 'Voor je gekozen. Zet hier dingen vast of haal ze weg.',
      notShared: '{owner} heeft Huis niet met je gedeeld.',
      notSharedNoOwner: 'Huis is nog niet met je gedeeld.',
      editHint: 'Maximaal acht tegels. Haal er een weg of voeg een kamer of deur toe.',
      rooms: { one: '{count} kamer', other: '{count} kamers' },
    },
  },
);
