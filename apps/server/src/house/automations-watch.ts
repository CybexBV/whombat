/**
 * What Whombat watches for house automations (`docs/decisions/watch-defaults.md`):
 * - `house.automation_failed` starts off: an automation that didn't work once is routine.
 * - `house.automation_refused` starts off: a refused action is in the log already.
 * - `house.automation_deadline_failed` starts on: a watering valve or siren left on puts the house at risk now, and
 *   the person can switch it off.
 *
 * The three checks belong to the house (`house:<houseId>`), with one line per automation or deadline as the subject.
 */
import type { HouseAutomationWatchCheckId, HouseAutomationWatchCheckView, NeedsYouItem } from '@whombat/core';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { automations, houseAutomationAlerts, houseDevices, houses } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { registerNeedsYouSource, type SourceCtx, sourceLocale } from '../home/registry';
import { tServer } from '../i18n/catalog';
import { checkStartsOn, checkWatched, quietNow, registerChecks } from '../things/quiet/defaults';
import { dropOff, dropOn, putOff, putOn, quietBook } from '../things/quiet/store';

export const HOUSE_AUTOMATION_CHECKS = [
  { check: 'house.automation_failed', startsOn: false },
  { check: 'house.automation_refused', startsOn: false },
  { check: 'house.automation_deadline_failed', startsOn: true },
] as const satisfies readonly { check: HouseAutomationWatchCheckId; startsOn: boolean }[];

registerChecks(HOUSE_AUTOMATION_CHECKS);

/** The thing the three checks belong to, in `watch_ons` / `watch_offs` / `notice_quiets`. */
export function houseWatchThingId(houseId: string): string {
  return `house:${houseId}`;
}

function checkTitle(checkId: HouseAutomationWatchCheckId, locale?: string | null): string {
  switch (checkId) {
    case 'house.automation_failed':
      return tServer(locale, 'automations.house.watch.failed.title');
    case 'house.automation_refused':
      return tServer(locale, 'automations.house.watch.refused.title');
    case 'house.automation_deadline_failed':
      return tServer(locale, 'automations.house.watch.deadline.title');
  }
}

/** The three checks with whether each is watched now, for the house's owner. */
export async function readHouseAutomationWatchChecks(
  db: Db | Tx,
  burrowId: string,
  locale?: string | null,
): Promise<HouseAutomationWatchCheckView[]> {
  const [house] = await db.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) return [];
  const book = await quietBook(db as Db, [burrowId]);
  const quiet = book.of(houseWatchThingId(house.id));
  return HOUSE_AUTOMATION_CHECKS.map((c) => ({
    id: c.check,
    title: checkTitle(c.check, locale),
    on: checkWatched(quiet, c.check),
    startsOn: checkStartsOn(c.check),
  }));
}

/**
 * Turns one check on or off for the house: a check that starts off is on through a `watch_ons` row, one that starts on
 * is off through a `watch_offs` row. False when it already was.
 */
export async function setHouseAutomationWatch(
  tx: Tx,
  input: {
    burrowId: string;
    houseId: string;
    checkId: HouseAutomationWatchCheckId;
    on: boolean;
    byId: string;
    at: Date;
  },
): Promise<boolean> {
  const thingId = houseWatchThingId(input.houseId);
  const key = { ownerId: input.burrowId, thingId, checkId: input.checkId };
  if (checkStartsOn(input.checkId)) {
    if (input.on) return dropOff(tx, { ...key, subject: '' });
    return putOff(tx, { ...key, subject: '', subjectName: null, byId: input.byId, at: input.at });
  }
  if (input.on) return putOn(tx, { ...key, byId: input.byId, at: input.at });
  return dropOn(tx, key);
}

/** Needs you: the open alerts of watched checks, for the owner. */
export async function houseAutomationsNeedsYou(ctx: SourceCtx): Promise<NeedsYouItem[]> {
  const owner = await thePerson(ctx.db, ctx.burrowId);
  if (owner?.id !== ctx.personId) return [];
  const [house] = await ctx.db
    .select({ id: houses.id })
    .from(houses)
    .where(eq(houses.burrowId, ctx.burrowId));
  if (!house) return [];

  const open = await ctx.db
    .select()
    .from(houseAutomationAlerts)
    .where(and(eq(houseAutomationAlerts.houseId, house.id), isNull(houseAutomationAlerts.resolvedAt)))
    .orderBy(desc(houseAutomationAlerts.occurredAt))
    .limit(50);
  if (open.length === 0) return [];

  const book = await quietBook(ctx.db, [ctx.burrowId]);
  const quiet = book.of(houseWatchThingId(house.id));
  const shown = open.filter((a) => !quietNow(quiet, a.checkId, a.subject, ctx.now));
  if (shown.length === 0) return [];
  const locale = await sourceLocale(ctx);

  const autoIds = [...new Set(shown.map((a) => a.automationId).filter((id): id is string => id !== null))];
  const deviceIds = [...new Set(shown.map((a) => a.deviceId).filter((id): id is string => id !== null))];
  const autoNames = new Map(
    autoIds.length
      ? (
          await ctx.db
            .select({ id: automations.id, name: automations.name })
            .from(automations)
            .where(inArray(automations.id, autoIds))
        ).map((r) => [r.id, r.name])
      : [],
  );
  const deviceNames = new Map(
    deviceIds.length
      ? (
          await ctx.db
            .select({ id: houseDevices.id, name: houseDevices.name })
            .from(houseDevices)
            .where(inArray(houseDevices.id, deviceIds))
        ).map((r) => [r.id, r.name])
      : [],
  );

  return shown.map((alert): NeedsYouItem => {
    const name = (alert.automationId && autoNames.get(alert.automationId)) || null;
    const device = (alert.deviceId && deviceNames.get(alert.deviceId)) || null;
    const deadline = alert.checkId === 'house.automation_deadline_failed';
    const body = deadline
      ? tServer(locale, 'automations.house.watch.deadline.body', {
          device: device ?? tServer(locale, 'automations.house.watch.deadline.someDevice'),
        })
      : tServer(
          locale,
          alert.checkId === 'house.automation_refused'
            ? 'automations.house.watch.refused.body'
            : 'automations.house.watch.failed.body',
          { name: name ?? tServer(locale, 'automations.house.watch.someAutomation') },
        );
    const href = deadline || !alert.automationId ? '/house' : `/automations/${alert.automationId}`;
    return {
      id: `house_automation:${alert.id}`,
      ref: { kind: 'alert', id: alert.id },
      kind: 'alert',
      severity: deadline ? 'bad' : 'warn',
      title: checkTitle(alert.checkId, locale),
      body,
      at: alert.occurredAt.toISOString(),
      actions: [{ id: 'open', label: tServer(locale, 'phrase.open'), style: 'primary', kind: 'open', href }],
      ...(deadline && alert.deviceId
        ? { subject: { kind: 'device' as const, id: alert.deviceId, name: (device ?? '').slice(0, 120) } }
        : {}),
      nature: 'problem',
      href,
    };
  });
}

registerNeedsYouSource('house-automations', houseAutomationsNeedsYou);
