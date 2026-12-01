/** This boot's id, so an update keeps a screen's unlock and a reboot doesn't (DK-75). */
import { readFileSync } from 'node:fs';
import { DeskBootId } from './store';

/** Where the kernel says which boot this is (DK-75). */
export const BOOT_ID_PATH = '/proc/sys/kernel/random/boot_id';

/** A boot id as the kernel (a UUID) or systemd (`%b`, 32 hex digits) writes it, in one form: 32 hex digits. */
export function bootIdOf(text: string | null | undefined): string | null {
  const id = text?.trim().toLowerCase().replaceAll('-', '') ?? '';
  return /^[0-9a-f]{32}$/.test(id) && DeskBootId.safeParse(id).success ? id : null;
}

/**
 * This boot's id, read once per runtime (DK-75, DK-S73): `WHOMBAT_BOOT_ID` when it is one (systemd's `%b`, for a
 * sandbox without `/proc/sys`), else the kernel's file; null when neither reads as one: nothing is restored.
 */
export function readBootId(fromEnv?: string, path = BOOT_ID_PATH): string | null {
  const given = bootIdOf(fromEnv);
  if (given) return given;
  try {
    return bootIdOf(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}
