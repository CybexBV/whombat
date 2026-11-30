/**
 * The servers' option lists in a locale: the same lists as their English constants (`DISK_CACHES`, `CPU_MODES`, …),
 * each label read from the client catalog by the option's key, so a select shows the page's language. A product's
 * or a technical name has no entry and keeps its label.
 */
import { clientTree } from '../i18n/catalog';
import { HOST_OPTION_WORDS } from '../i18n/messages/hostOptions';
import {
  BIOS_TYPES,
  CONSOLE_MODES,
  DISK_CACHES,
  HOTPLUG_WORDS,
  MACHINE_TYPES,
  NIC_MODEL_WORDS,
  OS_TYPES,
  SCSI_CONTROLLERS,
  VGA_TYPES,
} from './config';
import { BACKUP_COMPRESSION, BACKUP_KEEP_DAYS, EXPIRY_PRESETS, SCHEDULE_PRESETS } from './incus';
import { BOOT_DEVICES, CPU_MODES, LV_DISK_BUSES, LV_NIC_MODELS, POWER_EVENT_ACTIONS } from './libvirt';
import { BACKUP_SCHEDULE_PRESETS } from './lifecycle';
import { CONTENT_WORDS, CREATE_NIC_MODELS, CREATE_OS_TYPES } from './manage';

/** An option's key among its list's words: its value, `_` for what isn't a letter, digit or `-`, `blank` for “”. */
export function optionKey(value: string): string {
  return value === '' ? 'blank' : value.replace(/[^A-Za-z0-9-]/g, '_');
}

function inWords<T extends { value: string; label: string }>(
  options: readonly T[],
  words: Readonly<Record<string, string>>,
): T[] {
  return options.map((o) => ({ ...o, label: words[optionKey(o.value)] ?? o.label }));
}

/** Every option list of the servers' screens, in a locale (English when none is given). */
export function hostOptions(locale?: string | null) {
  const w = clientTree(locale, HOST_OPTION_WORDS);
  return {
    diskCaches: inWords(DISK_CACHES, w.diskCaches),
    vgaTypes: inWords(VGA_TYPES, w.vgaTypes),
    machineTypes: inWords(MACHINE_TYPES, w.machineTypes),
    scsiControllers: inWords(SCSI_CONTROLLERS, w.scsiControllers),
    biosTypes: inWords(BIOS_TYPES, w.biosTypes),
    osTypes: inWords(OS_TYPES, w.osTypes),
    consoleModes: inWords(CONSOLE_MODES, w.consoleModes),
    schedulePresets: inWords(SCHEDULE_PRESETS, w.schedulePresets),
    expiryPresets: inWords(EXPIRY_PRESETS, w.expiryPresets),
    backupKeepDays: inWords(BACKUP_KEEP_DAYS, w.backupKeepDays),
    backupCompression: inWords(BACKUP_COMPRESSION, w.backupCompression),
    lvDiskBuses: inWords(LV_DISK_BUSES, w.lvDiskBuses),
    lvNicModels: inWords(LV_NIC_MODELS, w.lvNicModels),
    cpuModes: inWords(CPU_MODES, w.cpuModes),
    bootDevices: inWords(BOOT_DEVICES, w.bootDevices),
    powerEventActions: inWords(POWER_EVENT_ACTIONS, w.powerEventActions),
    backupSchedulePresets: inWords(BACKUP_SCHEDULE_PRESETS, w.backupSchedulePresets),
    createOsTypes: inWords(CREATE_OS_TYPES, w.createOsTypes),
    createNicModels: inWords(CREATE_NIC_MODELS, w.createNicModels),
    /** A VM NIC's model by its value; one without words keeps its own name. */
    nicModelWords: { ...NIC_MODEL_WORDS, ...w.nicModels } as Record<string, string>,
    hotplugWords: { ...HOTPLUG_WORDS, ...w.hotplug } as typeof HOTPLUG_WORDS,
    contentWords: { ...CONTENT_WORDS, ...w.storageContent } as typeof CONTENT_WORDS,
  };
}
