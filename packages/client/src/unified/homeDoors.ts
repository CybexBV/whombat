/** A way into one of the home's own pages. */
export type HomeDoorKey = 'rooms' | 'energy' | 'devices' | 'routine' | 'ask';

/**
 * The doors in their order, each with the page it opens under `/homebox/<key>`: Rooms (the room dashboards), Energy,
 * Devices (where a device that needs a look says why), a new routine, and Ask, the home's assistant page where the person
 * picks which of their Whombats helps (Energy, Devices and Routines carry their own Ask once one does).
 */
export const HOME_DOORS: readonly { key: HomeDoorKey; path: string }[] = [
  { key: 'rooms', path: '/rooms' },
  { key: 'energy', path: '/energy' },
  { key: 'devices', path: '/devices' },
  { key: 'routine', path: '/automations/new' },
  { key: 'ask', path: '/assistant' },
];
