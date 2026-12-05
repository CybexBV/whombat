/**
 * Whombat House alerts, What Whombat watches integration, and `house_alert` pushes:
 * - Declares the 10 house watch checks (`HOUSE_CHECKS`: 6 ON, 4 OFF) and registers them in `things/quiet/defaults.ts`.
 * - Evaluates live alerts from a `HouseSnapshot`, applies What Whombat watches (quiet / offs / ons / windows)
 *   on its 5-minute pass rhythm, sustains warm-cold readings for 30 minutes, keeps open alerts open across
 *   unknown/unavailable readings, and tracks episodes in `house_alert_events` through the commit pipeline.
 * - Sends `house_alert` pushes (both Control push and web/device push) in EN or NL to the owner and members
 *   who hold `alerts` (and can see the underlying capability/device/source), respecting previews, each
 *   recipient's time zone, and quiet hours (urgent life-safety alerts bypass quiet hours; held alerts push
 *   on the first pass after quiet hours end).
 * - Resolves `house_alert` push taps to `HouseLink` after re-checking current owner or `alerts` permission.
 */
import {
  compareHouseAlerts,
  convertTemp,
  DEFAULT_NOTIFICATION_PREFERENCES,
  evaluateHouseAlerts,
  filterSustainedColdWarmAlerts,
  formatHouseAlert,
  formatHouseAlertCheckName,
  formatHouseAlertIgnoreWords,
  HOUSE_HREF,
  HOUSE_WATCH_CHECKS,
  HouseAlert,
  type HouseSnapshot,
  type HouseViewer,
  type HouseWatchCheckId,
  houseThingId,
  houseWatchCheckSpec,
  isHouseAlertClearlyResolved,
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
  type NoticeQuietRow,
  type NoticeStateRow,
  principals,
} from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { zoneOf } from '../domain/notify';
import { GENERIC_PUSH_TITLE, genericPushText, previewBody, previewTitle } from '../domain/push-preview';
import { thePerson } from '../domain/the-person';
import { notFound } from '../lib/errors';
import { opaqueRef, type PushTarget, registerPushResolver } from '../managed/push';
import type { MemberSession } from '../managed/trust';
import { devicesForPrincipal } from '../push/devices';
import type { Services } from '../services';
import { applyQuiet, rowEnds, type Skipped } from '../things/quiet/apply';
import { notWatched, registerChecks } from '../things/quiet/defaults';
import { type ThingQuiet, thingQuiet, thingStates, writePass } from '../things/quiet/store';
import type { KindCheck, KindNotice } from '../things/quiet/types';
import { isHeldRow } from '../things/quiet/windows';
import { memberHousePermissions } from './access';

/** Every check in What Whombat watches for a house (6 start ON, 4 start OFF). */
export const HOUSE_CHECKS: readonly KindCheck[] = HOUSE_WATCH_CHECKS.map((spec) => ({
  check: spec.check,
  name: formatHouseAlertCheckName(spec.check, 'en'),
  nature: spec.nature,
  perItem: spec.perItem,
  startsOn: spec.startsOn,
}));

registerChecks(HOUSE_CHECKS);

/** Cadence for writing What Whombat watches quiet pass state (matches the 5-minute rhythm assumed by `FIXED_PASSES`). */
export const HOUSE_WATCH_PASS_MS = 5 * 60_000;

const ALERT_RESOLVE_WINDOW = 200;

const lastWatchPassByServices = new WeakMap<Services, Map<string, number>>();

function watchPassMapFor(services: Services): Map<string, number> {
  let map = lastWatchPassByServices.get(services);
  if (!map) {
    map = new Map();
    lastWatchPassByServices.set(services, map);
  }
  return map;
}

function iconForAlert(check: HouseAlert['check']): ThingNoticeIcon {
  switch (check) {
    case 'house.leak':
    case 'house.smoke':
    case 'house.carbon_monoxide':
    case 'house.gas_heat':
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

function isUrgentHouseCheck(checkId: string): boolean {
  const spec = HOUSE_WATCH_CHECKS.find((c) => c.check === checkId);
  return spec?.urgent === true;
}

function hasExplicitQuietHolding(
  quiets: readonly NoticeQuietRow[],
  checkId: string,
  subjectId: string,
  now: Date,
): boolean {
  return quiets.some((q) => q.checkId === checkId && q.subject === subjectId && !rowEnds(q, undefined, now));
}

/**
 * Applies What Whombat watches rules to house alerts: urgent life-safety checks (water leak, smoke,
 * carbon monoxide, gas/heat) ignore House quiet windows and causes so they are never silenced, while
 * non-urgent alerts obey quiet windows as normal. Explicit per-item Ignores, snoozes, and check offs
 * still apply to both groups.
 */
function applyHouseWatchQuiet(input: {
  evaluated: readonly HouseAlert[];
  quiet: ThingQuiet;
  states: readonly NoticeStateRow[];
  now: Date;
  pass: boolean;
  skipped?: Skipped;
  timeZone?: string;
}) {
  const watchFilter = notWatched(input.quiet);
  const urgentLines: KindNotice[] = [];
  const nonUrgentLines: KindNotice[] = [];
  for (const alert of input.evaluated) {
    const line = houseAlertToKindNotice(alert, input.timeZone);
    if (alert.urgent) urgentLines.push(line);
    else nonUrgentLines.push(line);
  }

  const urgentQuiets: NoticeQuietRow[] = [];
  const nonUrgentQuiets: NoticeQuietRow[] = [];
  for (const row of input.quiet.quiets) {
    if (isUrgentHouseCheck(row.checkId)) urgentQuiets.push(row);
    else nonUrgentQuiets.push(row);
  }

  const urgentStates: NoticeStateRow[] = [];
  const nonUrgentStates: NoticeStateRow[] = [];
  for (const st of input.states) {
    if (isUrgentHouseCheck(st.checkId)) urgentStates.push(st);
    else nonUrgentStates.push(st);
  }

  const urgentApplied = applyQuiet({
    lines: urgentLines,
    quiets: urgentQuiets,
    offs: watchFilter.offs,
    unwatched: watchFilter.unwatched,
    windows: [],
    cause: null,
    states: urgentStates,
    now: input.now,
    pass: input.pass,
    skipped: input.skipped,
  });

  const nonUrgentApplied = applyQuiet({
    lines: nonUrgentLines,
    quiets: nonUrgentQuiets,
    ...watchFilter,
    states: nonUrgentStates,
    now: input.now,
    pass: input.pass,
    skipped: input.skipped,
  });

  const activeLineIds = new Set<string>([
    ...urgentApplied.active.map((l) => l.id),
    ...nonUrgentApplied.active.map((l) => l.id),
  ]);
  const explicitlyQuietedIds = new Set<string>(
    [...urgentApplied.quiet, ...nonUrgentApplied.quiet]
      .filter((q) => !isHeldRow(q.row))
      .map((q) => q.line.id),
  );
  const droppedColdSubjects = new Set(
    nonUrgentApplied.dropped
      .filter((l) => l.check === 'house.cold_warm')
      .map((l) => l.subject?.id ?? '')
      .filter(Boolean),
  );

  return {
    watchFilter,
    activeLineIds,
    explicitlyQuietedIds,
    droppedColdSubjects,
    nonUrgentHeld: nonUrgentApplied.held,
    lift: [...urgentApplied.lift, ...nonUrgentApplied.lift],
    cleared: [...urgentApplied.cleared, ...nonUrgentApplied.cleared],
    states: [...urgentApplied.states, ...nonUrgentApplied.states],
    gone: [...urgentApplied.gone, ...nonUrgentApplied.gone],
  };
}

function buildUnavailableOpenAlert(
  row: {
    alertKey: string;
    checkId: HouseWatchCheckId;
    subjectId: string;
    subjectName: string;
    roomId: string | null;
    deviceId: string | null;
    capabilityId: string | null;
    sourceId: string | null;
    openedAt: Date;
  },
  snapshot: HouseSnapshot,
): HouseAlert {
  const spec = houseWatchCheckSpec(row.checkId);
  const device = row.deviceId ? snapshot.devices.find((d) => d.id === row.deviceId) : undefined;
  const cap = row.capabilityId
    ? snapshot.devices.flatMap((d) => d.capabilities).find((c) => c.id === row.capabilityId)
    : undefined;
  const resolvedRoomId =
    device && device.placement === 'room'
      ? device.roomId
      : row.roomId && snapshot.rooms.some((r) => r.id === row.roomId)
        ? row.roomId
        : null;
  const roomName = resolvedRoomId
    ? (snapshot.rooms.find((r) => r.id === resolvedRoomId)?.name ?? null)
    : null;
  const subjectName =
    row.checkId === 'house.door_open'
      ? cap?.name || device?.name || row.subjectName
      : device?.name || row.subjectName;
  const dc = cap?.meta.deviceClass?.toLowerCase();
  const hazard = row.checkId === 'house.gas_heat' ? (dc === 'heat' ? 'heat' : 'gas') : undefined;
  const coldWatch = row.checkId === 'house.cold_warm' ? cap?.meta.coldWatch : undefined;
  const houseTempUnit = snapshot.temperatureUnit ?? 'C';
  return {
    id: row.alertKey,
    check: row.checkId,
    subjectId: row.subjectId,
    subjectName,
    tone: spec.tone,
    urgent: spec.urgent,
    roomId: resolvedRoomId,
    roomName,
    deviceId: row.deviceId,
    capabilityId: row.capabilityId,
    sourceId: row.sourceId,
    since: row.openedAt.toISOString(),
    ...(hazard ? { hazard } : {}),
    ...(coldWatch
      ? {
          coldKind: coldWatch.kind,
          limitTemp: convertTemp(coldWatch.maxTemp, coldWatch.unit, houseTempUnit),
          tempUnit: houseTempUnit,
        }
      : {}),
    sensorUnavailable: true,
  };
}

/**
 * Filters evaluated house alerts through the house's What Whombat watches settings (`watch_offs`,
 * `watch_ons`, `notice_quiets`, `quiet_windows` — urgent life-safety alerts ignore quiet windows),
 * applies the 30-minute `house.cold_warm` sustain window, and re-attaches still-open alert episodes
 * whose sensor or source is currently unavailable (marked `sensorUnavailable: true`) so they stay
 * visible on the House page until a clearly fine reading clears them. Read-only: used during snapshot
 * loading.
 */
export async function filterHouseAlertsByWatch(
  services: Services,
  burrowId: string,
  snapshot: HouseSnapshot,
  evaluated: readonly HouseAlert[],
  now: Date,
): Promise<HouseAlert[]> {
  const thingId = houseThingId(snapshot.houseId);
  const [quiet, states, openRows] = await Promise.all([
    thingQuiet(services.db, burrowId, thingId),
    thingStates(services.db, thingId),
    services.db
      .select({
        alertKey: houseAlertEvents.alertKey,
        checkId: houseAlertEvents.checkId,
        subjectId: houseAlertEvents.subjectId,
        subjectName: houseAlertEvents.subjectName,
        roomId: houseAlertEvents.roomId,
        deviceId: houseAlertEvents.deviceId,
        capabilityId: houseAlertEvents.capabilityId,
        sourceId: houseAlertEvents.sourceId,
        openedAt: houseAlertEvents.openedAt,
      })
      .from(houseAlertEvents)
      .where(and(eq(houseAlertEvents.houseId, snapshot.houseId), isNull(houseAlertEvents.resolvedAt))),
  ]);
  if (evaluated.length === 0 && openRows.length === 0) return [];

  const applied = applyHouseWatchQuiet({
    evaluated,
    quiet,
    states,
    now,
    pass: false,
    timeZone: snapshot.timeZone,
  });
  const quietActive = evaluated.filter((a) => applied.activeLineIds.has(a.id));
  const firstSeenBySubject = new Map<string, Date>();
  for (const st of states) {
    if (st.checkId === 'house.cold_warm') {
      firstSeenBySubject.set(st.subject, st.firstSeen);
    }
  }
  const alreadyOpenIds = new Set(openRows.map((r) => r.alertKey));
  const out = filterSustainedColdWarmAlerts(quietActive, firstSeenBySubject, now, { alreadyOpenIds });

  const shownIds = new Set(out.map((a) => a.id));
  const evaluatedIds = new Set(evaluated.map((a) => a.id));
  for (const row of openRows) {
    if (shownIds.has(row.alertKey)) continue;
    if (evaluatedIds.has(row.alertKey)) continue;
    const turnedOff =
      applied.watchFilter.unwatched(row.checkId) ||
      applied.watchFilter.offs.some(
        (o) => o.checkId === row.checkId && (o.subject === '' || o.subject === row.subjectId),
      );
    if (turnedOff) continue;
    if (hasExplicitQuietHolding(quiet.quiets, row.checkId, row.subjectId, now)) continue;
    if (!isUrgentHouseCheck(row.checkId) && applied.nonUrgentHeld !== null) continue;
    if (
      isHouseAlertClearlyResolved(
        {
          checkId: row.checkId,
          subjectId: row.subjectId,
          deviceId: row.deviceId,
          capabilityId: row.capabilityId,
          sourceId: row.sourceId,
        },
        snapshot,
      )
    ) {
      continue;
    }
    out.push(buildUnavailableOpenAlert(row, snapshot));
    shownIds.add(row.alertKey);
  }

  out.sort(compareHouseAlerts);
  return out;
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
    timeZone: z.string().optional(),
    activeAlerts: z.array(HouseAlert),
    resolveEventIds: z.array(z.string().min(1)),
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
    const resolveIdSet = new Set(input.resolveEventIds);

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
      pushedPrincipalIds: string[];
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
        lastPushedAt: null,
        pushedPrincipalIds: [],
        pushGroup,
      });
      const formatted = formatHouseAlert(alert, 'en', { timeZone: input.timeZone });
      await ctx.emit({
        type: 'house.alert',
        kind: 'System',
        text: formatted.title,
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
      if (!resolveIdSet.has(row.id)) continue;
      await tx.update(houseAlertEvents).set({ resolvedAt: ctx.now }).where(eq(houseAlertEvents.id, row.id));
      await ctx.emit({
        type: 'house.alert',
        kind: 'System',
        text: `${row.subjectName} cleared`,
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
        pushedPrincipalIds: row.pushedPrincipalIds ?? [],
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
  const recipientZone = zoneOf(
    (recipient.preferences as { timeZone?: string | null } | null)?.timeZone,
    burrowTimeZone,
  );
  if (!event.alert.urgent && isQuietNow(prefs, now, recipientZone)) {
    return false;
  }

  const locale = localeOfPrefs(recipient.preferences);
  const formatted = formatHouseAlert(event.alert, locale, { timeZone: recipientZone });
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
    ...(event.alert.urgent ? { urgent: true } : {}),
  };
  const options = {
    group: event.pushGroup,
    ...(previewsOff ? {} : { preview: { title, body } }),
    ...(event.alert.urgent ? { urgent: true } : {}),
  };

  let sent = false;
  if (services.push.control) {
    try {
      await services.push.control([recipient.principalId], payload, options);
      sent = true;
    } catch (err) {
      services.log.warn(
        { principalId: recipient.principalId, err: String(err) },
        'house push: control push failed',
      );
    }
  }

  try {
    const devices = await devicesForPrincipal(services.db, recipient.principalId);
    if (devices.length > 0) {
      const outcomes = await services.push.sendAll(devices, payload);
      if (outcomes.some((o) => o === 'sent')) {
        sent = true;
      }
    }
  } catch (err) {
    services.log.warn(
      { principalId: recipient.principalId, err: String(err) },
      'house push: device push failed',
    );
  }

  return sent;
}

/**
 * Evaluates a house's active alerts, commits opened/resolved alert episodes and quiet pass updates
 * (keeping What Whombat watches' quiet pass writes on a 5-minute rhythm), and sends localized
 * `house_alert` pushes (including delayed pushes once quiet hours or Do Not Disturb end) or clears
 * resolved pushes.
 */
export async function syncHouseAlertsPass(
  services: Services,
  burrowId: string,
  snapshot: HouseSnapshot,
  opts?: { watchPass?: boolean },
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
      .select({
        id: houseAlertEvents.id,
        alertKey: houseAlertEvents.alertKey,
        checkId: houseAlertEvents.checkId,
        subjectId: houseAlertEvents.subjectId,
        deviceId: houseAlertEvents.deviceId,
        capabilityId: houseAlertEvents.capabilityId,
        sourceId: houseAlertEvents.sourceId,
        pushGroup: houseAlertEvents.pushGroup,
        pushedPrincipalIds: houseAlertEvents.pushedPrincipalIds,
      })
      .from(houseAlertEvents)
      .where(and(eq(houseAlertEvents.houseId, snapshot.houseId), isNull(houseAlertEvents.resolvedAt))),
    services.db
      .select({ slug: burrows.slug, timeZone: burrows.timeZone })
      .from(burrows)
      .where(eq(burrows.id, burrowId)),
  ]);

  const burrow = burrowRows[0];
  if (!burrow) return { openedCount: 0, resolvedCount: 0, pushedCount: 0 };

  const watchPasses = watchPassMapFor(services);
  const lastWatchPass = watchPasses.get(snapshot.houseId);
  const isWatchPass =
    opts?.watchPass ?? (lastWatchPass === undefined || now.getTime() - lastWatchPass >= HOUSE_WATCH_PASS_MS);

  const anySourceStarting = (snapshot.startingSourceIds?.length ?? 0) > 0;
  const anySourceNotAnswering = snapshot.sourcesNotAnswering.length > 0 || anySourceStarting;
  const skipped = anySourceNotAnswering
    ? (check: string) => (check === 'house.source_down' ? anySourceStarting : true)
    : undefined;

  const applied = applyHouseWatchQuiet({
    evaluated,
    quiet,
    states,
    now,
    pass: isWatchPass,
    skipped,
    timeZone,
  });

  const quietActiveAlerts = evaluated.filter((a) => applied.activeLineIds.has(a.id));
  const { droppedColdSubjects, watchFilter } = applied;

  // Track `house.cold_warm` firstSeen in What Whombat watches state promptly on 30-second checks
  // without advancing `clearPasses` or lifting Ignores off the 5-minute rhythm.
  const firstSeenBySubject = new Map<string, Date>();
  for (const st of states) {
    if (st.checkId === 'house.cold_warm') {
      firstSeenBySubject.set(st.subject, st.firstSeen);
    }
  }

  const warmColdSubjects = new Set<string>();
  const coldWarmNewStates: Array<{
    checkId: string;
    subject: string;
    firstSeen: string;
    lastSeen: string;
    seenPasses: number;
    tone: 'bad' | 'warn' | 'info';
  }> = [];
  for (const alert of quietActiveAlerts) {
    if (alert.check !== 'house.cold_warm') continue;
    warmColdSubjects.add(alert.subjectId);
    if (!firstSeenBySubject.has(alert.subjectId)) {
      firstSeenBySubject.set(alert.subjectId, now);
      coldWarmNewStates.push({
        checkId: 'house.cold_warm',
        subject: alert.subjectId,
        firstSeen: now.toISOString(),
        lastSeen: now.toISOString(),
        seenPasses: 1,
        tone: alert.tone,
      });
    }
  }

  const coldWarmClearedSubjects = new Set<string>();
  const coldWarmClearedStates: Array<{ checkId: string; subject: string }> = [];
  for (const st of states) {
    if (st.checkId !== 'house.cold_warm') continue;
    if (warmColdSubjects.has(st.subject)) continue;
    const capId = st.subject.startsWith('cap:') ? st.subject.slice('cap:'.length) : null;
    const clearlyCold =
      droppedColdSubjects.has(st.subject) ||
      isHouseAlertClearlyResolved(
        {
          checkId: 'house.cold_warm',
          subjectId: st.subject,
          deviceId: null,
          capabilityId: capId,
          sourceId: null,
        },
        snapshot,
      );
    if (clearlyCold) {
      coldWarmClearedSubjects.add(st.subject);
      coldWarmClearedStates.push({ checkId: 'house.cold_warm', subject: st.subject });
    }
  }

  const alreadyOpenIds = new Set(existingOpen.map((r) => r.alertKey));
  const activeAlerts = filterSustainedColdWarmAlerts(quietActiveAlerts, firstSeenBySubject, now, {
    alreadyOpenIds,
  });

  const activeByKey = new Map(activeAlerts.map((a) => [a.id, a]));

  // A House quiet window never resolves an open alert: only an explicit per-item Ignore/snooze,
  // turning the check/item off, or a clearly fine reading resolves an open episode.
  const resolveEventIds: string[] = [];
  for (const row of existingOpen) {
    if (activeByKey.has(row.alertKey)) continue;
    const turnedOff =
      watchFilter.unwatched(row.checkId) ||
      watchFilter.offs.some(
        (o) => o.checkId === row.checkId && (o.subject === '' || o.subject === row.subjectId),
      );
    const explicitlyQuieted =
      applied.explicitlyQuietedIds.has(row.alertKey) ||
      hasExplicitQuietHolding(quiet.quiets, row.checkId, row.subjectId, now);
    if (
      explicitlyQuieted ||
      turnedOff ||
      isHouseAlertClearlyResolved(
        {
          checkId: row.checkId,
          subjectId: row.subjectId,
          deviceId: row.deviceId,
          capabilityId: row.capabilityId,
          sourceId: row.sourceId,
        },
        snapshot,
      )
    ) {
      resolveEventIds.push(row.id);
    }
  }

  const passPayload = isWatchPass
    ? {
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
        gone: applied.gone
          .filter(
            (g) =>
              Boolean(applied.nonUrgentHeld) ||
              g.checkId !== 'house.cold_warm' ||
              coldWarmClearedSubjects.has(g.subject),
          )
          .map((g) => ({ checkId: g.checkId, subject: g.subject })),
      }
    : coldWarmNewStates.length > 0 || coldWarmClearedStates.length > 0
      ? {
          lift: [] as Array<{ checkId: string; subject: string }>,
          cleared: [] as Array<{ checkId: string; subject: string; clearPasses: number }>,
          states: coldWarmNewStates,
          gone: coldWarmClearedStates,
        }
      : undefined;

  const hasNewOpen = activeAlerts.some((a) => !alreadyOpenIds.has(a.id));
  const hasResolved = resolveEventIds.length > 0;
  const hasPassWrites = Boolean(
    passPayload &&
      (passPayload.lift.length > 0 ||
        passPayload.cleared.length > 0 ||
        passPayload.states.length > 0 ||
        passPayload.gone.length > 0),
  );

  let opened: Array<{ eventId: string; pushGroup: string; alert: HouseAlert }> = [];
  let resolved: Array<{
    eventId: string;
    pushGroup: string;
    alertKey: string;
    checkId: string;
    roomId: string | null;
    deviceId: string | null;
    capabilityId: string | null;
    sourceId: string | null;
    pushedPrincipalIds: string[];
  }> = [];

  if (hasNewOpen || hasResolved || hasPassWrites) {
    const actorId = await smartHomePrincipal.ensure(services, burrowId);
    const committed = await services.pipeline.commit(
      houseSyncAlerts,
      {
        houseId: snapshot.houseId,
        timeZone: burrow.timeZone || timeZone,
        activeAlerts,
        resolveEventIds,
        ...(passPayload ? { pass: passPayload } : {}),
      },
      { burrowId, actorId },
    );
    if (committed.status !== 'ok') {
      return { openedCount: 0, resolvedCount: 0, pushedCount: 0 };
    }
    opened = committed.result.opened;
    resolved = committed.result.resolved;
  }

  if (isWatchPass) {
    watchPasses.set(snapshot.houseId, now.getTime());
  }

  // Push both newly opened alerts and still-open active alerts that haven't yet reached an eligible
  // recipient (for example, after that person's quiet hours or Do Not Disturb ended).
  const openActiveEvents: Array<{
    eventId: string;
    pushGroup: string;
    alert: HouseAlert;
    pushedPrincipalIds: string[];
  }> = [
    ...opened.map((item) => ({ ...item, pushedPrincipalIds: [] })),
    ...existingOpen.flatMap((row) => {
      const alert = activeByKey.get(row.alertKey);
      if (!alert) return [];
      return [
        {
          eventId: row.id,
          pushGroup: row.pushGroup,
          alert,
          pushedPrincipalIds: row.pushedPrincipalIds ?? [],
        },
      ];
    }),
  ];

  let pushedCount = 0;

  if (openActiveEvents.length > 0 || resolved.length > 0) {
    const recipients = await loadAlertRecipients(services, burrowId, snapshot.houseId);
    const visByPrincipal = new Map(
      recipients.map((r) => [r.principalId, visibilityForViewer(snapshot, r.viewer)]),
    );

    for (const item of openActiveEvents) {
      const alreadyPushed = new Set(item.pushedPrincipalIds);
      const newlyPushed: string[] = [];
      for (const recipient of recipients) {
        if (alreadyPushed.has(recipient.principalId)) continue;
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
        if (sent) {
          newlyPushed.push(recipient.principalId);
          pushedCount += 1;
        }
      }
      if (newlyPushed.length > 0) {
        const nextPushed = [...new Set([...item.pushedPrincipalIds, ...newlyPushed])];
        await dbWrite(services.db, (w) =>
          w
            .update(houseAlertEvents)
            .set({ lastPushedAt: now, pushedPrincipalIds: nextPushed })
            .where(eq(houseAlertEvents.id, item.eventId)),
        );
      }
    }

    if (resolved.length > 0 && services.push.control) {
      for (const item of resolved) {
        const targets = item.pushedPrincipalIds;
        if (targets.length === 0) continue;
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
        for (const principalId of targets) {
          try {
            await services.push.control([principalId], payload, {
              group: item.pushGroup,
              clear: true,
            });
          } catch (err) {
            services.log.warn(
              { principalId, eventId: item.eventId, err: String(err) },
              'house push: clear push failed',
            );
          }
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
