/**
 * Whether a house automation can turn an alarm off, a sequence it runs included, and the refusal an older app gets
 * when it tries to turn one on. Apps from `HOUSE_ALARM_AUTOMATIONS_MINOR` say so plainly on its page and plan card;
 * older ones would show such an automation like any other, so they can't switch it on.
 */
import { type HouseAutomationProgram, type HouseAutomationStep, houseProgramCanDisarm } from '@whombat/core';
import { HOUSE_ALARM_AUTOMATIONS_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { houseHaAutomationImports, houseSequences, houses } from '../db/schema/index';
import { ApiError } from '../lib/errors';

/** Whether an app at `minor` says when a house automation can turn an alarm off; outside a session, it does. */
export const knowsAlarmAutomations = (minor: number | undefined) =>
  minor === undefined || minor >= HOUSE_ALARM_AUTOMATIONS_MINOR;

/**
 * Whether any of these programs can turn an alarm off, following the sequences they run: the house's own, and scripts
 * brought over from Home Assistant that aren't one yet.
 */
export async function houseProgramsCanDisarm(
  db: Db | Tx,
  houseId: string,
  programs: readonly (HouseAutomationProgram | null | undefined)[],
): Promise<boolean> {
  const own = programs.flatMap((p) => (p ? [p] : []));
  if (own.some((p) => houseProgramCanDisarm(p))) return true;
  if (!own.some((p) => JSON.stringify(p.steps).includes('"sequence"'))) return false;
  const [sequences, scripts] = await Promise.all([
    db
      .select({ id: houseSequences.id, definition: houseSequences.definition })
      .from(houseSequences)
      .where(eq(houseSequences.houseId, houseId)),
    db
      .select({ id: houseHaAutomationImports.id, sequence: houseHaAutomationImports.sequence })
      .from(houseHaAutomationImports)
      .where(
        and(eq(houseHaAutomationImports.houseId, houseId), eq(houseHaAutomationImports.itemKind, 'script')),
      ),
  ]);
  const byId = new Map<string, { steps: readonly HouseAutomationStep[] }>();
  for (const s of scripts) if (s.sequence) byId.set(s.id, s.sequence);
  for (const s of sequences) byId.set(s.id, s.definition);
  return own.some((p) => houseProgramCanDisarm(p, (id) => byId.get(id)));
}

/** Refuses turning on a house automation that can turn an alarm off from an app that wouldn't say so. */
export async function refuseDisarmingForOlderApp(
  db: Db | Tx,
  burrowId: string,
  program: HouseAutomationProgram | null | undefined,
  minor: number | undefined,
): Promise<void> {
  if (!program || knowsAlarmAutomations(minor)) return;
  const [house] = await db.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, burrowId));
  if (!house || !(await houseProgramsCanDisarm(db, house.id, [program]))) return;
  throw new ApiError(
    'unavailable',
    'Update the Whombat app to turn on an automation that can turn the alarm off.',
    {
      details: { code: 'update_app' },
    },
  );
}
