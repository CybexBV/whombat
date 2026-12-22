/** Which devices are a gate, garage door or lock, and whether a Home box knows them (Home API 2.55). */
import type { DeviceKind, PlainDeviceKind } from '@whombat/home-api';
import { ACCESS_KINDS, type AccessKind, HOME_ACCESS_MINOR, type HomeApiVersion } from '@whombat/home-api/v2';

/** Whether a Home box tells about gates, garage doors and locks. Below it nothing here shows and each is a contact. */
export function homeAccessSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_ACCESS_MINOR;
}

export function isAccessKind(kind: DeviceKind | string | null | undefined): kind is AccessKind {
  return (ACCESS_KINDS as readonly string[]).includes(kind ?? '');
}

/** The kind a person may give a device: a gate, garage door or lock is made only by its own setup. */
export function plainDeviceKind(
  kind: DeviceKind | null | undefined,
  otherwise: PlainDeviceKind,
): PlainDeviceKind {
  return !kind || isAccessKind(kind) ? otherwise : kind;
}
