/**
 * `whombat-battery` — the phone's own battery level and whether it charges, read once when asked, for a person who chose
 * to share them with their Home box (Home API 2.27, `app.sensors`). Android reads its last battery broadcast (no
 * permission, nothing registered); iOS turns battery monitoring on for the read and back as it was. The app asks only
 * while it is open and in front (`src/homeBoxApp/AppSensorsPart.tsx`). Without the module (tests, older builds, a
 * phone without a battery) there is nothing to read, and nothing is sent.
 */
import { requireOptionalNativeModule } from 'expo';

export interface PhoneBattery {
  /** A whole percent, 0 to 100; null when the phone doesn't say. */
  percent: number | null;
  /** Charging or full on power; null when the phone doesn't say. */
  charging: boolean | null;
}

interface NativeWhombatBattery {
  read(): Promise<{ percent?: number | null; charging?: boolean | null } | null>;
}

const native = requireOptionalNativeModule<NativeWhombatBattery>('WhombatBattery');

/** Whether this build can read the battery at all. */
export function batteryReadable(): boolean {
  return native !== null;
}

/** The battery as it says now; null without the module or a battery, or when reading it failed. */
export async function readPhoneBattery(): Promise<PhoneBattery | null> {
  try {
    const r = native ? await native.read() : null;
    if (!r) return null;
    const p = r.percent;
    return {
      percent: typeof p === 'number' && Number.isInteger(p) && p >= 0 && p <= 100 ? p : null,
      charging: typeof r.charging === 'boolean' ? r.charging : null,
    };
  } catch {
    return null;
  }
}
