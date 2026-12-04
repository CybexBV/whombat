/**
 * The fired alarm's camera follow-up: after the alert went out, the camera in the triggering sensor's room is read
 * once, and the people from the alert who may see that camera get a second notification in the same group that says
 * the alert again and opens the room, where the camera's picture is. A still goes only to someone allowed to see it
 * (`cameras` and the camera's own visibility, checked as `house.image` checks them), and none is read when nobody is.
 *
 * The picture itself stays behind `house.image`: a push carries no image, and members reach stills only there.
 */
import { viewerCanPass } from '@whombat/core';
import { formatLocaleOf, safeLocaleOrNull } from '@whombat/core/i18n';
import { eq, inArray } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import { smartHomePrincipal } from '../automations/home-triggers';
import { accounts, burrows, houseDevices, principals } from '../db/schema/index';
import { type NotificationDraft, notify } from '../domain/notify';
import { tServer } from '../i18n/catalog';
import type { Services } from '../services';
import { houseViewerForPrincipal } from './access';
import type { HouseAlarmStillFollowUp } from './alarm-notify';
import { readHouseCameraImage } from './stills';

/** The follow-up hook for these services: what `HouseAlarmManager.setStillFollowUp` takes. */
export function alarmStillFollowUp(
  services: Services,
  readImage: typeof readHouseCameraImage = readHouseCameraImage,
): HouseAlarmStillFollowUp {
  return async (req) => {
    // Only the burrow is read from it when a viewer is given.
    const access = { burrow: { id: req.burrowId } } as BurrowAccess;
    const seeing: string[] = [];
    for (const principalId of req.recipientIds) {
      const viewer = await houseViewerForPrincipal(services.db, req.burrowId, principalId);
      if (!viewer || !viewerCanPass(viewer, 'cameras')) continue;
      try {
        // The first read takes the still; the others hit the short cache and only check what this person may see.
        await readImage(services, access, req.cameraCapabilityId, { viewer });
        seeing.push(principalId);
      } catch {
        // Not theirs to see, or the camera doesn't answer: nothing for them.
      }
    }
    if (seeing.length === 0) return;

    const [[camera], [burrow], people] = await Promise.all([
      services.db
        .select({ name: houseDevices.name, roomId: houseDevices.roomId })
        .from(houseDevices)
        .where(eq(houseDevices.id, req.cameraDeviceId)),
      services.db.select({ slug: burrows.slug }).from(burrows).where(eq(burrows.id, req.burrowId)),
      services.db
        .select({ id: principals.id, preferences: accounts.preferences })
        .from(principals)
        .leftJoin(accounts, eq(accounts.id, principals.accountId))
        .where(inArray(principals.id, seeing)),
    ]);
    if (!camera || !burrow) return;
    const localeOf = new Map(
      people.map((p) => {
        const raw = safeLocaleOrNull((p.preferences as { locale?: unknown } | null)?.locale);
        return [p.id, raw ? formatLocaleOf(raw) : null] as const;
      }),
    );
    const roomId = camera.roomId ?? req.roomId;
    const actorId = await smartHomePrincipal.ensure(services, req.burrowId);
    const createdAt = new Date(services.clock().getTime());
    const drafts: NotificationDraft[] = seeing.map((principalId) => {
      const locale = localeOf.get(principalId) ?? null;
      const still = tServer(locale, 'house.alarm.still', { camera: camera.name });
      const alert = req.alertTextOf.get(principalId);
      return {
        burrowId: req.burrowId,
        burrowSlug: burrow.slug,
        principalId,
        kind: 'needs_you',
        actorId,
        where: req.alarmName,
        // It takes the alert's place on a phone (one notification per group), so it says the alert again first.
        text: alert ? `${alert} ${still}` : still,
        link: { type: 'house', ...(roomId ? { roomId } : {}) },
        createdAt,
        dedupKey: `${req.dedupKey}:still`,
        group: req.group,
        breakThrough: true,
      };
    });
    await notify(services, drafts);
  };
}
