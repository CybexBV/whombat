/**
 * Fired-alarm notification and breakthrough push delivery for Whombat House alarm mode.
 *
 * Only entering `triggered` notifies anyone — arming, disarming, delays, and bypass updates are
 * quiet. Recipients are always re-checked against current `alerts` permission (owner + members in
 * `house_permissions` with `see && alerts`, intersected with `config.notifyPrincipalIds` when set).
 * A paired camera in the sensor's room is passed to the injectable `stillFetcher` hook for
 * milestone 3 camera stills without ever delaying or blocking the alert push.
 */
import { type HouseAlarmFiredAlert, normalizeHousePermissions } from '@whombat/core';
import { formatLocaleOf, safeLocaleOrNull } from '@whombat/core/i18n';
import { and, eq, inArray } from 'drizzle-orm';
import { smartHomePrincipal } from '../automations/home-triggers';
import { accounts, burrows, housePermissions, principals } from '../db/schema/index';
import { type NotificationDraft, notify, zoneOf } from '../domain/notify';
import { thePerson } from '../domain/the-person';
import { type ServerMessageKey, tServer } from '../i18n/catalog';
import type { Services } from '../services';

export interface HouseAlarmStill {
  mimeType: string;
  bytes: Uint8Array;
}

/**
 * Integration hook for milestone 3 camera stills: given a camera paired with the triggering
 * sensor's room, fetches a fresh JPEG/PNG snapshot (or null if unavailable).
 */
export type HouseAlarmStillFetcher = (req: {
  burrowId: string;
  houseId: string;
  roomId: string | null;
  cameraDeviceId: string;
  cameraCapabilityId: string;
}) => Promise<HouseAlarmStill | null>;

function formatLocalClock(atMs: number, timeZone: string, locale: string | null): string {
  try {
    return new Intl.DateTimeFormat(locale ?? 'en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone,
    }).format(new Date(atMs));
  } catch {
    return new Date(atMs).toISOString().slice(11, 16);
  }
}

function alarmFiredMessageKey(alert: HouseAlarmFiredAlert): ServerMessageKey {
  const hasRoom = Boolean(alert.trigger.roomName?.trim());
  switch (alert.trigger.safetyKind) {
    case 'smoke':
      return hasRoom ? 'house.alarm.fired.smoke.room' : 'house.alarm.fired.smoke.noRoom';
    case 'carbon_monoxide':
      return hasRoom ? 'house.alarm.fired.carbonMonoxide.room' : 'house.alarm.fired.carbonMonoxide.noRoom';
    case 'water_leak':
      return hasRoom ? 'house.alarm.fired.waterLeak.room' : 'house.alarm.fired.waterLeak.noRoom';
    default:
      return hasRoom ? 'house.alarm.fired.room' : 'house.alarm.fired.noRoom';
  }
}

/** Resolves all current recipient principal ids who hold `alerts` permission for this house. */
export async function resolveAlarmAlertRecipients(
  services: Services,
  burrowId: string,
  houseId: string,
  configuredPrincipalIds: readonly string[] | null,
): Promise<string[]> {
  const eligible = new Set<string>();

  const owner = await thePerson(services.db, burrowId);
  if (owner) eligible.add(owner.id);

  const permRows = await services.db
    .select({
      principalId: housePermissions.principalId,
      permissions: housePermissions.permissions,
    })
    .from(housePermissions)
    .innerJoin(principals, eq(principals.id, housePermissions.principalId))
    .where(
      and(
        eq(housePermissions.houseId, houseId),
        eq(principals.burrowId, burrowId),
        eq(principals.kind, 'person'),
      ),
    );

  for (const row of permRows) {
    const norm = normalizeHousePermissions(row.permissions);
    if (norm.see && norm.alerts) eligible.add(row.principalId);
  }

  if (configuredPrincipalIds === null) return [...eligible];
  const wanted = new Set(configuredPrincipalIds);
  return [...eligible].filter((id) => wanted.has(id));
}

export interface SendAlarmFiredResult {
  recipientIds: string[];
  stillFetched: boolean;
}

/** Sends short plain breakthrough alerts to everyone holding `alerts` when the house alarm fires. */
export async function sendAlarmFiredNotifications(
  services: Services,
  burrowId: string,
  alert: HouseAlarmFiredAlert,
  stillFetcher?: HouseAlarmStillFetcher | null,
): Promise<SendAlarmFiredResult> {
  const recipientIds = await resolveAlarmAlertRecipients(
    services,
    burrowId,
    alert.houseId,
    alert.notifyPrincipalIds,
  );
  if (recipientIds.length === 0) return { recipientIds: [], stillFetched: false };

  let stillFetched = false;
  if (stillFetcher && alert.trigger.cameraDeviceId && alert.trigger.cameraCapabilityId) {
    try {
      const still = await stillFetcher({
        burrowId,
        houseId: alert.houseId,
        roomId: alert.trigger.roomId,
        cameraDeviceId: alert.trigger.cameraDeviceId,
        cameraCapabilityId: alert.trigger.cameraCapabilityId,
      });
      stillFetched = still !== null && still.bytes.byteLength > 0;
    } catch (err) {
      services.log.warn(
        { houseId: alert.houseId, err: err instanceof Error ? err.message : String(err) },
        'house alarm camera still fetch failed',
      );
    }
  }

  const [burrow] = await services.db
    .select({ slug: burrows.slug, timeZone: burrows.timeZone })
    .from(burrows)
    .where(eq(burrows.id, burrowId));
  if (!burrow) return { recipientIds: [], stillFetched };

  const actorId = await smartHomePrincipal.ensure(services, burrowId);
  const recipientRows = await services.db
    .select({
      id: principals.id,
      preferences: accounts.preferences,
    })
    .from(principals)
    .leftJoin(accounts, eq(accounts.id, principals.accountId))
    .where(inArray(principals.id, recipientIds));

  const prefById = new Map(recipientRows.map((r) => [r.id, r.preferences]));
  const msgKey = alarmFiredMessageKey(alert);
  const createdAt = new Date(alert.firedAt);

  const drafts: NotificationDraft[] = recipientIds.map((principalId) => {
    const prefs = prefById.get(principalId) as { locale?: unknown; timeZone?: string } | null | undefined;
    const rawLocale = safeLocaleOrNull(prefs?.locale);
    const locale = rawLocale ? formatLocaleOf(rawLocale) : null;
    const tz = zoneOf(prefs?.timeZone, burrow.timeZone);
    const time = formatLocalClock(alert.firedAt, tz, locale);
    const text = tServer(locale, msgKey, {
      sensor: alert.trigger.sensorName,
      ...(alert.trigger.roomName ? { room: alert.trigger.roomName } : {}),
      time,
    });
    return {
      burrowId,
      burrowSlug: burrow.slug,
      principalId,
      kind: 'needs_you',
      actorId,
      where: alert.alarmName,
      text,
      link: { type: 'external', url: `/${burrow.slug}/house` },
      createdAt,
      dedupKey: `house-alarm:${alert.houseId}:${alert.trigger.triggeredAt}`,
      group: `house-alarm:${alert.houseId}`,
      breakThrough: true,
    };
  });

  await notify(services, drafts);
  return { recipientIds, stillFetched };
}
