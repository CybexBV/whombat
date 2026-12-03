/**
 * Ephemeral session-native handler for `house.watch` (session minor 37): records which room this
 * session currently has open (or clears it when null), adding/removing only that room's live Home
 * Assistant subscription without affecting triggers or other rooms.
 */
import type { HouseWatchInput, HouseWatchOutput } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { houseRooms, houses, principals } from '../db/schema/index';
import { ApiError } from '../lib/errors';
import type { SessionOpContext } from '../managed/dispatcher';
import { isMemberSession, requireEnrolled } from '../managed/trust';
import { protocolKnowsHouse } from './access';
import { houseServiceFor } from './service';

export const HOUSE_SESSION_HANDLERS = {
  'house.watch': async (c: SessionOpContext, input: HouseWatchInput): Promise<HouseWatchOutput> => {
    const { account } = requireEnrolled(c.principal);
    if (isMemberSession(c.principal)) {
      throw new ApiError('forbidden', 'House is for the owner of this Whombat only.');
    }
    const sessionKey = c.session?.presenceKey;
    if (!sessionKey || c.session?.closed || !protocolKnowsHouse(c.principal.protocolMinor)) {
      return { ok: true, roomId: null };
    }

    const svc = houseServiceFor(c.services);
    const isClosed = () => Boolean(c.session?.closed);

    if (!input.roomId) {
      // Clear watched room for this session.
      const [houseRow] = await c.services.db
        .select({ burrowId: houses.burrowId })
        .from(houses)
        .innerJoin(principals, eq(principals.burrowId, houses.burrowId))
        .where(and(eq(principals.accountId, account.id), eq(principals.kind, 'person')))
        .limit(1);
      if (isClosed()) {
        svc.clearSession(sessionKey);
        return { ok: true, roomId: null };
      }
      if (houseRow) await svc.setWatch(sessionKey, houseRow.burrowId, null, { isClosed });
      else svc.clearSession(sessionKey);
      return { ok: true, roomId: null };
    }

    // Verify room belongs to a house owned by this account.
    const [row] = await c.services.db
      .select({ burrowId: houses.burrowId, roomId: houseRooms.id })
      .from(houseRooms)
      .innerJoin(houses, eq(houses.id, houseRooms.houseId))
      .innerJoin(principals, eq(principals.burrowId, houses.burrowId))
      .where(
        and(
          eq(houseRooms.id, input.roomId),
          eq(principals.accountId, account.id),
          eq(principals.kind, 'person'),
        ),
      )
      .limit(1);

    if (isClosed() || !row) {
      svc.clearSession(sessionKey);
      return { ok: true, roomId: null };
    }

    await svc.setWatch(sessionKey, row.burrowId, row.roomId, {
      isClosed,
      viewer: { role: 'owner' },
    });
    if (isClosed()) {
      svc.clearSession(sessionKey);
      return { ok: true, roomId: null };
    }
    return { ok: true, roomId: row.roomId };
  },
};
