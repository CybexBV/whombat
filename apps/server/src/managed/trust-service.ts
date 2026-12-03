/** The trust service: `endpoints.*` on top of the claim, pairing and recovery parts (`trust.ts` has the overview). */

import { and, asc, count, eq, isNull, ne, notInArray, sql } from 'drizzle-orm';
import type { Tx } from '../db/client';
import { applianceEndpoints } from '../db/schema/index';
import { ApiError, notFound } from '../lib/errors';
import { appendApplianceEvent } from './audit';
import { COMMUNITY_TEXT, linkRuns } from './policy';
import {
  announceRevocation,
  isScreenEndpoint,
  requireEnrolled,
  revokeEndpointIn,
  SCREEN_ENROLLED_VIAS,
  type SessionPrincipal,
} from './trust';
import { trustError } from './trust-base';
import { TrustRecovery } from './trust-recovery';

/**
 * The last-device invariant (MA-19c): after revoking `exceptEndpoint`, the person still holds a live (non-revoked)
 * endpoint that is one of their devices (a screen isn't: it can't sign anything in or out). Callers hold the
 * `whombat/endpoints` advisory lock, so two revocations can't each count on the other's device.
 */
async function liveDeviceRemains(tx: Tx, accountId: string, exceptEndpoint: string): Promise<boolean> {
  const [row] = await tx
    .select({ n: count() })
    .from(applianceEndpoints)
    .where(
      and(
        eq(applianceEndpoints.accountId, accountId),
        isNull(applianceEndpoints.revokedAt),
        ne(applianceEndpoints.id, exceptEndpoint),
        notInArray(applianceEndpoints.enrolledVia, [...SCREEN_ENROLLED_VIAS]),
      ),
    );
  return (row?.n ?? 0) > 0;
}

export class TrustService extends TrustRecovery {
  /* endpoints.* -------------------------------------------------------------------------------- */

  /** The person's endpoints; screens are listed under Screens instead (`desk.screens`). */
  async endpointsList(viewer: SessionPrincipal) {
    const { account, endpoint } = requireEnrolled(viewer);
    const rows = await this.db
      .select()
      .from(applianceEndpoints)
      .where(
        and(
          eq(applianceEndpoints.accountId, account.id),
          notInArray(applianceEndpoints.enrolledVia, [...SCREEN_ENROLLED_VIAS]),
        ),
      )
      .orderBy(asc(applianceEndpoints.createdAt));
    return { endpoints: rows.map((r) => this.endpointSummary(r, endpoint.id)) };
  }

  async endpointsRename(viewer: SessionPrincipal, input: { endpointId: string; label: string }) {
    const { account, endpoint } = requireEnrolled(viewer);
    const now = this.now();
    await this.services.pipeline.transactAccount(async (tx) => {
      const [row] = await tx
        .select()
        .from(applianceEndpoints)
        .where(eq(applianceEndpoints.id, input.endpointId));
      // A screen is named under Screens.
      if (!row || row.accountId !== account.id || isScreenEndpoint(row)) throw notFound('Device');
      await tx
        .update(applianceEndpoints)
        .set({ label: input.label })
        .where(eq(applianceEndpoints.id, row.id));
      await appendApplianceEvent(tx, this.services.custody, {
        type: 'endpoint.renamed',
        actorAccountId: account.id,
        endpointId: endpoint.id,
        payload: { endpointId: row.id },
        at: now,
      });
    });
    return { ok: true as const };
  }

  /**
   * Revokes one of the person's endpoints: the account's generation moves, the endpoint's sessions close with a
   * clear-cache notice, and control hears about it (pending until reported, the runtime reports it at once). Never their
   * last live one (MA-19c); a screen's never counts as one, and its screen goes with it.
   */
  async endpointsRevoke(viewer: SessionPrincipal, input: { endpointId: string }) {
    const { account, endpoint } = requireEnrolled(viewer);
    const now = this.now();
    const result = await this.services.pipeline.transactAccount(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('whombat/endpoints'))`);
      const [row] = await tx
        .select()
        .from(applianceEndpoints)
        .where(eq(applianceEndpoints.id, input.endpointId))
        .for('update');
      if (!row || row.accountId !== account.id) throw notFound('Device');
      if (row.revokedAt) return { row, generation: account.authzGeneration, changed: false };
      if (!isScreenEndpoint(row) && !(await liveDeviceRemains(tx, account.id, row.id)))
        throw trustError(
          'conflict',
          'This is your last working device. Add another device first.',
          'last_endpoint',
        );
      return revokeEndpointIn(tx, this.services, {
        row,
        by: { accountId: account.id, endpointId: endpoint.id },
        now,
      });
    });
    if (result.changed) announceRevocation(this.services, result);
    return { endpoint: this.endpointSummary(result.row, endpoint.id), authzGeneration: result.generation };
  }

  /** `push.handles.set` / `.clear`: the endpoint's opaque control push handle (CT-11). */
  async setPushHandle(viewer: SessionPrincipal, handle: string | null) {
    const { endpoint } = requireEnrolled(viewer);
    // A handle the phone registered through its Whombat account (CT-11): taken while Whombat Link runs, the only time
    // control sends to it. A phone's own token goes through the box instead (`push.token.set`, whombat-link.md LNK-36).
    if (handle !== null && !linkRuns(this.services))
      throw new ApiError('not_allowed', COMMUNITY_TEXT.nativePush);
    await this.services.pipeline.transactAccount(async (tx) => {
      await tx
        .update(applianceEndpoints)
        .set({ pushHandle: handle })
        .where(eq(applianceEndpoints.id, endpoint.id));
    });
    return { ok: true as const };
  }
}
