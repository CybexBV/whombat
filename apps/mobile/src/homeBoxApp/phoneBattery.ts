/**
 * The battery a person's sharing with a Home box reads (Home API 2.27, `app.sensors`): on the phone its own, read only
 * when a report goes; the demo's made-up phone has a made-up battery instead, so its Send now works and the demo never
 * reads or reports the phone's own battery.
 */
import { type PhoneBattery, readPhoneBattery } from '../../modules/whombat-battery';
import type { HomeDevice } from './device';

/** Reads the battery as it is now; null when there is nothing to read. */
export type HomeBatteryRead = () => Promise<PhoneBattery | null>;

/** The demo phone's battery: the same at every read, part full and not charging. */
export const DEMO_PHONE_BATTERY: Readonly<PhoneBattery> = { percent: 76, charging: false };

const demoBattery: HomeBatteryRead = async () => ({ ...DEMO_PHONE_BATTERY });

/** The battery for this device's reports: the phone's own (also for a page with no device), or the demo's made-up one. */
export function homePhoneBattery(device: Pick<HomeDevice, 'demo'> | null): HomeBatteryRead {
  return device?.demo ? demoBattery : readPhoneBattery;
}
