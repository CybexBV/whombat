/**
 * The client's word trees (`../tree.ts`): each screen's table in English and Dutch, side by side in its own file, merged
 * here into the flat catalogs `../catalog.ts` spreads in.
 */
import type { MessageCatalog } from '@whombat/core/i18n';
import { BACKUP_LOOK_WORDS } from './backupLook';
import { BACKUP_OFFSITE_WORDS } from './backupOffsite';
import { BACKUP_OPTIONS_WORDS } from './backupOptions';
import { BACKUP_PLACES_WORDS } from './backupPlaces';
import { BACKUP_SETUP_WORDS } from './backupSetup';
import { CHAT_WORK_AREAS } from './chatWork';
import { CONNECTIONS_HOSTS_AREAS } from './connectionsHosts';
import { DESK_WORDS } from './desk';
import { DESK_SCREENS_WORDS } from './deskScreens';
import { EXPOSURE_PAGE_WORDS } from './exposure';
import { GITHUB_SIGNIN_WORDS } from './github';
import { HOST_MANAGED_AREAS } from './hostManaged';
import { HOST_OPTION_WORDS } from './hostOptions';
import { HOUSE_WORDS } from './house';
import { HOUSE_ALARM_WORDS } from './houseAlarm';
import { HOUSE_APPLE_HOME_WORDS } from './houseAppleHome';
import { HOUSE_AUTOMATIONS_WORDS } from './houseAutomations';
import { HOUSE_CONTROLS_WORDS } from './houseControls';
import { HOUSE_ENERGY_PICKS_WORDS } from './houseEnergyPicks';
import { HOUSE_HA_AUTOMATIONS_WORDS } from './houseHaAutomations';
import { HOUSE_INVENTORY_WORDS } from './houseInventory';
import { HOUSE_MEMBERS_WORDS } from './houseMembers';
import { HOUSE_MOVING_WORDS } from './houseMoving';
import { HOUSE_NATIVE_WORDS } from './houseNative';
import { HOUSE_PEOPLE_WORDS } from './housePeople';
import { HOUSE_ROOM_SCREENS_WORDS } from './houseRoomScreens';
import { HOUSE_SCENES_WORDS } from './houseScenes';
import { HOUSE_SETUP_WORDS } from './houseSetup';
import { HOUSE_SWITCH_OFF_WORDS } from './houseSwitchOff';
import { ACCOUNTS_WORDS, MANAGED_STATUS_WORDS } from './managedStatus';
import { MEMBERS_WORDS } from './members';
import { ONE_PASSKEY_WORDS } from './onePasskey';
import { OWN_NAME_WORDS } from './ownName';
import { PASSKEY_SETUP_WORDS } from './passkeySetup';
import { PERSONAL_PASSKEY_WORDS } from './personalPasskey';
import { KIT_BACKUP_WORDS } from './recovery';
import { REMOTE_HELP_CLIENT_WORDS } from './remoteHelp';
import { HERMES_WORDS_TREE, THIS_WHOMBAT_WORDS, WHOMBAT_NAME_WORDS } from './thisWhombat';
import { UNIFIED_WORDS } from './unified';
import { VAULT_ROW_WORDS } from './vaultRow';

const AREAS = [
  DESK_WORDS,
  DESK_SCREENS_WORDS,
  THIS_WHOMBAT_WORDS,
  HERMES_WORDS_TREE,
  WHOMBAT_NAME_WORDS,
  PASSKEY_SETUP_WORDS,
  KIT_BACKUP_WORDS,
  BACKUP_LOOK_WORDS,
  BACKUP_OFFSITE_WORDS,
  BACKUP_OPTIONS_WORDS,
  BACKUP_PLACES_WORDS,
  BACKUP_SETUP_WORDS,
  MANAGED_STATUS_WORDS,
  ACCOUNTS_WORDS,
  REMOTE_HELP_CLIENT_WORDS,
  ONE_PASSKEY_WORDS,
  PERSONAL_PASSKEY_WORDS,
  OWN_NAME_WORDS,
  EXPOSURE_PAGE_WORDS,
  MEMBERS_WORDS,
  GITHUB_SIGNIN_WORDS,
  HOST_OPTION_WORDS,
  HOUSE_ALARM_WORDS,
  HOUSE_CONTROLS_WORDS,
  HOUSE_WORDS,
  HOUSE_NATIVE_WORDS,
  HOUSE_ROOM_SCREENS_WORDS,
  HOUSE_SETUP_WORDS,
  HOUSE_MOVING_WORDS,
  VAULT_ROW_WORDS,
  HOUSE_HA_AUTOMATIONS_WORDS,
  HOUSE_MEMBERS_WORDS,
  HOUSE_INVENTORY_WORDS,
  HOUSE_SWITCH_OFF_WORDS,
  HOUSE_APPLE_HOME_WORDS,
  HOUSE_ENERGY_PICKS_WORDS,
  HOUSE_AUTOMATIONS_WORDS,
  HOUSE_SCENES_WORDS,
  HOUSE_PEOPLE_WORDS,
  UNIFIED_WORDS,
  ...CHAT_WORK_AREAS,
  ...CONNECTIONS_HOSTS_AREAS,
  ...HOST_MANAGED_AREAS,
] as const;

function merged(lang: 'en' | 'nl'): MessageCatalog {
  const out: Record<string, MessageCatalog[string]> = {};
  for (const area of AREAS) Object.assign(out, area[lang]);
  return out;
}

/** Every tree's messages, flat: `{ en, nl }`. */
export const WORD_TREES = {
  en: merged('en'),
  nl: merged('nl'),
  prefixes: AREAS.map((a) => a.prefix),
} as const;
