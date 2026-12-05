import type { HouseApiOpName } from '@whombat/core/contracts';
import type { AssistantSetting } from './types.js';
import { NONE } from './types.js';

type HouseSessionOpName =
  | 'house.watch'
  | 'house.presence.reporter.set'
  | 'house.roomScreens.list'
  | 'house.roomScreens.add'
  | 'house.roomScreens.update'
  | 'house.roomScreens.remove'
  | 'house.roomScreens.calendars'
  | 'screen.house.state'
  | 'screen.house.act'
  | 'screen.house.door'
  | 'screen.house.image';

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
  'house.preview': NONE,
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
  // A device's own key for its locked phone: the person's phone registers it, never the assistant.
  'house.presence.reporter.set': NONE,
  'house.image': NONE,
  'house.roomScreens.list': NONE,
  'house.roomScreens.add': NONE,
  'house.roomScreens.update': NONE,
  'house.roomScreens.remove': NONE,
  'house.roomScreens.calendars': NONE,
  'screen.house.state': NONE,
  'screen.house.act': NONE,
  'screen.house.door': NONE,
  'screen.house.image': NONE,
  'house.native.found': NONE,
  'house.native.setupBegin': NONE,
  'house.native.setupContinue': NONE,
  'house.native.setupCancel': NONE,
  'house.native.instances': NONE,
  'house.native.instanceRemove': NONE,
  'house.native.configure': NONE,
  'house.native.release': NONE,
  'house.move.matches': NONE,
  'house.move.preview': NONE,
  'house.move.list': NONE,
  'house.move.get': NONE,
  'house.move.prepare': NONE,
  'house.move.switch': NONE,
  'house.move.check': NONE,
  'house.move.confirm': NONE,
  'house.move.rollback': NONE,
  'house.automations.helpers': NONE,
  'house.automations.helperSet': NONE,
  'house.automations.sequences': NONE,
  'house.automations.sequenceSet': NONE,
  'house.automations.presenceSet': NONE,
  'house.automations.watch': NONE,
  'house.automations.setWatch': NONE,
  'house.native.deviceRemove': NONE,
  'house.alarm.get': NONE,
  'house.alarm.set': NONE,
  'house.haAutomations.read': NONE,
  'house.haAutomations.detail': NONE,
  'house.haAutomations.refresh': NONE,
  'house.haAutomations.import': NONE,
  'house.haAutomations.setEnabled': NONE,
  'house.haAutomations.switchOffHa': NONE,
  'house.haAutomations.remove': NONE,
  'house.haAutomations.alarmPanel': NONE,
  'house.appleHome': NONE,
  'house.appleHome.set': NONE,
  'house.appleHome.devices': NONE,
  'house.appleHome.fromHa': NONE,
  'house.appleHome.unpair': NONE,
  'house.appleHome.reset': NONE,
  'house.history': NONE,
  'house.energy': NONE,
  'house.history.import': NONE,
  'house.history.imports': NONE,
  'house.ha.needs': NONE,
  'house.ha.pause': NONE,
  'house.ha.remove': NONE,
  'house.energy.picks': NONE,
  'house.energy.candidates': NONE,
  'house.energy.picks.set': NONE,
} as const satisfies Record<HouseApiOpName | HouseSessionOpName, AssistantSetting>;
