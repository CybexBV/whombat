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
  'house.scenes': NONE,
  'house.scene.set': NONE,
  'house.scene.remove': NONE,
  'house.scene.run': NONE,
  'house.forYou.set': NONE,
  'house.settings': NONE,
  'house.devices': NONE,
  'house.setup': NONE,
  'house.remove': NONE,
  'house.rooms.set': NONE,
  'house.devices.set': NONE,
  'house.people.set': NONE,
  'house.permissions.set': NONE,
  'house.inventory.read': NONE,
  'house.inventory.refresh': NONE,
  'house.inventory.token': NONE,
  'house.inventory.decide': NONE,
  'house.inventory.related': NONE,
  'house.presence': NONE,
  'house.presence.set': NONE,
  'house.image': NONE,
} as const satisfies Record<HouseApiOpName | 'house.watch', AssistantSetting>;
