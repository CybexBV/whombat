/**
 * Whombat House alerts, What Whombat watches integration, and `house_alert` pushes:
 * - Declares the 9 house watch checks (`HOUSE_CHECKS`: 5 ON, 4 OFF) and registers them in `things/quiet/defaults.ts`.
 * - Evaluates live alerts from a `HouseSnapshot`, applies What Whombat watches (quiet / offs / ons / windows),
 *   and tracks open/resolved episodes in `house_alert_events` through the commit pipeline.
 * - Sends `house_alert` pushes (mapped to Control's existing `generic` kind) in EN or NL to the owner and
 *   members who hold `alerts` (and can see the underlying capability/device/source), respecting previews and
 *   quiet hours (urgent life-safety alerts bypass quiet hours).
 * - Resolves `house_alert` push taps to `HouseLink` after re-checking current owner or `alerts` permission.
 */
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  evaluateHouseAlerts,
  formatHouseAlert,
  formatHouseAlertCheckName,
  formatHouseAlertIgnoreWords,
  HOUSE_HREF,
  HOUSE_WATCH_CHECKS,
  HouseAlert,
  type HouseSnapshot,
  type HouseViewer,
  houseThingId,
  isQuietNow,
  type LinkRef,
  linkPath,
  NotificationPreferences,
  newId,
  normalizeHousePermissions,
  notificationPreferencesOf,
  type PushPayload,
  projectDevice,
  projectHouseAlerts,
  type ThingNoticeIcon,
} from '@whombat/core';
import { formatLocaleOf, safeLocaleOrNull } from '@whombat/core/i18n';
import { and, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { smartHomePrincipal } from '../automations/home-triggers';
import { defineCommand } from '../commit/types';
import {
  accounts,
  burrows,
  houseAlertEvents,
  housePermissions,
  houseRooms,
  houses,
  principals,
} from '../db/schema/index';
import { GENERIC_PUSH_TITLE, genericPushText, previewBody, previewTitle } from '../domain/push-preview';
import { thePerson } from '../domain/the-person';
import { notFound } from '../lib/errors';
import { opaqueRef, type PushTarget, registerPushResolver } from '../managed/push';
import type { MemberSession } from '../managed/trust';
import { devicesForPrincipal } from '../push/devices';
import type { Services } from '../services';
import { applyQuiet } from '../things/quiet/apply';
import { notWatched, registerChecks } from '../things/quiet/defaults';
import { thingQuiet, thingStates, writePass } from '../things/quiet/store';
import type { KindCheck, KindNotice } from '../things/quiet/types';
import { memberHousePermissions } from './access';

/** Every check in What Whombat watches for a house (5 start ON, 4 start OFF). */
export const HOUSE_CHECKS: readonly KindCheck[] = HOUSE_WATCH_CHECKS.map((spec) => ({
  check: spec.check,
  name: formatHouseAlertCheckName(spec.check, 'en'),
  nature: spec.nature,
  perItem: spec.perItem,
  startsOn: spec.startsOn,
}));

registerChecks(HOUSE_CHECKS);

const ALERT_RESOLVE_WINDOW = 200;

function iconForAlert(check: HouseAlert['check']): ThingNoticeIcon {
  switch (check) {
    case 'house.leak':
    case 'house.smoke':
    case 'house.carbon_monoxide':
    case 'house.cold_warm':
    case 'house.warning':
      return 'warn';
    case 'house.source_down':
    case 'house.device_offline':
      return 'power';
    case 'house.low_battery':
      return 'battery';
    case 'house.door_open':
      return 'door';
  }
}

/** Converts one structured `HouseAlert` to a `KindNotice` so What Whombat watches / quiet logic applies directly. */
export function houseAlertToKindNotice(alert: HouseAlert, timeZone?: string): KindNotice {
  const spec = HOUSE_WATCH_CHECKS.find((c) => c.check === alert.check);
  const formatted = formatHouseAlert(alert, 'en', { timeZone });
  return {
    id: alert.id,
    tone: alert.tone,
    icon: iconForAlert(alert.check),
    title: formatted.title.slice(0, 120),
    detail: formatted.detail.slice(0, 240),
    nature: spec?.nature ?? 'you',
    check: alert.check,
    subject: {
      id: alert.subjectId.slice(0, 160),
      name: alert.subjectName.slice(0, 80),
    },
    ignore: {
      lifts: 'fixed',
      words: formatHouseAlertIgnoreWords(alert.check, 'en').slice(0, 60),
    },
    ...(alert.check === 'house.source_down' ? { offline: true as const } : {}),
  };
}

/**
 * Filters evaluated house alerts through the house's What Whombat watches settings (`watch_offs`,
 * `watch_ons`, `notice_quiets`, `quiet_windows`). Read-only: used during snapshot loading.
 */
export async function filterHouseAlertsByWatch(
  services: Services,
  burrowId: string,
  houseId: string,
  evaluated: readonly HouseAlert[],
  now: Date,
  timeZone?: string,
): Promise<HouseAlert[]> {
  if (evaluated.length === 0) return [];
  const thingId = houseThingId(houseId);
  const [quiet, states] = await Promise.all([
    thingQuiet(services.db, burrowId, thingId),
    thingStates(services.db, thingId),
  ]);
  const lines = evaluated.map((a) => houseAlertToKindNotice(a, timeZone));
  const applied = applyQuiet({
    lines,
    quiets: quiet.quiets,
    ...notWatched(quiet),
    states,
    now,
    pass: false,
  });
  const activeIds = new Set(applied.active.map((l) => l.id));
  return evaluated.filter((a) => activeIds.has(a.id));
}

const PassStateRowSchema = z.object({
  checkId: z.string().min(1).max(80),
  subject: z.string().max(160),
  firstSeen: z.string(),
  lastSeen: z.string(),
  seenPasses: z.number().int().min(1),
  tone: z.enum(['bad', 'warn', 'info']),
});

const PassKeySchema = z.object({
  checkId: z.string().min(1).max(80),
  subject: z.string().max(160),
});

const PassClearedSchema = z.object({
  checkId: z.string().min(1).max(80),
  subject: z.string().max(160),
  clearPasses: z.number().int().min(0),
});

/**
 * Commit-pipeline command recording newly opened and resolved house alert episodes and advancing
 * What Whombat watches quiet pass state (`writePass`).
 */
export const houseSyncAlerts = defineCommand({
  name: 'house.sync_alerts',
  schema: z.object({
    houseId: z.string().min(1),
    activeAlerts: z.array(HouseAlert),
    pass: z
      .object({
        lift: z.array(PassKeySchema),
        cleared: z.array(PassClearedSchema),
        states: z.array(PassStateRowSchema),
        gone: z.array(PassKeySchema),
      })
      .optional(),
  }),
  async apply(tx, ctx, input) {
    const [house] = await tx
      .select({ id: houses.id, burrowId: houses.burrowId })
      .from(houses)
      .where(and(eq(houses.id, input.houseId), eq(houses.burrowId, ctx.burrow.id)));
    if (!house) throw notFound('House');

    const thingId = houseThingId(house.id);
    if (input.pass) {
      await writePass(tx, ctx.burrow.id, thingId, {
        lift: input.pass.lift,
        cleared: input.pass.cleared,
        states: input.pass.states.map((s) => ({
          ...s,
          firstSeen: new Date(s.firstSeen),
          lastSeen: new Date(s.lastSeen),
        })),
        gone: input.pass.gone,
      });
    }

    const existingOpen = await tx
      .select()
      .from(houseAlertEvents)
      .where(and(eq(houseAlertEvents.houseId, house.id), isNull(houseAlertEvents.resolvedAt)));

    const openByKey = new Map(existingOpen.map((row) => [row.alertKey, row]));
    const activeByKey = new Map(input.activeAlerts.map((alert) => [alert.id, alert]));

    const opened: Array<{ eventId: string; pushGroup: string; alert: HouseAlert }> = [];
    const resolved: Array<{
      eventId: string;
      pushGroup: string;
      alertKey: string;
      checkId: string;
      roomId: string | null;
      deviceId: string | null;
      capabilityId: string | null;
      sourceId: string | null;
    }> = [];

    for (const alert of input.activeAlerts) {
      if (openByKey.has(alert.id)) continue;
      const eventId = newId('houseAlertEvent');
      const pushGroup = `house_alert:${house.id}:${alert.id}`;
      await tx.insert(houseAlertEvents).values({
        id: eventId,
        houseId: house.id,
        burrowId: ctx.burrow.id,
        alertKey: alert.id,
        checkId: alert.check,
        subjectId: alert.subjectId,
        subjectName: alert.subjectName.slice(0, 120),
        roomId: alert.roomId,
        deviceId: alert.deviceId,
        capabilityId: alert.capabilityId,
        sourceId: alert.sourceId,
        urgent: alert.urgent,
        openedAt: ctx.now,
        resolvedAt: null,
        lastPushedAt: ctx.now,
        pushGroup,
      });
      await ctx.emit({
        type: 'house.alert',
        kind: 'System',
        text: null,
        where: 'House',
        payload: {
          houseId: house.id,
          eventId,
          state: 'opened',
          check: alert.check,
          subjectId: alert.subjectId,
        },
      });
      opened.push({ eventId, pushGroup, alert });
    }

    for (const row of existingOpen) {
      if (activeByKey.has(row.alertKey)) continue;
      await tx.update(houseAlertEvents).set({ resolvedAt: ctx.now }).where(eq(houseAlertEvents.id, row.id));
      await ctx.emit({
        type: 'house.alert',
        kind: 'System',
        text: null,
        where: 'House',
        payload: {
          houseId: house.id,
          eventId: row.id,
          state: 'resolved',
          check: row.checkId,
          subjectId: row.subjectId,
        },
      });
      resolved.push({
        eventId: row.id,
        pushGroup: row.pushGroup,
        alertKey: row.alertKey,
        checkId: row.checkId,
        roomId: row.roomId,
        deviceId: row.deviceId,
        capabilityId: row.capabilityId,
        sourceId: row.sourceId,
      });
    }

    return { opened, resolved };
  },
});

interface AlertRecipient {
  principalId: string;
  accountId: string | null;
  viewer: HouseViewer;
  preferences: Parameters<typeof notificationPreferencesOf>[0] | null;
}

async function loadAlertRecipients(
  services: Services,
  burrowId: string,
  houseId: string,
): Promise<AlertRecipient[]> {
  const [owner, memberRows] = await Promise.all([
    thePerson(services.db, burrowId),
    services.db
      .select({
        principalId: principals.id,
        accountId: principals.accountId,
        permissions: housePermissions.permissions,
        preferences: accounts.preferences,
      })
      .from(housePermissions)
      .innerJoin(principals, eq(principals.id, housePermissions.principalId))
      .leftJoin(accounts, eq(accounts.id, principals.accountId))
      .where(
        and(
          eq(housePermissions.houseId, houseId),
          eq(principals.burrowId, burrowId),
          eq(principals.kind, 'person'),
          isNull(principals.system),
          isNotNull(principals.memberAccess),
          isNull(principals.memberRemovedAt),
        ),
      ),
  ]);

  const out: AlertRecipient[] = [];
  const seen = new Set<string>();

  if (owner) {
    let ownerPrefs: AlertRecipient['preferences'] = null;
    if (owner.accountId) {
      const [acc] = await services.db
        .select({ preferences: accounts.preferences })
        .from(accounts)
        .where(eq(accounts.id, owner.accountId));
      ownerPrefs = acc?.preferences ?? null;
    }
    out.push({
      principalId: owner.id,
      accountId: owner.accountId,
      viewer: { role: 'owner' },
      preferences: ownerPrefs,
    });
    seen.add(owner.id);
  }

  for (const m of memberRows) {
    if (seen.has(m.principalId)) continue;
    const perms = normalizeHousePermissions(m.permissions);
    if (!perms.see || !perms.alerts) continue;
    out.push({
      principalId: m.principalId,
      accountId: m.accountId,
      viewer: { role: 'member', permissions: perms },
      preferences: m.preferences,
    });
    seen.add(m.principalId);
  }

  return out;
}

function visibilityForViewer(snapshot: HouseSnapshot, viewer: HouseViewer) {
  const allCapsById = new Map(snapshot.devices.flatMap((d) => d.capabilities.map((c) => [c.id, c])));
  const visibleCapIds = new Set<string>();
  const visibleDeviceIds = new Set<string>();
  const visibleSourceIds = new Set<string>();
  for (const raw of snapshot.devices) {
    const projected = projectDevice(raw, viewer, {
      houseLimits: snapshot.climateLimits,
      houseTempUnit: snapshot.temperatureUnit ?? 'C',
      allCapsById,
      mode: 'primary',
    });
    if (!projected) continue;
    visibleDeviceIds.add(raw.id);
    visibleSourceIds.add(raw.source.sourceId);
    for (const c of projected.allCapabilities) visibleCapIds.add(c.id);
  }
  return {
    visibleCapIds,
    visibleDeviceIds,
    visibleSourceIds,
    includeAllSourcesForOwner: true,
  };
}

function localeOfPrefs(preferences: unknown): string | null {
  const raw = safeLocaleOrNull((preferences as { locale?: unknown } | null)?.locale);
  return raw ? formatLocaleOf(raw) : null;
}

async function deliverHouseAlertPush(
  services: Services,
  recipient: AlertRecipient,
  burrowSlug: string,
  burrowTimeZone: string,
  event: { eventId: string; pushGroup: string; alert: HouseAlert },
  now: Date,
): Promise<boolean> {
  const rawPrefs = notificationPreferencesOf(recipient.preferences ?? {});
  const parsedPrefs = NotificationPreferences.safeParse(rawPrefs);
  const prefs = parsedPrefs.success ? parsedPrefs.data : DEFAULT_NOTIFICATION_PREFERENCES;
  if (!event.alert.urgent && isQuietNow(prefs, now, burrowTimeZone)) {
    return false;
  }

  const locale = localeOfPrefs(recipient.preferences);
  const formatted = formatHouseAlert(event.alert, locale, { timeZone: burrowTimeZone });
  const link: LinkRef = {
    type: 'house',
    ...(event.alert.roomId ? { roomId: event.alert.roomId } : {}),
  };
  const path = linkPath(burrowSlug, link);
  const previewsOff = prefs.previews === false;

  const title = previewsOff ? GENERIC_PUSH_TITLE : previewTitle(formatted.title);
  const body = previewsOff ? genericPushText('house_alert', locale) : previewBody(formatted.detail);
  const payload: PushPayload = {
    burrow: burrowSlug,
    notificationId: null,
    houseAlertId: event.eventId,
    kind: 'house_alert',
    title,
    body,
    path,
    ...(previewsOff ? { preview: false } : {}),
  };

  if (services.push.control) {
    await services.push.control([recipient.principalId], payload, {
      group: event.pushGroup,
      ...(previewsOff ? {} : { preview: { title, body } }),
    });
    return true;
  }

  const devices = await devicesForPrincipal(services.db, recipient.principalId);
  if (devices.length === 0) return false;
  await services.push.sendAll(devices, payload);
  return true;
}

/**
 * Evaluates a house's active alerts, commits opened/resolved alert episodes and quiet pass updates,
 * and sends localized `house_alert` pushes (or clears resolved pushes).
 */
export async function syncHouseAlertsPass(
  services: Services,
  burrowId: string,
  snapshot: HouseSnapshot,
): Promise<{ openedCount: number; resolvedCount: number; pushedCount: number }> {
  if (services.schemaAccess === 'read-only') {
    return { openedCount: 0, resolvedCount: 0, pushedCount: 0 };
  }

  const now = services.clock();
  const timeZone = snapshot.timeZone ?? 'UTC';
  const evaluated = evaluateHouseAlerts(snapshot, now);
  const thingId = houseThingId(snapshot.houseId);

  const [quiet, states, existingOpen, burrowRows] = await Promise.all([
    thingQuiet(services.db, burrowId, thingId),
    thingStates(services.db, thingId),
    services.db
      .select({ id: houseAlertEvents.id, alertKey: houseAlertEvents.alertKey })
      .from(houseAlertEvents)
      .where(and(eq(houseAlertEvents.houseId, snapshot.houseId), isNull(houseAlertEvents.resolvedAt))),
    services.db
      .select({ slug: burrows.slug, timeZone: burrows.timeZone })
      .from(burrows)
      .where(eq(burrows.id, burrowId)),
  ]);

  const burrow = burrowRows[0];
  if (!burrow) return { openedCount: 0, resolvedCount: 0, pushedCount: 0 };

  const lines = evaluated.map((a) => houseAlertToKindNotice(a, timeZone));
  const applied = applyQuiet({
    lines,
    quiets: quiet.quiets,
    ...notWatched(quiet),
    states,
    now,
    pass: true,
  });
  const activeIds = new Set(applied.active.map((l) => l.id));
  const activeAlerts = evaluated.filter((a) => activeIds.has(a.id));

  const openKeys = new Set(existingOpen.map((r) => r.alertKey));
  const hasNewOpen = activeAlerts.some((a) => !openKeys.has(a.id));
  const hasResolved = existingOpen.some((r) => !activeIds.has(r.alertKey));
  const hasPassWrites =
    applied.lift.length > 0 ||
    applied.cleared.length > 0 ||
    applied.gone.length > 0 ||
    applied.states.length > 0;

  if (!hasNewOpen && !hasResolved && !hasPassWrites) {
    return { openedCount: 0, resolvedCount: 0, pushedCount: 0 };
  }

  const actorId = await smartHomePrincipal.ensure(services, burrowId);
  const committed = await services.pipeline.commit(
    houseSyncAlerts,
    {
      houseId: snapshot.houseId,
      activeAlerts,
      pass: {
        lift: applied.lift.map((r) => ({ checkId: r.checkId, subject: r.subject })),
        cleared: applied.cleared.map((r) => ({
          checkId: r.checkId,
          subject: r.subject,
          clearPasses: r.clearPasses,
        })),
        states: applied.states.map((s) => ({
          checkId: s.checkId,
          subject: s.subject,
          firstSeen: s.firstSeen.toISOString(),
          lastSeen: s.lastSeen.toISOString(),
          seenPasses: s.seenPasses,
          tone: s.tone,
        })),
        gone: applied.gone.map((g) => ({ checkId: g.checkId, subject: g.subject })),
      },
    },
    { burrowId, actorId },
  );

  if (committed.status !== 'ok') {
    return { openedCount: 0, resolvedCount: 0, pushedCount: 0 };
  }

  const { opened, resolved } = committed.result;
  let pushedCount = 0;

  if (opened.length > 0 || resolved.length > 0) {
    const recipients = await loadAlertRecipients(services, burrowId, snapshot.houseId);
    const visByPrincipal = new Map(
      recipients.map((r) => [r.principalId, visibilityForViewer(snapshot, r.viewer)]),
    );

    for (const item of opened) {
      for (const recipient of recipients) {
        const vis = visByPrincipal.get(recipient.principalId);
        if (!vis) continue;
        const allowed = projectHouseAlerts([item.alert], recipient.viewer, vis);
        if (!allowed || allowed.length === 0) continue;
        const sent = await deliverHouseAlertPush(
          services,
          recipient,
          burrow.slug,
          burrow.timeZone || timeZone,
          item,
          now,
        );
        if (sent) pushedCount += 1;
      }
    }

    if (resolved.length > 0 && services.push.control) {
      const recipientIds = recipients.map((r) => r.principalId);
      if (recipientIds.length > 0) {
        for (const item of resolved) {
          const payload: PushPayload = {
            burrow: burrow.slug,
            notificationId: null,
            houseAlertId: item.eventId,
            kind: 'house_alert',
            title: GENERIC_PUSH_TITLE,
            body: genericPushText('house_alert', 'en'),
            path: linkPath(burrow.slug, {
              type: 'house',
              ...(item.roomId ? { roomId: item.roomId } : {}),
            }),
          };
          await services.push.control(recipientIds, payload, {
            group: item.pushGroup,
            clear: true,
          });
        }
      }
    }
  }

  return {
    openedCount: opened.length,
    resolvedCount: resolved.length,
    pushedCount,
  };
}

/**
 * Registers the `push.resolve` resolver for `house_alert` pushes.
 * Re-checks live owner or `house_permissions` (`see && alerts`) at tap time so a member whose
 * permission was revoked after the push was sent cannot open it.
 */
export function registerHouseAlertPushResolver(services: Services): () => void {
  return registerPushResolver(services, async (accountId, ref): Promise<PushTarget | null> => {
    const people = await services.db
      .select({
        id: principals.id,
        burrowId: principals.burrowId,
        memberAccess: principals.memberAccess,
        memberRemovedAt: principals.memberRemovedAt,
      })
      .from(principals)
      .where(
        and(eq(principals.accountId, accountId), eq(principals.kind, 'person'), isNull(principals.system)),
      );
    if (people.length === 0) return null;

    const burrowIds = [...new Set(people.map((p) => p.burrowId))];
    const rows = await services.db
      .select({
        id: houseAlertEvents.id,
        houseId: houseAlertEvents.houseId,
        burrowId: houseAlertEvents.burrowId,
        roomId: houseAlertEvents.roomId,
      })
      .from(houseAlertEvents)
      .where(inArray(houseAlertEvents.burrowId, burrowIds))
      .orderBy(desc(houseAlertEvents.openedAt))
      .limit(ALERT_RESOLVE_WINDOW);

    const key = services.config.WHOMBAT_MASTER_KEY;
    const hit = rows.find((r) => opaqueRef('ref', `house_alert:${r.id}`, key) === ref);
    if (!hit) return null;

    const person = people.find((p) => p.burrowId === hit.burrowId);
    if (!person || person.memberRemovedAt !== null) return null;

    let allowed = false;
    if (person.memberAccess === null) {
      const owner = await thePerson(services.db, hit.burrowId);
      allowed = owner?.id === person.id;
    } else {
      const perms = await memberHousePermissions(services.db, hit.burrowId, person.id);
      allowed = perms.see && perms.alerts;
    }
    if (!allowed) return null;

    const [burrow] = await services.db
      .select({ slug: burrows.slug })
      .from(burrows)
      .where(eq(burrows.id, hit.burrowId));
    if (!burrow) return null;

    let roomId: string | undefined;
    if (hit.roomId) {
      const [room] = await services.db
        .select({ id: houseRooms.id })
        .from(houseRooms)
        .where(and(eq(houseRooms.id, hit.roomId), eq(houseRooms.houseId, hit.houseId)));
      if (room) roomId = room.id;
    }

    return {
      burrow: burrow.slug,
      link: { type: 'house', ...(roomId ? { roomId } : {}) },
    };
  });
}

/**
 * Checks whether a member may open a resolved `HouseLink` push target (`memberPushTarget`):
 * requires `see && alerts` in `house_permissions`, and if `roomId` is present it must belong to
 * that burrow's house.
 */
export async function memberMayOpenHouseAlert(
  services: Services,
  member: MemberSession,
  roomId?: string,
): Promise<boolean> {
  const perms = await memberHousePermissions(services.db, member.burrowId, member.principalId);
  if (!perms.see || !perms.alerts) return false;
  if (!roomId) return true;
  const [room] = await services.db
    .select({ id: houseRooms.id })
    .from(houseRooms)
    .innerJoin(houses, eq(houses.id, houseRooms.houseId))
    .where(and(eq(houses.burrowId, member.burrowId), eq(houseRooms.id, roomId)));
  return Boolean(room);
}

/** Convenience href for House in What Whombat watches records. */
export { HOUSE_HREF };
