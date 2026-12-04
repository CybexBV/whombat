import type { HouseApiOpName } from '@whombat/core/contracts';
import type { AssistantSetting } from './types.js';
import { NONE } from './types.js';

/**
 * Whombat House operations stay out of the assistant's generic settings tools.
 */
export const HOUSE_SETTINGS = {
  'house.status': NONE,
  'house.overview': NONE,
  'house.room': NONE,
  'house.device': NONE,
  'house.watch': NONE,
  'house.act': NONE,
  'house.door': NONE,
  'house.forYou.set': NONE,
  'house.settings': NONE,
  'house.devices': NONE,
  'house.setup': NONE,
  'house.remove': NONE,
  'house.rooms.set': NONE,
  'house.devices.set': NONE,
  'house.people.set': NONE,
  'house.native.found': NONE,
  'house.native.setupBegin': NONE,
  'house.native.setupContinue': NONE,
  'house.native.setupCancel': NONE,
  'house.native.instances': NONE,
  'house.native.instanceRemove': NONE,
  'house.appleHome': NONE,
  'house.appleHome.set': NONE,
  'house.appleHome.devices': NONE,
  'house.appleHome.fromHa': NONE,
  'house.appleHome.unpair': NONE,
  'house.appleHome.reset': NONE,
} as const satisfies Record<HouseApiOpName | 'house.watch', AssistantSetting>;
