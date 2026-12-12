/**
 * Push through the box (Whombat Link, docs/decisions/whombat-link.md LNK-36; contracts 4.4 `push.token.*`,
 * `push.register`, `push.unregister`). The phone gives its own APNs or FCM token to the box over its session; the box
 * keeps it on the device's endpoint and, while Link runs (starting, on, grace), registers it at control through the
 * manager, which answers a handle bound to this box. Pushes then go to that handle (`push.ts`). A token given while Link
 * is off waits and is registered once Link runs. Clearing the token, or removing the device, unregisters the handle
 * while control knows the box, unless another device here still uses it (two accounts in one app on one phone share the
 * token, and control answers one handle for it). Handles a phone registered through its Whombat account
 * (`push.handles.set`) keep working. When Link allows each step, and what a late answer from control means, are the
 * rules Whombat Home follows too (`@whombat/box-link`).
 *
 * The token is the phone's secret: never logged, never in an event.
 */
import { controlKnowsBox, linkActive } from '@whombat/box-link/link';
import { samePushToken, settlePushHandle } from '@whombat/box-link/push';
import type { NativePushToken } from '@whombat/protocol';
import { and, eq, isNotNull, isNull, ne, or } from 'drizzle-orm';
import { applianceEndpoints } from '../../db/schema/index';
import type { Services } from '../../services';
import { ManagerCallError, type ManagerPort } from '../ports';
import type { LinkService } from './service';

export class PushTokens {
  #syncing: Promise<void> | null = null;

  constructor(
    private readonly services: Services,
    private readonly manager: ManagerPort,
    private readonly link: LinkService,
  ) {}

  /** `push.token.set` for `endpointId`: kept, and registered now when Link runs. Whether it is registered. */
  async set(endpointId: string, token: NativePushToken): Promise<boolean> {
    const [row] = await this.services.db
      .select({ token: applianceEndpoints.pushToken, handle: applianceEndpoints.pushTokenHandle })
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.id, endpointId));
    const same = row?.token && samePushToken(row.token, token);
    if (same && row?.handle) return true;
    await this.services.pipeline.transactAccount(async (tx) => {
      await tx
        .update(applianceEndpoints)
        .set({ pushToken: token, pushTokenHandle: null })
        .where(eq(applianceEndpoints.id, endpointId));
    });
    // A new token replaces the old one; its handle goes at control.
    if (row?.handle && !same) await this.unregister(row.handle, endpointId);
    if (!linkActive(this.link.state)) return false;
    return this.register(endpointId, token);
  }

  /** `push.token.clear` for `endpointId`: forgotten here, and its handle at control while control knows the box. */
  async clear(endpointId: string): Promise<void> {
    await this.forget(endpointId);
  }

  /** A device removed (or its token cleared): its handle goes at control, its token here. */
  async forget(endpointId: string): Promise<void> {
    const [row] = await this.services.db
      .select({ handle: applianceEndpoints.pushTokenHandle, token: applianceEndpoints.pushToken })
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.id, endpointId));
    if (!row || (!row.handle && !row.token)) return;
    // Forgotten here first, so the device is never pushed through a handle it gave up.
    await this.services.pipeline.transactAccount(async (tx) => {
      await tx
        .update(applianceEndpoints)
        .set({ pushToken: null, pushTokenHandle: null })
        .where(eq(applianceEndpoints.id, endpointId));
    });
    if (row.handle) await this.unregister(row.handle, endpointId);
  }

  /**
   * Registers every kept token without a handle (Link just started to run) and forgets the handles of removed devices
   * (one sweep at a time). Nothing to do while Link is off.
   */
  sync(): Promise<void> {
    this.#syncing ??= this.syncOnce().finally(() => {
      this.#syncing = null;
    });
    return this.#syncing;
  }

  private async syncOnce(): Promise<void> {
    if (controlKnowsBox(this.link.state)) {
      const removed = await this.services.db
        .select({ id: applianceEndpoints.id })
        .from(applianceEndpoints)
        .where(and(isNotNull(applianceEndpoints.revokedAt), isNotNull(applianceEndpoints.pushTokenHandle)));
      for (const { id } of removed) await this.forget(id);
    }
    if (!linkActive(this.link.state)) return;
    const waiting = await this.services.db
      .select({ id: applianceEndpoints.id, token: applianceEndpoints.pushToken })
      .from(applianceEndpoints)
      .where(
        and(
          isNull(applianceEndpoints.revokedAt),
          isNotNull(applianceEndpoints.pushToken),
          isNull(applianceEndpoints.pushTokenHandle),
        ),
      );
    for (const row of waiting) {
      if (!row.token) continue;
      if (!(await this.register(row.id, row.token))) break;
    }
  }

  private async register(endpointId: string, token: NativePushToken): Promise<boolean> {
    const register = this.manager.pushRegister?.bind(this.manager);
    if (!register) return false;
    let handle: string;
    try {
      ({ handle } = await register({ token }));
    } catch (err) {
      // Link off at control, or control not answering: kept, tried again with the next Link change or sweep.
      this.services.log.info(
        { status: err instanceof ManagerCallError ? err.status : 0, code: (err as ManagerCallError).code },
        'push: a phone’s token wasn’t registered yet',
      );
      return false;
    }
    // The token is compared in the same transaction that writes the handle: a late answer for a token the phone
    // replaced meanwhile must not overwrite the newer token's handle, and one for a removed device is nobody's.
    const settled = await this.services.pipeline.transactAccount(async (tx) => {
      const [row] = await tx
        .select({ token: applianceEndpoints.pushToken, handle: applianceEndpoints.pushTokenHandle })
        .from(applianceEndpoints)
        .where(and(eq(applianceEndpoints.id, endpointId), isNull(applianceEndpoints.revokedAt)))
        .for('update');
      const settlement = settlePushHandle(row ?? null, token, handle);
      if (settlement.kind === 'store')
        await tx
          .update(applianceEndpoints)
          .set({ pushTokenHandle: handle })
          .where(eq(applianceEndpoints.id, endpointId));
      return settlement;
    });
    // The same token registered twice at once (a sweep and a `push.token.set`) keeps its first handle; a handle for a
    // device removed or given another token meanwhile goes at control.
    if (settled.unregister) await this.unregister(settled.unregister, endpointId);
    return settled.kind !== 'stale';
  }

  /**
   * Control forgets `handle` (`push.unregister`) while it knows the box, unless a device here other than `endpointId`
   * still uses it: the same token on one phone answers one handle, whichever of its accounts gave it.
   */
  private async unregister(handle: string, endpointId: string): Promise<void> {
    const unregister = this.manager.pushUnregister?.bind(this.manager);
    if (!unregister || !controlKnowsBox(this.link.state)) return;
    const [used] = await this.services.db
      .select({ id: applianceEndpoints.id })
      .from(applianceEndpoints)
      .where(
        and(
          ne(applianceEndpoints.id, endpointId),
          isNull(applianceEndpoints.revokedAt),
          or(eq(applianceEndpoints.pushTokenHandle, handle), eq(applianceEndpoints.pushHandle, handle)),
        ),
      )
      .limit(1);
    if (used) return;
    try {
      await unregister({ handle });
    } catch (err) {
      // Control lets an unused handle run out after 90 days: a lost unregister costs nothing more.
      this.services.log.info({ err: String(err).slice(0, 200) }, 'push: a handle wasn’t unregistered');
    }
  }
}
