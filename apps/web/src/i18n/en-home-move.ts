/**
 * The web app's English words for the familiar move-in from Home Assistant (Home API 2.22,
 * `docs/contracts/home-move-in.md`): where Bring in reads, the start screens' own choices, where each thing stands and a
 * temporary light on a dashboard. Part of `EN` (`en.ts`); `nl-home-move.ts` has their Dutch. The move-in's own words
 * (layouts, reasons, compatibility, taps) are the client's (`homeMoveInWords`), shared with the phone.
 */
export const EN_HOME_MOVE = {
  'hmi.sources.title': 'Where Home reads it',
  'hmi.sources.both': 'The connection and the folder, together',
  'hmi.sources.bothLine':
    '{folder}. Adds what only the folder has: things set up in YAML and the dashboards people open first.',
  'hmi.sources.read': 'Read it',
  'hmi.sources.fallback': 'Nothing was read another way. Choose what to read now.',
  'hmi.starts.recommended': 'Recommended',
  'hmi.starts.pick': 'Start on',
  'hmi.starts.pickNone': 'Pick the dashboard you want Home to open on.',
  'hmi.starts.choose': 'Choose a dashboard',
  'hmi.starts.shareYours': 'Everyone here may see my copy',
  'hmi.starts.shareYoursLine': 'It stays only your start. Off: only you see it.',
  'hmi.starts.copies': 'What is copied',
  'hmi.starts.readFailed': 'Home Assistant’s dashboards couldn’t be read.',
  'hmi.starts.openNow': 'Open it now',
  'hmi.starts.openNowLine':
    'Use Home on your familiar dashboard right away. The rest of the move waits here until you come back.',
  'hmi.starts.next': 'Check the rest',
  'hmi.starts.yourStart': 'Your start',
  'hmi.starts.pages': 'Pages',
  'hmi.status.details': 'Details',
  'hmi.status.hide': 'Hide details',
  'hmi.status.loadFailed': 'This couldn’t be read. Try again.',
  'hmi.status.why': 'Why',
  'hmi.status.reading': 'Last reading',
  'hmi.status.controls': 'Controls',
  'hmi.status.filters': 'Show',
  'hmi.compat.pause': 'Pause it',
  'hmi.light.on': 'Switch {name} on',
  'hmi.light.off': 'Switch {name} off',
} as const;
