/**
 * Fired-alarm notification and breakthrough push delivery for Whombat House alarm mode.
 *
 * Only entering `triggered` notifies anyone — arming, disarming, delays, and bypass updates are
 * quiet. Recipients are always re-checked against current `alerts` permission (owner + members in
 * `house_permissions` with `see && alerts`, intersected with `config.notifyPrincipalIds` when set).
 * A camera in the sensor's room is handed, after the push went out, to the `stillFollowUp` hook: the camera
 * stills part fills it to send the still as a follow-up to the alert. Until then no still is fetched, since one
 * nobody gets to see would only be a wait.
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

/**
 * Hook for the camera stills part: the camera in the triggering sensor's room and the alert that just went out, so
 * it can take a still and send it to the same people as a follow-up (same group, after the alert). It runs on its
 * own: neither the alert nor the alarm waits for it.
 */
export type HouseAlarmStillFollowUp = (req: {
  burrowId: string;
  houseId: string;
  roomId: string | null;
  cameraDeviceId: string;
  cameraCapabilityId: string;
  recipientIds: readonly string[];
  /** The alert's dedup key and group, which a follow-up joins. */
  dedupKey: string;
  group: string;
  firedAt: number;
  /** The alarm's name and each recipient's alert text, so the follow-up that replaces it on a phone still says it. */
  alarmName: string;
  alertTextOf: ReadonlyMap<string, string>;
}) => Promise<void>;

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
  /** True when a camera was handed to the still follow-up hook. */
  stillFollowUp: boolean;
}

/** Sends short plain breakthrough alerts to everyone holding `alerts` when the house alarm fires. */
export async function sendAlarmFiredNotifications(
  services: Services,
  burrowId: string,
  alert: HouseAlarmFiredAlert,
  stillFollowUp?: HouseAlarmStillFollowUp | null,
): Promise<SendAlarmFiredResult> {
  const recipientIds = await resolveAlarmAlertRecipients(
    services,
    burrowId,
    alert.houseId,
    alert.notifyPrincipalIds,
  );
  if (recipientIds.length === 0) return { recipientIds: [], stillFollowUp: false };

  const [burrow] = await services.db
    .select({ slug: burrows.slug, timeZone: burrows.timeZone })
    .from(burrows)
    .where(eq(burrows.id, burrowId));
  if (!burrow) return { recipientIds: [], stillFollowUp: false };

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
  const dedupKey = `house-alarm:${alert.houseId}:${alert.trigger.triggeredAt}`;
  const group = `house-alarm:${alert.houseId}`;

  const alertTextOf = new Map<string, string>();
  const drafts: NotificationDraft[] = recipientIds.map((principalId) => {
    const prefs = prefById.get(principalId) as { locale?: unknown; timeZone?: string } | null | undefined;
    const rawLocale = safeLocaleOrNull(prefs?.locale);
    const locale = rawLocale ? formatLocaleOf(rawLocale) : null;
    const tz = zoneOf(prefs?.timeZone, burrow.timeZone);
    const time = formatLocalClock(alert.firedAt, tz, locale);
    const said = tServer(locale, msgKey, {
      sensor: alert.trigger.sensorName,
      ...(alert.trigger.roomName ? { room: alert.trigger.roomName } : {}),
      time,
    });
    // A trial run says so first: the old alarm beside it is the one with sirens, and this one is only telling.
    const text = alert.trial ? tServer(locale, 'house.alarm.fired.trial', { text: said }) : said;
    alertTextOf.set(principalId, text);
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
      dedupKey,
      group,
      breakThrough: true,
    };
  });

  await notify(services, drafts);

  const { cameraDeviceId, cameraCapabilityId } = alert.trigger;
  if (!stillFollowUp || !cameraDeviceId || !cameraCapabilityId) return { recipientIds, stillFollowUp: false };
  const followUp = {
    burrowId,
    houseId: alert.houseId,
    roomId: alert.trigger.roomId,
    cameraDeviceId,
    cameraCapabilityId,
    recipientIds,
    dedupKey,
    group,
    firedAt: alert.firedAt,
    alarmName: alert.alarmName,
    alertTextOf,
  };
  void Promise.resolve()
    .then(() => stillFollowUp(followUp))
    .catch((err: unknown) => {
      services.log.warn(
        { houseId: alert.houseId, err: err instanceof Error ? err.name : typeof err },
        'house alarm still follow-up failed',
      );
    });
  return { recipientIds, stillFollowUp: true };
}
