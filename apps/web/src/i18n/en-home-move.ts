/**
 * The web app's English words for the familiar move-in from Home Assistant (Home API 2.22,
 * `docs/contracts/home-move-in.md`): where Bring in reads, the start screens' own choices, where each thing stands, a
 * temporary light on a dashboard, and Shadow without a score or a week to wait (Choose, Shadow, the card on Home and
 * Settings' row). Part of `EN` (`en.ts`); `nl-home-move.ts` has their Dutch. The move-in's own words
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
  'hmi.status.reading': 'Last known reading',
  'hmi.status.controls': 'Controls',
  'hmi.status.filters': 'Show',
  'hmi.compat.off': 'Switch it off',
  'hmi.light.on': 'Switch {name} on',
  'hmi.light.off': 'Switch {name} off',
  'hmi.choose.shadowText':
    'Home Assistant keeps running your home. Control stays paused, so Home sends nothing. There’s no score and no waiting period.',
  'hmi.choose.s3': 'Take over whenever you’re ready',
  'hmi.choose.s4': 'See at any time what still needs Home Assistant',
  'hmi.choose.takeWarn':
    'From the first step Home switches your devices itself. Look first at what still needs Home Assistant.',
  'hmi.shadow.lead':
    'Home listens to your devices directly. It no longer asks Home Assistant for updates. Home Assistant still runs your home. Control is paused until you take over. You can do that at any time.',
  'hmi.shadow.nothing':
    'Home sends no commands while control is paused. This includes switching lights through Home Assistant.',
  'hmi.move.startLine':
    'Bring your home in from Home Assistant, then take over one step at a time, whenever you’re ready.',
  'hmi.move.shadowLine':
    'Home Assistant runs your home for now. Control is paused, so Home sends nothing. Take over whenever you’re ready.',
  'hmi.move.rowShadow': 'Shadow · take over whenever you’re ready',
} as const;
