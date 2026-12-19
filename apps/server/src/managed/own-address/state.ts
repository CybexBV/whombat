/**
 * The box's own address as the runtime keeps it (docs/decisions/own-address.md): the manager orders and renews the
 * certificate and watches Certificate Transparency; this side
 *
 * - reads the manager's state at start and every `OWN_ADDRESS_STATE_POLL_S` (every 30 s while it waits for its first
 *   certificate, and once the served one is past two thirds of its life, when the manager renews it; every few seconds
 *   for the first minutes after a start or a move of Link, while the person who just linked the box waits for its
 *   address), treating 404 (`own_address.off`, or a manager without the routes) as none;
 * - decides the A3 flag once, at the first start, from that answer (`shared_route_off`);
 * - draws the label (three words of the curated list) and has the manager register it; when control says it was used,
 *   draws again, at most 5 times, then waits an hour;
 * - records each new certificate's serial and public key before it serves it, then swaps the TLS context;
 * - serves the host it is leaving too (after an earlier rename, or the move to `whombat.app`) with that host's last
 *   pair, until the manager's date (`leaving.until`) or the manager drops it; then it stops answering there (`onHosts`);
 * - reads the certificate watch every `OWN_ADDRESS_CT_POLL_S` and keeps what is foreign for any host it answers at;
 * - keeps the owner's switch, and says which door classes the box takes: none without a label, `acme` with one, and
 *   `web` too while a certificate is served, the switch is on and browsers may open it (`webOpen`); and whether it
 *   takes open streams (`takesOpen`, docs/decisions/open-route.md): while the switch is on and browsers may open it,
 *   certificate or not, since the open route needs no TLS on the box.
 *
 * Whenever what it takes changes, `onChange` tells the relay client, which declares it anew. Everything a person is
 * sent to (the screen, device links, the claim link, HTTPS addresses) names the current host only.
 */
import { randomInt } from 'node:crypto';
import type { SecureContext } from 'node:tls';
import {
  OWN_ADDRESS_SOON_FOR_MS,
  OWN_ADDRESS_SOON_POLL_MS,
  OWN_ADDRESS_WAITING_POLL_MS,
  type OwnAddressLeavingHost,
  ownAddressReadDue,
  ownAddressStatePollMs,
  type ServedOwnAddressCert,
  spkiSha256,
  summaryFailure,
  verifyOwnAddressCert,
} from '@whombat/box-link/own-address';
import {
  OWN_ADDRESS_CT_POLL_S,
  type OwnAddressCtResponse,
  type OwnAddressStateResponse,
} from '@whombat/control-contracts/local';
import { drawOwnAddressLabel } from '@whombat/core/own-address';
import { ownAddressOrigin } from '@whombat/protocol/own-address';
import type { RelayDoorClass } from '@whombat/protocol/relay';
import { HOSTED_APP_RP_ID, type OwnAddressSummary, PERSONAL_PASSKEY_RP_ID } from '@whombat/protocol/session';
import { and, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import { outsideCommandScope } from '../../commit/scope';
import {
  applianceEndpoints,
  appliancePasskeys,
  applianceState,
  type OwnAddressCloseDecidedBy,
  ownAddressCerts,
  ownAddressForeign,
  principals,
} from '../../db/schema/index';
import { dbWrite } from '../../db/writes';
import { personAccountId } from '../../read/principals';
import type { Services } from '../../services';
import { ManagerCallError, type ManagerPort } from '../ports';
import { ClaimLink } from './claim-link';
import { coversAny, type ForeignCertificate, foreignCertificates, knownZoneCertificate } from './ct';

const STATE_ID = 1;

export {
  OWN_ADDRESS_SOON_FOR_MS,
  OWN_ADDRESS_SOON_POLL_MS,
  OWN_ADDRESS_WAITING_POLL_MS,
  type OwnAddressLeavingHost,
  ownAddressReadDue,
  spkiSha256,
  summaryFailure,
};

const STEADY_TICK_MS = 60_000;
/** Draws of a label in a row that control may call used, then a pause. */
export const LABEL_DRAWS_MAX = 5;
export const LABEL_PAUSE_MS = 3_600_000;
/** A register that couldn't reach control is tried again this soon. */
const REGISTER_RETRY_MS = 60_000;
/** Protocol ceiling on `OwnAddressSummary.onlyHere`. */
const ONLY_HERE_MAX = 10_000;

/**
 * Counts active people (owner and live members) who have at least one passkey that works only at this box's own
 * address (a box passkey of its hosts, or a personal passkey with RP ID `whombat.app`) and none under
 * `app.whombat.com`. Counts people, never passkeys or names.
 */
export function countOnlyHerePeople(input: {
  hosts: readonly string[];
  activeAccountIds: ReadonlySet<string>;
  passkeys: readonly { accountId: string; rpId: string | null }[];
  /** True when a null-`rpId` passkey verifies under `app.whombat.com` (a box registered at control). */
  nullRpIsHostedApp?: boolean;
}): number {
  const hostSet = new Set(input.hosts);
  const hasAddressOnly = new Set<string>();
  const hasHostedApp = new Set<string>();
  for (const row of input.passkeys) {
    if (!input.activeAccountIds.has(row.accountId)) continue;
    if (row.rpId === HOSTED_APP_RP_ID || (row.rpId === null && input.nullRpIsHostedApp === true)) {
      hasHostedApp.add(row.accountId);
    } else if (row.rpId !== null && (row.rpId === PERSONAL_PASSKEY_RP_ID || hostSet.has(row.rpId))) {
      hasAddressOnly.add(row.accountId);
    }
  }
  let count = 0;
  for (const accountId of hasAddressOnly) {
    if (!hasHostedApp.has(accountId)) count += 1;
  }
  return Math.min(count, ONLY_HERE_MAX);
}

/**
 * Counts the active people the automatic close waits for: everyone `countOnlyHerePeople` counts, and everyone with no
 * `app.whombat.com` passkey whose only signed-in devices are browsers. The box can't tell which page such a browser
 * was let in on; when it was the old address (a box claimed on its own page whose owner chose “Later”, a member who
 * joined there), closing would leave that person nothing to sign in with.
 */
export function countCloseBlockers(input: {
  hosts: readonly string[];
  activeAccountIds: ReadonlySet<string>;
  passkeys: readonly { accountId: string; rpId: string | null }[];
  /** Live (not revoked) devices. */
  endpoints: readonly { accountId: string | null; platform: string }[];
  nullRpIsHostedApp?: boolean;
}): number {
  const hostSet = new Set(input.hosts);
  const hasHostedApp = new Set<string>();
  const hasAddressOnly = new Set<string>();
  for (const row of input.passkeys) {
    if (!input.activeAccountIds.has(row.accountId)) continue;
    if (row.rpId === HOSTED_APP_RP_ID || (row.rpId === null && input.nullRpIsHostedApp === true)) {
      hasHostedApp.add(row.accountId);
    } else if (row.rpId !== null && (row.rpId === PERSONAL_PASSKEY_RP_ID || hostSet.has(row.rpId))) {
      hasAddressOnly.add(row.accountId);
    }
  }
  const hasBrowser = new Set<string>();
  const hasOtherDevice = new Set<string>();
  for (const row of input.endpoints) {
    if (!row.accountId || !input.activeAccountIds.has(row.accountId)) continue;
    (row.platform === 'web' ? hasBrowser : hasOtherDevice).add(row.accountId);
  }
  let count = 0;
  for (const accountId of input.activeAccountIds) {
    if (hasHostedApp.has(accountId)) continue;
    const browserOnly = hasBrowser.has(accountId) && !hasOtherDevice.has(accountId);
    if (hasAddressOnly.has(accountId) || browserOnly) count += 1;
  }
  return Math.min(count, ONLY_HERE_MAX);
}

export type AutoCloseDecision =
  | { action: 'none' }
  | { action: 'mark_decided'; by: 'owner' }
  | { action: 'close'; by: 'auto' }
  | { action: 'wait'; onlyHere: number };

export type AutoCloseStatus =
  | { state: 'decided'; by: OwnAddressCloseDecidedBy }
  | { state: 'waiting'; waitingFor: number }
  | { state: 'pending' }
  | { state: 'unclaimed' };

/**
 * Decides what the one-time automatic close of the old address should do right now.
 * Runs only on a claimed box that has an own address and no prior decision.
 */
export function decideAutoClose(input: {
  claimed: boolean;
  hasAddress: boolean;
  closed: boolean;
  decidedBy: OwnAddressCloseDecidedBy | null;
  onlyHere: number;
}): AutoCloseDecision {
  if (!input.claimed || !input.hasAddress || input.decidedBy !== null) return { action: 'none' };
  if (input.closed) return { action: 'mark_decided', by: 'owner' };
  if (input.onlyHere === 0) return { action: 'close', by: 'auto' };
  return { action: 'wait', onlyHere: input.onlyHere };
}

export interface OwnAddressOptions {
  services: Services;
  manager: ManagerPort;
  /** A uniform integer below `n` (tests pass their own). */
  randomInt?: (n: number) => number;
  /** Tests: no timers. */
  timers?: boolean;
  /**
   * Whether the runtime draws the label itself: only with a manager from before Whombat Link. With Link, control gives
   * the label and the manager registers it; the runtime then only reads it.
   */
  drawsLabel?: () => boolean;
  /** Whether legacy null-`rpId` passkeys on this box verify under `app.whombat.com`. */
  nullRpIsHostedApp?: () => boolean;
}

export class OwnAddressService {
  /** The manager's last answer; null before the first, or none (404). */
  private state: OwnAddressStateResponse | null = null;
  private ct: OwnAddressCtResponse | null = null;
  /** The certificates served now, by host: the current host's and the leaving one's. */
  private readonly served = new Map<string, ServedOwnAddressCert>();
  /** The hosts last told to `onHosts` (null before the first definite answer). */
  private lastHosts: string[] | null = null;
  private reach = true;
  private addressClosed = false;
  private closeDecided: OwnAddressCloseDecidedBy | null = null;
  private waitingForClose: { onlyHere: number; since: string } | null = null;
  private autoCloseInFlight: Promise<AutoCloseDecision> | null = null;
  private autoCloseDirty = false;
  private closeQueue: Promise<unknown> = Promise.resolve();
  /** The A3 flag: null until decided. */
  private routeOff: boolean | null = null;
  private foreign: (ForeignCertificate & { firstSeenAt: string })[] = [];
  private draws = 0;
  private pausedUntil = 0;
  private registerAt = 0;
  private stateTimer: NodeJS.Timeout | null = null;
  private ctTimer: NodeJS.Timeout | null = null;
  private polling: Promise<void> | null = null;
  private lastAccepts = '';
  private lastLabel: string | null = null;
  /** The claim link of an unclaimed box inside A3 (shown on its screen). */
  readonly claimLink: ClaimLink;
  /** What the box takes or is called changed: the relay client declares it anew (`fresh`: a new label, a new ticket). */
  onChange: ((fresh: boolean) => void) | null = null;
  /** The address became ready, changed, or was switched on or off (the console's address and claim link). */
  onReady: (() => void) | null = null;
  /** The address's Inbox notices changed (e.g. closed, reopened, or waiting-to-close count changed). */
  onNoticeChange: (() => void) | null = null;
  /** A foreign certificate was found (`notices.ts` tells the person). */
  onForeign: ((found: ForeignCertificate[]) => void) | null = null;
  /**
   * The hosts the box answers at changed (a move, the leaving host stopping): `now` and `before`, current
   * first. Only between two definite answers of the manager, never while it can't be read or the address is off.
   */
  onHosts: ((now: readonly string[], before: readonly string[]) => void) | null = null;

  constructor(private readonly options: OwnAddressOptions) {
    this.claimLink = new ClaimLink(() => options.services.clock().getTime());
  }

  private get services() {
    return this.options.services;
  }

  private now(): Date {
    return this.services.clock();
  }

  /* Start -------------------------------------------------------------------------------------------------------- */

  async start(): Promise<void> {
    this.soon();
    await this.load();
    await this.poll();
    await this.readCt();
    if (this.options.timers === false) return;
    this.ctTimer = setInterval(() => void this.readCt().catch(() => {}), OWN_ADDRESS_CT_POLL_S * 1000);
    this.ctTimer.unref?.();
    this.scheduleTick();
  }

  stop(): void {
    if (this.stateTimer) clearTimeout(this.stateTimer);
    if (this.ctTimer) clearInterval(this.ctTimer);
    this.stateTimer = null;
    this.ctTimer = null;
  }

  private lastPollAt = 0;
  private soonUntil = 0;

  /** Read the manager quickly for the next minutes while the first certificate is awaited (a start, Link moved). */
  soon(): void {
    this.soonUntil = this.now().getTime() + OWN_ADDRESS_SOON_FOR_MS;
    this.scheduleTick();
  }

  private scheduleTick(): void {
    if (!this.ctTimer) return;
    if (this.stateTimer) clearTimeout(this.stateTimer);
    const now = this.now().getTime();
    const renewal = this.renewalAt();
    const leaving = this.leaving()?.until.getTime() ?? Infinity;
    const nextPoll =
      this.lastPollAt + ownAddressStatePollMs(now, this.soonUntil, this.waiting(), now >= renewal);
    const due = Math.min(now + STEADY_TICK_MS, leaving, renewal > now ? renewal : Infinity, nextPoll);
    this.stateTimer = setTimeout(
      () => {
        this.stateTimer = null;
        void this.tick()
          .catch(() => {})
          .finally(() => this.scheduleTick());
      },
      Math.max(1, Math.ceil(due - now)),
    );
    this.stateTimer.unref?.();
  }

  /** One beat of the read timer: notices the leaving host's end, and reads the manager's state when it is due. */
  tick(): Promise<void> {
    this.checkHosts();
    const due = ownAddressReadDue({
      at: this.now().getTime(),
      lastPollAt: this.lastPollAt,
      soonUntil: this.soonUntil,
      waiting: this.waiting(),
      renewing: this.renewing(),
    });
    return due ? this.poll() : Promise.resolve();
  }

  /**
   * Whether the served certificate is past two thirds of its life, when the manager renews it: read quickly until the
   * new one is served, so a short-lived certificate never ends before the runtime saw its renewal.
   */
  private renewing(): boolean {
    return this.now().getTime() >= this.renewalAt();
  }

  private renewalAt(): number {
    const host = this.host();
    const s = host ? this.served.get(host) : undefined;
    if (!s) return Infinity;
    const life = s.notAfter.getTime() - s.notBefore.getTime();
    return s.notBefore.getTime() + (life * 2) / 3;
  }

  /** Whether the box has a label but serves no certificate yet. */
  private waiting(): boolean {
    const host = this.host();
    return Boolean(
      this.state?.enabled && (this.state.label === undefined || !host || !this.served.has(host)),
    );
  }

  private async load(): Promise<void> {
    await dbWrite(this.services.db, (w) =>
      w.insert(applianceState).values({ id: STATE_ID }).onConflictDoNothing(),
    );
    const [row] = await this.services.db
      .select({
        reach: applianceState.ownAddressReach,
        closed: applianceState.ownAddressClosed,
        decided: applianceState.ownAddressCloseDecided,
        routeOff: applianceState.sharedRouteOff,
        claimed: applianceState.claimConsumedAt,
      })
      .from(applianceState)
      .where(eq(applianceState.id, STATE_ID));
    this.reach = row?.reach ?? true;
    this.routeOff = row?.routeOff ?? null;
    if (!row?.claimed && (row?.closed || row?.decided !== null)) {
      // A box nobody owns always answers at its address and resets any prior close decision so setup works cleanly.
      await dbWrite(this.services.db, (w) =>
        w
          .update(applianceState)
          .set({ ownAddressClosed: false, ownAddressCloseDecided: null, updatedAt: this.now() })
          .where(and(eq(applianceState.id, STATE_ID), isNull(applianceState.claimConsumedAt))),
      );
      this.addressClosed = false;
      this.closeDecided = null;
      this.waitingForClose = null;
    } else {
      this.addressClosed = row?.closed ?? false;
      this.closeDecided = row?.decided ?? null;
      if (this.closeDecided !== null) this.waitingForClose = null;
    }
    const foreign = await this.services.db.select().from(ownAddressForeign);
    this.foreign = foreign.map((f) => ({
      spkiSha256: f.spkiSha256,
      names: f.names,
      notBefore: f.notBefore.toISOString(),
      notAfter: f.notAfter.toISOString(),
      firstSeenAt: f.firstSeenAt.toISOString(),
    }));
  }

  /* The manager's state ------------------------------------------------------------------------------------------ */

  /** Reads the manager's state, registers a label when there is none, and serves a new certificate. One at a time. */
  poll(): Promise<void> {
    this.polling ??= this.pollOnce().finally(() => {
      this.polling = null;
      this.scheduleTick();
    });
    return this.polling;
  }

  private async pollOnce(): Promise<void> {
    this.lastPollAt = this.now().getTime();
    const read = this.options.manager.ownAddressState?.bind(this.options.manager);
    let state: OwnAddressStateResponse | null;
    try {
      state = read ? await read() : null;
    } catch (err) {
      if (!(err instanceof ManagerCallError && err.status === 404)) {
        this.services.log.debug({ err: String(err) }, 'own address: the manager’s state wasn’t read');
        return;
      }
      state = null;
    }
    await this.decideRouteOff(state?.enabled === true);
    this.state = state?.enabled ? state : null;
    // A label only on a box inside A3 or one already claimed: control refuses the claim of an unclaimed box with a label
    // (it is set up at its address), which a box outside A3 can't be.
    if (
      this.state &&
      !this.state.label &&
      this.options.drawsLabel?.() !== false &&
      (this.sharedRouteOff || (await this.claimed()))
    )
      await this.register();
    await this.settle();
  }

  /**
   * After a new state: serves the current host's new certificate, and the leaving host's pair while none is served for
   * it; forgets pairs of hosts it no longer answers at; tells what changed.
   */
  private async settle(): Promise<void> {
    const host = this.host();
    if (host && this.state?.cert && this.state.cert.serial !== this.served.get(host)?.serial)
      await this.serveCertificate(host, false);
    const leaving = this.leaving();
    if (leaving && !this.contextFor(leaving.host)) await this.serveCertificate(leaving.host, true);
    if (this.state) {
      const hosts = this.hosts();
      for (const h of [...this.served.keys()]) if (!hosts.includes(h)) this.served.delete(h);
    }
    this.checkHosts();
    await this.checkAutoClose();
  }

  /**
   * The A3 flag (own-address.md): set once, at the first start, true when the manager says the own address is on. A box
   * claimed before it was decided started on the shared route. Never changed later.
   */
  private async decideRouteOff(enabled: boolean): Promise<void> {
    if (this.routeOff !== null) return;
    const decided = await this.services.pipeline.transactAccount(async (tx) => {
      const [row] = await tx
        .select({ routeOff: applianceState.sharedRouteOff, claimed: applianceState.claimConsumedAt })
        .from(applianceState)
        .where(eq(applianceState.id, STATE_ID))
        .for('update');
      if (row?.routeOff !== null && row?.routeOff !== undefined) return row.routeOff;
      const value = enabled && !row?.claimed;
      await tx
        .update(applianceState)
        .set({ sharedRouteOff: value, updatedAt: this.now() })
        .where(and(eq(applianceState.id, STATE_ID), isNull(applianceState.sharedRouteOff)));
      return value;
    });
    this.routeOff = decided;
    if (decided) this.services.log.info({}, 'own address: this Whombat starts with its own address only');
  }

  private async claimed(): Promise<boolean> {
    const [row] = await this.services.db
      .select({ at: applianceState.claimConsumedAt })
      .from(applianceState)
      .where(eq(applianceState.id, STATE_ID));
    return Boolean(row?.at);
  }

  /** Draws a label and has the manager register it at control (D1). */
  private async register(): Promise<void> {
    const register = this.options.manager.ownAddressRegister?.bind(this.options.manager);
    const at = Date.now();
    if (!register || at < this.pausedUntil || at < this.registerAt) return;
    const random = this.options.randomInt ?? ((n: number) => randomInt(n));
    while (this.draws < LABEL_DRAWS_MAX) {
      const label = drawOwnAddressLabel(random);
      try {
        this.state = await register(label);
        this.draws = 0;
        this.services.log.info({}, 'own address: label registered');
        return;
      } catch (err) {
        const code = err instanceof ManagerCallError ? err.code : '';
        if (code === 'own_address.label_taken' || code === 'own_address.label_invalid') {
          this.draws += 1;
          continue;
        }
        if (code === 'own_address.off') {
          this.state = null;
          return;
        }
        this.registerAt = at + REGISTER_RETRY_MS;
        this.services.log.info({ err: String(err) }, 'own address: the label wasn’t registered yet');
        return;
      }
    }
    this.draws = 0;
    this.pausedUntil = at + LABEL_PAUSE_MS;
    this.services.log.warn({}, 'own address: control called every drawn label used; trying again in an hour');
  }

  /**
   * Fetches the pair the manager hands out now for `host`, records it, and only then serves it. The current host's is
   * asked for without a host, as an older manager knows it; the leaving one's by its host.
   */
  private async serveCertificate(host: string, leaving: boolean): Promise<void> {
    const fetch = this.options.manager.ownAddressCert?.bind(this.options.manager);
    if (!fetch) return;
    try {
      const pair = await (leaving ? fetch(host) : fetch());
      const verified = verifyOwnAddressCert(pair, host);
      await this.recordOwn([pair]);
      this.served.set(host, verified);
      this.services.log.info({ notAfter: pair.notAfter, leaving }, 'own address: serving a new certificate');
      this.onReady?.();
    } catch (err) {
      this.services.log.warn({ err: String(err), leaving }, 'own address: the certificate wasn’t taken');
    }
  }

  /** Adds certificates to the box's own list (served or ordered): never foreign. */
  private async recordOwn(
    certs: readonly { serial: string; spkiSha256: string; notBefore: string; notAfter: string }[],
  ): Promise<void> {
    if (!certs.length) return;
    await dbWrite(this.services.db, (w) =>
      w
        .insert(ownAddressCerts)
        .values(
          certs.map((c) => ({
            serial: c.serial,
            spkiSha256: c.spkiSha256,
            notBefore: new Date(c.notBefore),
            notAfter: new Date(c.notAfter),
          })),
        )
        .onConflictDoNothing(),
    );
  }

  /* The certificate watch ---------------------------------------------------------------------------------------- */

  /** Reads what the watch found, merges what the manager ordered into the own list, and keeps what is foreign. */
  async readCt(): Promise<void> {
    const read = this.options.manager.ownAddressCt?.bind(this.options.manager);
    const hosts = this.hosts();
    if (!read || !hosts.length) return;
    let ct: OwnAddressCtResponse;
    try {
      ct = await read();
    } catch (err) {
      this.services.log.debug({ err: String(err) }, 'own address: the certificate watch wasn’t read');
      return;
    }
    this.ct = ct;
    await this.recordOwn(ct.ordered);
    const own = new Set(
      (await this.services.db.select({ spki: ownAddressCerts.spkiSha256 }).from(ownAddressCerts)).map(
        (r) => r.spki,
      ),
    );
    const found = foreignCertificates({ hosts, own, certs: ct.certs, at: this.now().getTime() });
    const known = new Set(this.foreign.map((f) => f.spkiSha256));
    const fresh = found.filter((f) => !known.has(f.spkiSha256));
    if (!fresh.length) return;
    const at = this.now();
    await dbWrite(this.services.db, (w) =>
      w
        .insert(ownAddressForeign)
        .values(
          fresh.map((f) => ({
            spkiSha256: f.spkiSha256,
            names: f.names,
            notBefore: new Date(f.notBefore),
            notAfter: new Date(f.notAfter),
            firstSeenAt: at,
          })),
        )
        .onConflictDoNothing(),
    );
    this.foreign.push(...fresh.map((f) => ({ ...f, firstSeenAt: at.toISOString() })));
    this.services.log.warn({ count: fresh.length }, 'own address: a certificate this Whombat didn’t ask for');
    this.onForeign?.(fresh);
    this.changed();
  }

  /** The foreign certificates still valid now. */
  async validForeign(): Promise<(typeof this.foreign)[number][]> {
    const now = this.now();
    const rows = await this.services.db
      .select({ spki: ownAddressForeign.spkiSha256 })
      .from(ownAddressForeign)
      .where(gt(ownAddressForeign.notAfter, now));
    const live = new Set(rows.map((r) => r.spki));
    return this.liveForeign().filter((f) => live.has(f.spkiSha256));
  }

  /**
   * The foreign certificates that matter now: still within their dates, not one of Cloudflare's known ones, and for a
   * host the box still answers at (one found for a host it left is no opening any more). While the hosts aren't known
   * (the manager unread) every one counts: an alarm never goes quiet for lack of an answer.
   */
  private liveForeign(): (typeof this.foreign)[number][] {
    const now = this.now().getTime();
    const hosts = this.hosts();
    return this.foreign.filter(
      (f) =>
        Date.parse(f.notAfter) > now &&
        !knownZoneCertificate(f.spkiSha256, now) &&
        (!hosts.length || coversAny(f.names, hosts)),
    );
  }

  /* What the box takes ------------------------------------------------------------------------------------------- */

  /** Whether this box has an own address at all (the manager says so). */
  get enabled(): boolean {
    return this.state?.enabled === true;
  }

  /** The A3 flag (false until decided). */
  get sharedRouteOff(): boolean {
    return this.routeOff === true;
  }

  /** The current host: the one every screen, link and summary names. */
  host(): string | null {
    return this.state?.host ?? null;
  }

  label(): string | null {
    return this.state?.label ?? null;
  }

  /**
   * The host the box is leaving while it still answers there: the manager names it, it isn't the current one, and its
   * date hasn't come.
   */
  leaving(): OwnAddressLeavingHost | null {
    const leaving = this.state?.leaving;
    const host = this.host();
    if (!leaving || !host || leaving.host === host) return null;
    const until = Date.parse(leaving.until);
    if (!Number.isFinite(until) || until <= this.now().getTime()) return null;
    return { label: leaving.label, host: leaving.host, until: new Date(until) };
  }

  /** The hosts the box answers at now: the current one, then the leaving one. Empty while it has none. */
  hosts(): string[] {
    const host = this.host();
    if (!host) return [];
    const leaving = this.leaving();
    return leaving ? [host, leaving.host] : [host];
  }

  /** Whether the box answers at `host` now (the current host, or the leaving one before its date). */
  servesHost(host: string): boolean {
    return this.hosts().includes(host);
  }

  /** The certificate for `host` while the box answers there and one is served and valid now. */
  contextFor(host: string): SecureContext | null {
    if (!this.servesHost(host)) return null;
    const served = this.served.get(host);
    const now = this.now();
    return served && served.notBefore <= now && served.notAfter > now ? served.context : null;
  }

  /** The certificate for the current host while one is served and still valid. */
  context(): SecureContext | null {
    const host = this.host();
    return host ? this.contextFor(host) : null;
  }

  /** The hosts a browser can open now: those the box answers at with a valid certificate, current first. */
  webHosts(): string[] {
    return this.hosts().filter((h) => this.contextFor(h) !== null);
  }

  /**
   * Notices a change of the hosts the box answers at (the leaving one's date came, a new state): tells the relay when
   * what it takes changed, and `onHosts` when the hosts did. Only a definite answer counts.
   */
  checkHosts(): void {
    this.changed();
    if (!this.state || !this.host()) return;
    const hosts = this.hosts();
    const before = this.lastHosts;
    if (before && before.join(',') === hosts.join(',')) return;
    this.lastHosts = hosts;
    if (before) {
      this.services.log.info({ hosts: hosts.length }, 'own address: the hosts it answers at changed');
      this.onHosts?.(hosts, before);
      this.onReady?.();
    }
  }

  /** Whether this box currently has an own-address host from the manager. */
  hasAddress(): boolean {
    return Boolean(this.state && this.host());
  }

  /** Whether the owner closed the old address (`ownAddress.closed.set`). */
  closed(): boolean {
    return this.addressClosed;
  }

  /** Whether the address has what it needs to serve: its host and a valid certificate. */
  ready(): boolean {
    return Boolean(this.host() && this.context());
  }

  /**
   * Whether a browser that opens the address now gets the box's page: ready, not closed by the owner, and the box
   * takes web traffic there (the owner's reach switch is on, `accepts`). Only then is it an address to show or put in
   * a link: when closed or unreachable, screens, links and HTTPS addresses fall back to other ways in.
   */
  serving(): boolean {
    return this.ready() && !this.addressClosed && this.accepts().includes('web');
  }

  /**
   * A phase 2 seam: whether browsers may open the address now. Phase 2 shuts it while a foreign certificate is valid;
   * today it is always open.
   */
  webOpen(): boolean {
    return true;
  }

  /** Whether joins with passkeys made for this address are allowed now (refused while the address is closed). */
  joinsAllowed(): boolean {
    return !this.addressClosed;
  }

  /** The door classes this box takes now (declared in the relay's control hello). */
  accepts(): RelayDoorClass[] {
    if (!this.state?.label) return [];
    return this.webHosts().length && this.reach && this.webOpen() ? ['web', 'acme'] : ['acme'];
  }

  /**
   * Whether the box takes open streams (visitors who reach it through the relay by its PeerId), its ticket aside: the
   * owner's switch for reaching it from anywhere covers them as it covers the door, and so does a door shut to browsers.
   * No certificate is needed: nothing ends TLS on the box for them.
   */
  takesOpen(): boolean {
    return this.reach && this.webOpen();
  }

  private changed(): void {
    const accepts = `${this.accepts().join(',')}${this.takesOpen() ? '+open' : ''}`;
    const label = this.label();
    const fresh = label !== this.lastLabel;
    if (accepts === this.lastAccepts && !fresh) return;
    this.lastAccepts = accepts;
    this.lastLabel = label;
    this.onChange?.(fresh);
  }

  /** The owner's switch (`ownAddress.reach.set`): kept, declared to the relay, and the screen names another way in. */
  async setReach(on: boolean): Promise<void> {
    await dbWrite(this.services.db, (w) =>
      w
        .update(applianceState)
        .set({ ownAddressReach: on, updatedAt: this.now() })
        .where(eq(applianceState.id, STATE_ID)),
    );
    this.reach = on;
    this.changed();
    this.onReady?.();
  }

  /**
   * The owner's Old address switch (`ownAddress.closed.set`): kept in `appliance_state`, marks the close decision as
   * the owner's so automatic close never overrides them, stops screens and links from naming the host, refuses
   * passkeys made for the address, and turns HTTP visits at the door into a redirect to app.whombat.com while leaving
   * the open route and certificate renewals untouched.
   */
  async setClosed(closed: boolean): Promise<void> {
    return this.oneAtATime(() => this.setClosedNow(closed));
  }

  /**
   * Runs the switch, the automatic close and the reopening of an unclaimed box one after another: each reads the
   * stored state and then sets the live one, so one finishing in the middle of another would leave the door in a state
   * the database doesn't have.
   */
  private oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const run = this.closeQueue.then(work, work);
    this.closeQueue = run.catch(() => undefined);
    return run;
  }

  private async setClosedNow(closed: boolean): Promise<void> {
    const now = this.now();
    await dbWrite(this.services.db, (w) =>
      w
        .insert(applianceState)
        .values({
          id: STATE_ID,
          ownAddressClosed: closed,
          ownAddressCloseDecided: 'owner',
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: applianceState.id,
          set: { ownAddressClosed: closed, ownAddressCloseDecided: 'owner', updatedAt: now },
        }),
    );
    this.addressClosed = closed;
    this.closeDecided = 'owner';
    this.waitingForClose = null;
    this.services.log.info(
      { closed },
      closed ? 'own address: the owner closed the address' : 'own address: the owner opened the address',
    );
    this.changed();
    this.onReady?.();
    this.onNoticeChange?.();
  }

  /**
   * Checks whether this claimed box should close its old address automatically once. Serializes concurrent calls and
   * re-runs once if another passkey or member change arrived while a check was in flight.
   */
  async checkAutoClose(): Promise<AutoCloseDecision> {
    if (this.autoCloseInFlight) {
      this.autoCloseDirty = true;
      await this.autoCloseInFlight;
      if (!this.autoCloseDirty) return { action: 'none' };
    }
    let last: AutoCloseDecision = { action: 'none' };
    const run = async (): Promise<AutoCloseDecision> => {
      do {
        this.autoCloseDirty = false;
        last = await this.oneAtATime(() => this.checkAutoCloseOnce());
      } while (this.autoCloseDirty);
      return last;
    };
    this.autoCloseInFlight = run().finally(() => {
      this.autoCloseInFlight = null;
    });
    return this.autoCloseInFlight;
  }

  private async checkAutoCloseOnce(): Promise<AutoCloseDecision> {
    if (this.services.schemaAccess === 'read-only' || !this.hasAddress()) return { action: 'none' };
    const [row] = await this.services.db
      .select({
        claimed: applianceState.claimConsumedAt,
        closed: applianceState.ownAddressClosed,
        decided: applianceState.ownAddressCloseDecided,
      })
      .from(applianceState)
      .where(eq(applianceState.id, STATE_ID));
    if (!row?.claimed) {
      const hadWaiting = this.waitingForClose !== null;
      this.waitingForClose = null;
      if (hadWaiting) this.onNoticeChange?.();
      return { action: 'none' };
    }
    if (row.decided !== null) {
      this.closeDecided = row.decided;
      const hadWaiting = this.waitingForClose !== null;
      this.waitingForClose = null;
      if (hadWaiting) this.onNoticeChange?.();
      return { action: 'none' };
    }
    const onlyHere = row.closed ? 0 : await this.closeBlockersCount();
    const decision = decideAutoClose({
      claimed: true,
      hasAddress: this.hasAddress(),
      closed: row.closed,
      decidedBy: row.decided,
      onlyHere,
    });
    if (decision.action === 'mark_decided') {
      const [marked] = await dbWrite(this.services.db, (w) =>
        w
          .update(applianceState)
          .set({ ownAddressCloseDecided: decision.by, updatedAt: this.now() })
          .where(
            and(
              eq(applianceState.id, STATE_ID),
              isNotNull(applianceState.claimConsumedAt),
              isNull(applianceState.ownAddressCloseDecided),
            ),
          )
          .returning({ closed: applianceState.ownAddressClosed }),
      );
      if (!marked) return { action: 'none' };
      this.addressClosed = marked.closed;
      this.closeDecided = decision.by;
      const hadWaiting = this.waitingForClose !== null;
      this.waitingForClose = null;
      if (hadWaiting) this.onNoticeChange?.();
      return decision;
    }
    if (decision.action === 'close') {
      const [updated] = await dbWrite(this.services.db, (w) =>
        w
          .update(applianceState)
          .set({ ownAddressClosed: true, ownAddressCloseDecided: 'auto', updatedAt: this.now() })
          .where(
            and(
              eq(applianceState.id, STATE_ID),
              isNotNull(applianceState.claimConsumedAt),
              isNull(applianceState.ownAddressCloseDecided),
            ),
          )
          .returning({
            closed: applianceState.ownAddressClosed,
            decided: applianceState.ownAddressCloseDecided,
          }),
      );
      if (!updated) return { action: 'none' };
      this.addressClosed = true;
      this.closeDecided = 'auto';
      this.waitingForClose = null;
      this.services.log.info(
        { closed: true, by: 'auto' },
        'own address: closed the old address automatically',
      );
      this.changed();
      this.onReady?.();
      this.onNoticeChange?.();
      return decision;
    }
    if (decision.action === 'wait') {
      const prev = this.waitingForClose;
      this.waitingForClose = {
        onlyHere: decision.onlyHere,
        since: prev?.since ?? this.now().toISOString(),
      };
      if (!prev || prev.onlyHere !== decision.onlyHere) this.onNoticeChange?.();
    }
    return decision;
  }

  /** Re-checks one-time auto-close in the background after passkeys or members change. */
  checkAutoCloseSoon(): void {
    if (this.closeDecided !== null || !this.hasAddress()) return;
    void outsideCommandScope(() => this.checkAutoClose()).catch((err) =>
      this.services.log.warn({ err: String(err) }, 'own address: the automatic close check failed'),
    );
  }

  /** While waiting for people to move off the old address before closing it automatically; null otherwise. */
  closeWaiting(): { onlyHere: number; since: string } | null {
    if (this.addressClosed || this.closeDecided !== null) return null;
    return this.waitingForClose;
  }

  /** State of the one-time automatic close step, for the root socket. */
  async autoCloseStatus(): Promise<AutoCloseStatus> {
    const [row] = await this.services.db
      .select({
        claimed: applianceState.claimConsumedAt,
        decided: applianceState.ownAddressCloseDecided,
      })
      .from(applianceState)
      .where(eq(applianceState.id, STATE_ID));
    if (!row?.claimed) return { state: 'unclaimed' };
    if (row.decided !== null) return { state: 'decided', by: row.decided };
    if (this.hasAddress()) {
      const waitingFor = await this.closeBlockersCount();
      if (waitingFor > 0) return { state: 'waiting', waitingFor };
    }
    return { state: 'pending' };
  }

  /** Reopens the address while nobody owns this box so a box set up again stays claimable there. */
  async reopenIfUnclaimed(): Promise<boolean> {
    return this.oneAtATime(() => this.reopenIfUnclaimedNow());
  }

  private async reopenIfUnclaimedNow(): Promise<boolean> {
    const [row] = await this.services.db
      .select({
        claimed: applianceState.claimConsumedAt,
        closed: applianceState.ownAddressClosed,
        decided: applianceState.ownAddressCloseDecided,
      })
      .from(applianceState)
      .where(eq(applianceState.id, STATE_ID));
    if (row?.claimed) return false;
    if (row?.closed || row?.decided !== null) {
      await dbWrite(this.services.db, (w) =>
        w
          .update(applianceState)
          .set({ ownAddressClosed: false, ownAddressCloseDecided: null, updatedAt: this.now() })
          .where(and(eq(applianceState.id, STATE_ID), isNull(applianceState.claimConsumedAt))),
      );
    }
    const hadWaiting = this.waitingForClose !== null;
    this.closeDecided = null;
    this.waitingForClose = null;
    if (!this.addressClosed && !row?.closed) {
      if (hadWaiting) this.onNoticeChange?.();
      return false;
    }
    this.addressClosed = false;
    this.changed();
    this.onReady?.();
    if (hadWaiting) this.onNoticeChange?.();
    return true;
  }

  /** How many active people can sign in only at this address right now (no `app.whombat.com` passkey). */
  async onlyHereCount(): Promise<number> {
    const people = await this.peopleAndPasskeys();
    if (!people) return 0;
    return countOnlyHerePeople({ ...people, nullRpIsHostedApp: this.options.nullRpIsHostedApp?.() ?? false });
  }

  /** How many active people the automatic close waits for (`countCloseBlockers`). */
  async closeBlockersCount(): Promise<number> {
    const people = await this.peopleAndPasskeys();
    if (!people) return 0;
    const endpoints = await this.services.db
      .select({ accountId: applianceEndpoints.accountId, platform: applianceEndpoints.platform })
      .from(applianceEndpoints)
      .where(isNull(applianceEndpoints.revokedAt));
    return countCloseBlockers({
      ...people,
      endpoints,
      nullRpIsHostedApp: this.options.nullRpIsHostedApp?.() ?? false,
    });
  }

  /** The owner and live members, and the live passkeys; null without an address or anyone to count. */
  private async peopleAndPasskeys(): Promise<{
    hosts: string[];
    activeAccountIds: Set<string>;
    passkeys: { accountId: string; rpId: string | null }[];
  } | null> {
    const hosts = this.hosts();
    if (!hosts.length) return null;
    const [owner, memberRows, passkeyRows] = await Promise.all([
      personAccountId(this.services.db),
      this.services.db
        .select({ accountId: principals.accountId })
        .from(principals)
        .where(
          and(
            eq(principals.kind, 'person'),
            isNotNull(principals.accountId),
            isNotNull(principals.memberAccess),
            isNull(principals.memberRemovedAt),
          ),
        ),
      this.services.db
        .select({ accountId: appliancePasskeys.accountId, rpId: appliancePasskeys.rpId })
        .from(appliancePasskeys)
        .where(isNull(appliancePasskeys.removedAt)),
    ]);
    const activeAccountIds = new Set<string>();
    if (owner) activeAccountIds.add(owner);
    for (const row of memberRows) if (row.accountId) activeAccountIds.add(row.accountId);
    if (!activeAccountIds.size) return null;
    return { hosts: [...hosts], activeAccountIds, passkeys: passkeyRows };
  }

  /* What the person sees ----------------------------------------------------------------------------------------- */

  /** `ownAddress` of `appliance.status`, `reach.get` and `ownAddress.status`: null while the box has none. */
  async summary(): Promise<OwnAddressSummary | null> {
    const host = this.host();
    if (!this.state || !host) return null;
    const served = this.context() ? (this.served.get(host) ?? null) : null;
    const failure = served ? undefined : summaryFailure(this.state.acme);
    const leaving = this.leaving();
    const onlyHere = await this.onlyHereCount();
    return {
      host,
      url: `https://${host}/`,
      state: served ? 'ready' : this.state.acme.state === 'failing' ? 'failing' : 'starting',
      reachable: this.reach,
      certificateEndsAt: served ? served.notAfter.toISOString() : null,
      ...(failure ? { failure } : {}),
      watch: {
        lastCheckAt: this.ct?.lastFreshAt ?? null,
        missed: (this.ct?.missed ?? []).slice(-64),
        foreign: this.liveForeign()
          .slice(-32)
          .map((f) => ({ ...f, names: f.names.slice(0, 20) })),
      },
      ...(leaving
        ? {
            leaving: {
              host: leaving.host,
              url: `${ownAddressOrigin(leaving.host)}/`,
              until: leaving.until.toISOString(),
            },
          }
        : {}),
      closed: this.addressClosed,
      onlyHere,
    };
  }

  /** The certificate watch's last answer (the notices read it). */
  watch(): OwnAddressCtResponse | null {
    return this.ct;
  }

  /** The current host's served certificate's end, for the expiring notice. */
  servedUntil(): { serial: string; notAfter: Date } | null {
    const host = this.host();
    const served = host ? this.served.get(host) : undefined;
    return served ? { serial: served.serial, notAfter: served.notAfter } : null;
  }

  /** The manager's ACME state (the failing notice). */
  acme(): OwnAddressStateResponse['acme'] | null {
    return this.state?.acme ?? null;
  }

  /** The console's alert while a certificate the box didn't ask for is still valid: since the first one was seen. */
  alert(): { kind: 'own_address_foreign'; since: string } | undefined {
    const live = this.liveForeign();
    if (!live.length) return undefined;
    const since = live.map((f) => f.firstSeenAt).sort()[0] as string;
    return { kind: 'own_address_foreign', since };
  }

  /** The claim link for the console: only while this box is inside A3, unclaimed and its address serves its page. */
  claimUrl(): string | null {
    const host = this.host();
    if (!this.sharedRouteOff || !host || !this.serving()) return null;
    return `https://${host}/c/${this.claimLink.current}`;
  }
}

const byServices = new WeakMap<object, OwnAddressService>();

/** The runtime's own address, for the root socket. */
export function setOwnAddressFor(services: object, value: OwnAddressService): void {
  byServices.set(services, value);
}

export function ownAddressOf(services: object): OwnAddressService | null {
  return byServices.get(services) ?? null;
}
