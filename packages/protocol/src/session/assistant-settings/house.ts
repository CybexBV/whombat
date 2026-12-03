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
  'house.inventory.read': NONE,
  'house.inventory.refresh': NONE,
  'house.inventory.token': NONE,
  'house.inventory.decide': NONE,
  'house.inventory.related': NONE,
  'house.history': NONE,
  'house.energy': NONE,
  'house.history.import': NONE,
  'house.history.imports': NONE,
} as const satisfies Record<HouseApiOpName | 'house.watch', AssistantSetting>;
