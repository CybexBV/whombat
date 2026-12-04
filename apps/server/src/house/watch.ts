/**
 * Ephemeral session-native handler for `house.watch` (session minor 42): records which room this
 * session currently has open (or clears it when null), adding/removing only that room's live Home
 * Assistant subscription without affecting triggers or other rooms.
 */
import type { HouseWatchInput, HouseWatchOutput } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { houseRooms, houses, principals } from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { notFound } from '../lib/errors';
import type { SessionOpContext } from '../managed/dispatcher';
import { isMemberSession, requireEnrolled } from '../managed/trust';
import type { PrincipalRow } from '../read/principals';
import { houseViewerFor, protocolKnowsHouse, protocolKnowsHouseMembers } from './access';
import { houseServiceFor } from './service';

const OWNER_ONLY_MESSAGE = 'House is for the owner of this Whombat only.';

export const HOUSE_SESSION_HANDLERS = {
  'house.watch': async (c: SessionOpContext, input: HouseWatchInput): Promise<HouseWatchOutput> => {
    const { account } = requireEnrolled(c.principal);
    const isMember = isMemberSession(c.principal);
    const knows = isMember
      ? protocolKnowsHouseMembers(c.principal.protocolMinor)
      : protocolKnowsHouse(c.principal.protocolMinor);
    if (!knows) {
      if (isMember && input.roomId) throw notFound('Room');
      return { ok: true, roomId: null };
    }
    const sessionKey = c.session?.presenceKey;
    if (!sessionKey || c.session?.closed) {
      return { ok: true, roomId: null };
    }

    const svc = houseServiceFor(c.services);
    const isClosed = () => Boolean(c.session?.closed);

    if (!input.roomId) {
      // Clear watched room for this session after confirming this account is a House viewer.
      const rows = await c.services.db
        .select({ burrowId: houses.burrowId, principal: principals })
        .from(houses)
        .innerJoin(principals, eq(principals.burrowId, houses.burrowId))
        .where(and(eq(principals.accountId, account.id), eq(principals.kind, 'person')));
      let allowedBurrowId: string | null = null;
      for (const r of rows) {
        const viewer = await houseViewerFor(
          c.services.db,
          { burrow: { id: r.burrowId }, principal: r.principal as PrincipalRow },
          c.principal.protocolMinor,
        );
        if (viewer) {
          allowedBurrowId = r.burrowId;
          break;
        }
      }
      if (!allowedBurrowId) {
        if (!isMember && rows.length > 0) throw ownerOnlyError(OWNER_ONLY_MESSAGE);
        // House is gone or member lost access: drop only the watch so subscription sequences stay intact.
        svc.clearWatch(sessionKey);
        return { ok: true, roomId: null };
      }
      if (isClosed()) {
        svc.clearSession(sessionKey);
        return { ok: true, roomId: null };
      }
      await svc.setWatch(sessionKey, allowedBurrowId, null, { isClosed });
      return { ok: true, roomId: null };
    }

    // Verify room belongs to a house where this caller passes `houseViewerFor`.
    const rows = await c.services.db
      .select({ burrowId: houses.burrowId, roomId: houseRooms.id, principal: principals })
      .from(houseRooms)
      .innerJoin(houses, eq(houses.id, houseRooms.houseId))
      .innerJoin(principals, eq(principals.burrowId, houses.burrowId))
      .where(
        and(
          eq(houseRooms.id, input.roomId),
          eq(principals.accountId, account.id),
          eq(principals.kind, 'person'),
        ),
      );

    let matched: {
      burrowId: string;
      roomId: string;
    } | null = null;
    for (const r of rows) {
      const viewer = await houseViewerFor(
        c.services.db,
        { burrow: { id: r.burrowId }, principal: r.principal as PrincipalRow },
        c.principal.protocolMinor,
      );
      if (viewer) {
        matched = { burrowId: r.burrowId, roomId: r.roomId };
        break;
      }
    }

    if (!matched) {
      if (isMember) {
        svc.clearWatch(sessionKey);
        throw notFound('Room');
      }
      if (rows.length > 0) throw ownerOnlyError(OWNER_ONLY_MESSAGE);
      // Room or house is gone: clear only the watch, not this session's subscription sequences.
      svc.clearWatch(sessionKey);
      return { ok: true, roomId: null };
    }

    if (isClosed()) {
      svc.clearSession(sessionKey);
      return { ok: true, roomId: null };
    }

    await svc.setWatch(sessionKey, matched.burrowId, matched.roomId, {
      isClosed,
    });
    if (isClosed()) {
      svc.clearSession(sessionKey);
      return { ok: true, roomId: null };
    }
    return { ok: true, roomId: matched.roomId };
  },
};
