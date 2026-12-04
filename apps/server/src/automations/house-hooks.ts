/**
 * House automations' side of the automations commands: checked at draft and publish, handed to the right engine when
 * published, switched or deleted. The house code is loaded when used, because it imports the automations code.
 */
import { type AutomationDefinition, startedByHouse } from '@whombat/core';
import type { ApplyContext } from '../commit/types';
import { conflict } from '../lib/errors';

/** What stops a house automation here: a device its house doesn't let automations touch, or no house at all. */
export async function houseProblems(ctx: ApplyContext, def: AutomationDefinition): Promise<string[]> {
  if (!def.house) return [];
  const { checkHouseAutomationDefinition } = await import('../house/automations-lookup');
  const house = await checkHouseAutomationDefinition(ctx.tx, ctx.services, ctx.burrow.id, def);
  return house.ok ? [] : house.problems;
}

/**
 * A house automation was published, turned on or turned off: its owner and revision follow. One the house service
 * runs shows Turning off… until the house confirmed it stopped.
 */
export async function houseChanged(
  ctx: ApplyContext,
  automationId: string,
  def: AutomationDefinition,
  change: { enabled: boolean; newVersion: boolean },
): Promise<void> {
  if (!def.house) return;
  const { applyHouseAutomationChange } = await import('../house/automations-commands');
  await applyHouseAutomationChange(ctx, automationId, def, change);
}

/** A deleted automation: a house copy waits for the house to stop it, any other row goes now. */
export async function houseDropped(ctx: ApplyContext, automationId: string): Promise<void> {
  const { dropHouseAutomation } = await import('../house/automations-commands');
  await dropHouseAutomation(ctx, automationId);
}

/**
 * A house automation runs in its engine when its trigger happens, and one a device in House starts runs when that
 * device changes: neither has a run by hand or a test run, which would switch real devices.
 */
export function refuseHouseRunNow(def: AutomationDefinition): void {
  if (def.house) throw conflict('A house automation starts on its own when its trigger happens.');
  if (startedByHouse(def))
    throw conflict(
      'This automation starts when a device in House changes, so it can’t be run or tried by hand.',
    );
}
