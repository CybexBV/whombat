/**
 * The server's side of the Link Gateway Pixel over USB (docs/decisions/link-gateway.md;
 * docs/link-gateway-protocol.md 3.3): the lease the box's daemon keeps while the connection is active, held by the
 * server alone.
 *
 * - **Pairing** (`pair`): `provision` with the new code; only a Pixel that answers `ready` pairs. Any other answer, or
 *   none, forgets that lease at once, and puts back the lease of the code it replaced (a new code typed for a paired
 *   phone), so no lease of a code that didn't pair is left behind.
 * - **Keeping it** (`keep`, every two minutes and at start): `renew` for the stored connection, `provision` when the
 *   daemon has no lease (it restarted). A connection that needs a new code isn't renewed: its lease runs out.
 * - **Ending it** (`release`): `forget`, with `unpair` when the connection is removed.
 *
 * The daemon keeps one lease. Every change of it runs alone (`exclusive`), and creating or re-pairing a connection holds
 * that turn from its pairing until it is saved: the renewal never sees a half-saved code and puts the old one back,
 * and two connections can't take the Pixel from each other. A Whombat has one Link Gateway connection at most.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  LINK_GATEWAY_CATALOG_ID,
  LINK_GATEWAY_CONTROL_SOCKET,
  LINK_GATEWAY_LEASE,
  type LinkGatewayControlOp,
  type LinkGatewayControlReply,
  type LinkGatewayPhone,
  LinkGatewaySecret,
  normalizeLinkGatewayPairingCode,
} from '@whombat/core';
import { asc, eq } from 'drizzle-orm';
import { externalEffect } from '../commit/scope';
import type { Config } from '../config';
import { keepTarget } from '../connections/call-target';
import { openConnectionSecret } from '../connections/crypto';
import { onConnectionLifecycle } from '../connections/lifecycle';
import { connectionRow } from '../connections/store';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections } from '../db/schema/index';
import { conflict } from '../lib/errors';
import type { Services } from '../services';
import {
  type LinkGatewayControlBody,
  LinkGatewayControlFailure,
  type LinkGatewayFailureCode,
  linkGatewayControl,
} from './control';

/** How often the server renews the lease (`LINK_GATEWAY_LEASE.renewEveryS`). */
export const LINK_GATEWAY_RENEW_MS = LINK_GATEWAY_LEASE.renewEveryS * 1000;

/** The control socket: the configured one, else the box's fixed path in production, else none (development). */
export function linkGatewaySocketPath(
  config: Pick<Config, 'NODE_ENV' | 'WHOMBAT_LINK_GATEWAY_SOCKET'>,
): string | null {
  return (
    config.WHOMBAT_LINK_GATEWAY_SOCKET ??
    (config.NODE_ENV === 'production' ? LINK_GATEWAY_CONTROL_SOCKET : null)
  );
}

/** Whether a row is a Link Gateway connection. */
export function isLinkGatewayRow(row: Pick<CatalogConnectionRow, 'catalogId'>): boolean {
  return row.catalogId === LINK_GATEWAY_CATALOG_ID;
}

/** A connection's pairing secret, opened, in its normal form; null when it has none that reads as one. */
export function linkGatewaySecretOf(
  services: Pick<Services, 'custody'>,
  row: Pick<CatalogConnectionRow, 'id' | 'secretEnc'>,
): string | null {
  if (!row.secretEnc) return null;
  let opened: string;
  try {
    opened = openConnectionSecret(services.custody, row.id, 'secret', row.secretEnc);
  } catch {
    return null;
  }
  const secret = normalizeLinkGatewayPairingCode(opened);
  return secret && LinkGatewaySecret.safeParse(secret).success ? secret : null;
}

/** How a pairing ended: the Pixel answered `ready`, or why it didn't pair (its state, or why no answer came). */
export type LinkGatewayPairing =
  | { ok: true; phone: LinkGatewayPhone }
  | { ok: false; phone: LinkGatewayPhone | null; failure: LinkGatewayFailureCode | null };

/** What one pass of keeping the lease did, for tests and the log. */
export type LinkGatewayKept = 'renewed' | 'provisioned' | 'none' | LinkGatewayFailureCode;

const failureCode = (err: unknown): LinkGatewayFailureCode =>
  err instanceof LinkGatewayControlFailure ? err.code : 'unreachable';

export class LinkGatewayService {
  readonly #holding = new AsyncLocalStorage<true>();
  #turn: Promise<unknown> = Promise.resolve();
  #started = false;
  /** The last failure the keeper logged, so a box without a phone service doesn't log every two minutes. */
  #lastLogged: LinkGatewayKept | null = null;

  constructor(private readonly services: Services) {}

  get socketPath(): string | null {
    return linkGatewaySocketPath(this.services.config);
  }

  /** Whether this box has the USB phone service at all. */
  get available(): boolean {
    return this.socketPath !== null;
  }

  /** Whether the caller already runs inside `exclusive`. */
  holding(): boolean {
    return this.#holding.getStore() === true;
  }

  /**
   * Runs `work` alone among the lease's changes. Inside it, the lease's own operations and a nested `exclusive` don't
   * wait again, so creating a connection can hold the turn from its pairing to its commit.
   */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.holding()) return work();
    const run = this.#turn.then(() => this.#holding.run(true, work));
    this.#turn = run.catch(() => {});
    return run;
  }

  /** One control call as an outside effect: a look is safe to repeat, everything else isn't. */
  control<Op extends Exclude<LinkGatewayControlOp, 'pair'>>(
    op: Op,
    secret: string,
    body: LinkGatewayControlBody<Op>,
  ): Promise<LinkGatewayControlReply<Op>> {
    return externalEffect(`link_gateway.${op}`, () => linkGatewayControl(this.socketPath, op, secret, body), {
      idempotent: op === 'status',
    });
  }

  /**
   * Pairs the Pixel with `secret` (a new connection, or a new code for a paired one): provisions it and keeps it only
   * when the Pixel answers `ready`. Otherwise this lease goes again and `restore`'s comes back. Never throws for the
   * daemon's answers.
   */
  pair(secret: string, options: { restore?: string | null } = {}): Promise<LinkGatewayPairing> {
    return this.exclusive(async () => {
      let phone: LinkGatewayPhone | null = null;
      let failure: LinkGatewayFailureCode | null = null;
      try {
        const reply = await this.control('provision', secret, { ttl_s: LINK_GATEWAY_LEASE.defaultTtlS });
        if (reply.phone.state === 'ready') return { ok: true, phone: reply.phone };
        phone = reply.phone;
      } catch (err) {
        failure = failureCode(err);
      }
      await this.#undoPairing(secret, options.restore ?? null);
      return { ok: false, phone, failure };
    });
  }

  /** A pairing that didn't hold: its lease goes, and the lease of the code it replaced comes back. */
  undoPairing(secret: string, restore: string | null): Promise<void> {
    return this.exclusive(() => this.#undoPairing(secret, restore));
  }

  async #undoPairing(secret: string, restore: string | null): Promise<void> {
    // Rechecking the same code has not replaced the lease. Forgetting it would
    // also revoke the owner's existing permission to use mobile data.
    if (restore === secret) return;
    await this.control('forget', secret, {}).catch((err: unknown) =>
      this.services.log.warn(
        { code: failureCode(err) },
        'link gateway: a lease that didn’t pair couldn’t be ended',
      ),
    );
    if (restore)
      await this.control('provision', restore, { ttl_s: LINK_GATEWAY_LEASE.defaultTtlS }).catch(
        (err: unknown) =>
          this.services.log.warn(
            { code: failureCode(err) },
            'link gateway: the earlier lease couldn’t come back',
          ),
      );
  }

  /** Renews `secret`'s lease, or provisions it again when the daemon has none (it restarted). */
  async #ensure(secret: string): Promise<LinkGatewayKept> {
    try {
      await this.control('renew', secret, { ttl_s: LINK_GATEWAY_LEASE.defaultTtlS });
      return 'renewed';
    } catch (err) {
      if (!(err instanceof LinkGatewayControlFailure) || err.code !== 'no_lease') return failureCode(err);
    }
    try {
      await this.control('provision', secret, { ttl_s: LINK_GATEWAY_LEASE.defaultTtlS });
      return 'provisioned';
    } catch (err) {
      return failureCode(err);
    }
  }

  /**
   * Keeps the lease of one stored connection, read again in its turn: one removed, or needing a new code, in the
   * meantime gets none.
   */
  keepRow(connectionId: string): Promise<LinkGatewayKept> {
    return this.exclusive(async () => {
      const row = await connectionRow(this.services.db, connectionId);
      if (!row || !isLinkGatewayRow(row) || row.status === 'needs_reauth') return 'none';
      const secret = linkGatewaySecretOf(this.services, row);
      if (!secret) return 'none';
      const kept = await this.#ensure(secret);
      if (row.access !== 'manage' && (kept === 'renewed' || kept === 'provisioned')) {
        // The daemon can outlive a server restart. Reconcile Look only on
        // every lease, even if the original change never reached its socket.
        try {
          const { adb } = await this.control('adb', secret, { action: 'close' });
          if (adb.recovery?.enabled) {
            const stopped = await this.control('adb', secret, { action: 'recovery_off' });
            if (stopped.adb.recovery?.enabled !== false) return 'unavailable';
          }
        } catch (err) {
          // Older boxes without USB debugging have nothing to close.
          if (failureCode(err) !== 'not_found') return failureCode(err);
        }
      }
      return kept;
    });
  }

  /** Order a debugging change with lease renewal and revocation. The pairing
   * fingerprint alone stays the same when Manage changes to Look only. */
  ownerAdb(connectionId: string, target: string, action: LinkGatewayControlBody<'adb'>['action']) {
    return this.exclusive(async () => {
      const row = await connectionRow(this.services.db, connectionId);
      keepTarget(row, target, connectionId);
      const secret =
        row && isLinkGatewayRow(row) && row.access === 'manage' && row.status !== 'needs_reauth'
          ? linkGatewaySecretOf(this.services, row)
          : null;
      if (!secret) throw conflict('ADB can’t do that right now. Check the Pixel and the backup connection.');
      return this.control('adb', secret, { action });
    });
  }

  /** The stored connections, oldest first. */
  async #rows(): Promise<CatalogConnectionRow[]> {
    return this.services.db
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.catalogId, LINK_GATEWAY_CATALOG_ID))
      .orderBy(asc(catalogConnections.createdAt));
  }

  /** The stored connection whose code is `secret`, or null (a code being paired, or one no connection keeps). */
  async rowOfSecret(secret: string): Promise<CatalogConnectionRow | null> {
    for (const row of await this.#rows()) if (linkGatewaySecretOf(this.services, row) === secret) return row;
    return null;
  }

  /** The stored Link Gateway connections (at most one is made; older ones from a race are listed too). */
  rows(): Promise<CatalogConnectionRow[]> {
    return this.#rows();
  }

  /** One pass: the stored connection's lease renewed, or provisioned again. */
  async keep(): Promise<LinkGatewayKept> {
    if (!this.available) return 'none';
    const row = (await this.#rows()).find((r) => r.status !== 'needs_reauth' && r.secretEnc);
    const kept = row ? await this.keepRow(row.id) : 'none';
    const fine = kept === 'renewed' || kept === 'provisioned' || kept === 'none';
    if (!fine && kept !== this.#lastLogged)
      this.services.log.warn({ code: kept }, 'link gateway: the lease couldn’t be kept');
    if (kept === 'provisioned' && this.#lastLogged !== 'provisioned')
      this.services.log.info('link gateway: the lease was made again');
    this.#lastLogged = fine && kept !== 'provisioned' ? null : kept;
    return kept;
  }

  /**
   * Ends `secret`'s lease; with `unpair`, asks the Pixel to forget the pairing first. The Pixel's answer (`done`,
   * `unreachable`, `refused`, `skipped`), or null when the daemon gave none.
   */
  release(
    secret: string,
    options: { unpair?: boolean } = {},
  ): Promise<'done' | 'unreachable' | 'refused' | 'skipped' | null> {
    return this.exclusive(async () => {
      try {
        const reply = await this.control('forget', secret, options.unpair ? { unpair: true } : {});
        return reply.unpair;
      } catch (err) {
        this.services.log.warn({ code: failureCode(err) }, 'link gateway: the lease couldn’t be ended');
        return null;
      }
    });
  }

  /** Starts keeping the lease: at once (a restart makes it again), every two minutes, and after a new code. */
  start(): void {
    if (this.#started) return;
    this.#started = true;
    const pass = () =>
      this.keep().catch((err: unknown) =>
        this.services.log.warn(
          { err: err instanceof Error ? err.name : 'error' },
          'link gateway: a lease pass failed',
        ),
      );
    onConnectionLifecycle(this.services, (event) => {
      // Started outside any turn the caller holds, so the pass waits for it like every other.
      if (event.type === 'credential')
        this.#holding.exit(() => this.services.background.run('link gateway new code', pass));
    });
    this.services.housekeeping.add('link gateway lease', LINK_GATEWAY_RENEW_MS, pass, { first: 'tick' });
  }
}

const instances = new WeakMap<Services, LinkGatewayService>();

/** The process's Link Gateway side (one per `Services`). */
export function linkGatewayFor(services: Services): LinkGatewayService {
  let found = instances.get(services);
  if (!found) {
    found = new LinkGatewayService(services);
    instances.set(services, found);
  }
  return found;
}
