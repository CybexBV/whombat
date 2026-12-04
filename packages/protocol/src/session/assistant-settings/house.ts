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
  'house.preview': NONE,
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
  'house.native.deviceRemove': NONE,
  'house.alarm.get': NONE,
  'house.alarm.set': NONE,
  'house.inventory.read': NONE,
  'house.inventory.refresh': NONE,
  'house.inventory.token': NONE,
  'house.inventory.decide': NONE,
  'house.inventory.related': NONE,
  'house.haAutomations.read': NONE,
  'house.haAutomations.detail': NONE,
  'house.haAutomations.refresh': NONE,
  'house.haAutomations.import': NONE,
  'house.haAutomations.setEnabled': NONE,
  'house.haAutomations.switchOffHa': NONE,
  'house.haAutomations.remove': NONE,
} as const satisfies Record<HouseApiOpName | 'house.watch', AssistantSetting>;
