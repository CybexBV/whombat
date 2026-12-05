/**
 * The brought-over record of a Home Assistant automation follows its Whombat automation. Once adopted (see
 * `ha-automations-adopt.ts`) the automation is switched like any other house automation: on the Home Assistant page, in
 * the Automations list, or by Whombat itself when it can't run any more. Each of those goes through the house
 * automation change, which calls here, so the Home Assistant page, its “runs twice” and “nothing runs it” warnings and
 * the moving flow's replacement listeners all hear the same thing. Kept apart from the adoption code so the house
 * automation commands can call it without importing the automations commands.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Tx } from '../db/client';
import { houseHaAutomationImports } from '../db/schema/index';
import {
  followHouseHaOriginalsAgain,
  notifyHouseHaAutomationRuntime,
  notifyHouseHaReplacement,
} from './ha-automations-hook';

/**
 * A house automation was switched on or off: when it was brought over from Home Assistant, its record says so too,
 * signs `house.ha_automation_replacement_on` or `_off`, and tells the replacement listeners after the commit.
 */
export async function followAdoptedAutomation(
  ctx: ApplyContext,
  automationId: string,
  enabled: boolean,
): Promise<void> {
  const [row] = await ctx.tx
    .select()
    .from(houseHaAutomationImports)
    .where(
      and(
        eq(houseHaAutomationImports.id, automationId),
        eq(houseHaAutomationImports.burrowId, ctx.burrow.id),
      ),
    )
    .for('update');
  if (row?.itemKind !== 'automation' || !row.program || row.enabled === enabled) return;

  const revision = row.revision + 1;
  const haStillEnabled = row.haEnabledLastSeen && row.haSwitchedOffAt === null;
  const bothOn = enabled && haStillEnabled;
  await ctx.tx
    .update(houseHaAutomationImports)
    .set({
      enabled,
      revision,
      program: { ...row.program, revision },
      bothOnSince: bothOn ? (row.bothOnSince ?? ctx.now) : null,
      updatedAt: ctx.now,
    })
    .where(eq(houseHaAutomationImports.id, row.id));

  await ctx.emit({
    type: enabled ? 'house.ha_automation_replacement_on' : 'house.ha_automation_replacement_off',
    kind: 'System',
    text: null,
    where: 'House',
    payload: {
      houseId: row.houseId,
      sourceId: row.sourceId,
      whombatId: row.id,
      haEntityId: row.haEntityId,
      haSourceId: row.haSourceId,
      haStillEnabled,
      bothOn,
      revision,
    },
  });

  const services = ctx.services;
  const burrowId = ctx.burrow.id;
  const at = ctx.at;
  ctx.after(async () => {
    await notifyHouseHaAutomationRuntime(services, { burrowId, houseId: row.houseId, whombatIds: [row.id] });
    await notifyHouseHaReplacement(services, {
      burrowId,
      houseId: row.houseId,
      sourceId: row.sourceId,
      whombatId: row.id,
      haEntityId: row.haEntityId,
      haSourceId: row.haSourceId,
      name: row.name,
      on: enabled,
      haStillEnabled,
      at,
    });
  });
}

/**
 * A brought-over item's Whombat copy was deleted (an automation from the Automations list, a helper or sequence from
 * House's own lists): the brought-over record goes too, unless something else brought over still uses it, so the Home
 * Assistant page shows what is really there and it can be brought over again.
 */
export async function forgetBroughtOverItem(ctx: ApplyContext, whombatId: string): Promise<void> {
  const [row] = await ctx.tx
    .select()
    .from(houseHaAutomationImports)
    .where(
      and(eq(houseHaAutomationImports.id, whombatId), eq(houseHaAutomationImports.burrowId, ctx.burrow.id)),
    )
    .for('update');
  if (!row) return;
  // A copy deleted while on: the Home Assistant page and a move holding its original hear that nothing replaces it
  // any more before the record goes.
  if (row.itemKind === 'automation') await followAdoptedAutomation(ctx, row.id, false);
  else {
    const others = await ctx.tx
      .select()
      .from(houseHaAutomationImports)
      .where(eq(houseHaAutomationImports.houseId, row.houseId));
    if (others.some((o) => o.id !== row.id && usesBroughtOverId(o, row.id))) {
      if (row.enabled) {
        await ctx.tx
          .update(houseHaAutomationImports)
          .set({ enabled: false, revision: row.revision + 1, updatedAt: ctx.now })
          .where(eq(houseHaAutomationImports.id, row.id));
      }
      return;
    }
  }
  await ctx.tx.delete(houseHaAutomationImports).where(eq(houseHaAutomationImports.id, row.id));
  await ctx.emit({
    type: 'house.ha_automation_removed',
    kind: 'System',
    text: null,
    where: 'House',
    payload: { houseId: row.houseId, whombatId: row.id, kind: row.itemKind, haEntityId: row.haEntityId },
  });
  const services = ctx.services;
  const burrowId = ctx.burrow.id;
  ctx.after(async () => {
    await notifyHouseHaAutomationRuntime(services, { burrowId, houseId: row.houseId, whombatIds: [row.id] });
    await followHouseHaOriginalsAgain(services, burrowId);
  });
}

/** Whether a brought-over item names another by its Whombat id (a helper, script or scene it uses). */
export function usesBroughtOverId(row: typeof houseHaAutomationImports.$inferSelect, id: string): boolean {
  return JSON.stringify([row.program, row.sequence, row.scene]).includes(`"${id}"`);
}

/**
 * The brought-over automation that replaces Home Assistant's `entityId` and is on now, read and locked in the caller's
 * transaction, or null. A move asks this before Home Assistant's original is switched off, rather than trusting its own
 * copy of the flag, which a restart between a commit and its notice can leave behind.
 */
export async function runningReplacementOf(
  tx: Tx,
  houseId: string,
  haSourceId: string,
  entityId: string,
): Promise<string | null> {
  const rows = await tx
    .select({ id: houseHaAutomationImports.id, enabled: houseHaAutomationImports.enabled })
    .from(houseHaAutomationImports)
    .where(
      and(
        eq(houseHaAutomationImports.houseId, houseId),
        eq(houseHaAutomationImports.sourceId, haSourceId),
        eq(houseHaAutomationImports.itemKind, 'automation'),
        eq(sql`lower(${houseHaAutomationImports.haEntityId})`, entityId.toLowerCase()),
      ),
    )
    .for('update');
  return rows.find((r) => r.enabled)?.id ?? null;
}
