/**
 * Apple Home's signer and settings. Every write that comes from Apple Home (a tap in the Home app, Siri, an Apple Home
 * automation) runs as the burrow's "Apple Home" system principal through `house.act` or `house.door`, so What happened
 * names Apple Home and never the owner. It acts with the rights of a member who may see and use what the owner picked,
 * and doors only when a picked door has a policy that lets something through.
 */
import {
  APPLE_HOME_OFF,
  appleHomePermissions,
  type HouseAppleHomeSettings,
  HouseAppleHomeSettings as HouseAppleHomeSettingsSchema,
  type HouseViewer,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { houses } from '../db/schema/index';
import { burrowSystemPrincipal } from '../domain/system-principals';
import { loadPrincipalRow } from '../read/principals';

/** `principals.system` of Apple Home's signer. */
export const SYSTEM_APPLE_HOME = 'apple_home';

export const appleHomePrincipal = burrowSystemPrincipal({
  system: SYSTEM_APPLE_HOME,
  name: 'Apple Home',
  handle: 'apple-home',
  doing: 'Runs what you do in Apple Home on the devices you showed there',
  job: 'Apple Home: runs taps, Siri and Apple Home automations on the House devices the owner showed in Apple Home',
  line: { type: 'house.apple_home_principal', where: 'House' },
});

/** A stored value read back safely: anything unreadable counts as off. */
export function parseAppleHomeSettings(raw: unknown): HouseAppleHomeSettings {
  if (raw == null) return APPLE_HOME_OFF;
  const parsed = HouseAppleHomeSettingsSchema.safeParse(raw);
  return parsed.success ? parsed.data : APPLE_HOME_OFF;
}

export async function loadAppleHomeSettings(db: Db | Tx, burrowId: string): Promise<HouseAppleHomeSettings> {
  const [row] = await db
    .select({ appleHome: houses.appleHome })
    .from(houses)
    .where(eq(houses.burrowId, burrowId));
  return parseAppleHomeSettings(row?.appleHome);
}

/**
 * What Apple Home's signer may do in House, with the picks it was read with: null while Apple Home is off, so a late
 * write finds no rights. Read inside the commit, so an action checks the picks as they are when it runs.
 */
export async function appleHomeAccessFor(
  db: Db | Tx,
  burrowId: string,
  actorId: string,
): Promise<{ viewer: HouseViewer; settings: HouseAppleHomeSettings } | null> {
  const row = await loadPrincipalRow(db as Db, actorId);
  if (!row || row.burrowId !== burrowId || !appleHomePrincipal.is(row)) return null;
  const settings = await loadAppleHomeSettings(db, burrowId);
  if (!settings.enabled) return null;
  return { viewer: { role: 'member', permissions: appleHomePermissions(settings) }, settings };
}
