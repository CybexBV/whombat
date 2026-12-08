/**
 * Own-address certificate verification, TLS context loading, poll pacing, and Certificate Transparency tracking shared
 * between Whombat and Whombat Home. Storage is injected (`OwnAddressCertStore`, with an in-memory default) so each box
 * keeps its own own-cert and foreign-cert records where it stores state (Postgres on Whombat, JSON/SQLite on Home).
 */
import { createHash, X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { createSecureContext, type SecureContext } from 'node:tls';
import {
  OWN_ADDRESS_CT_POLL_S,
  OWN_ADDRESS_STATE_POLL_S,
  type OwnAddressCertResponse,
  type OwnAddressCtResponse,
  type OwnAddressStateResponse,
} from '@whombat/control-contracts/local';
import { ownAddressOrigin } from '@whombat/protocol/own-address';
import type { RelayDoorClass } from '@whombat/protocol/relay';
import type { OwnAddressSummary } from '@whombat/protocol/session';
import { type BoxLinkLogger, silentBoxLinkLogger } from '../types';
import { coversAny, type ForeignCertificate, foreignCertificates, knownZoneCertificate } from './ct';

/**
 * Why the manager has no certificate yet and when it tries again, for the person's screen: only while it is failing,
 * and only with a reason the contract can carry (an odd code from a newer manager is left out, not sent broken).
 */
export function summaryFailure(
  acme: OwnAddressStateResponse['acme'],
): NonNullable<OwnAddressSummary['failure']> | undefined {
  if (acme.state !== 'failing' || !acme.error || !/^[a-z0-9_]{1,40}$/.test(acme.error)) return undefined;
  const at = acme.nextAttemptAt ? Date.parse(acme.nextAttemptAt) : Number.NaN;
  return { reason: acme.error, retryAt: Number.isFinite(at) ? new Date(at).toISOString() : null };
}

/** While the box waits for its first certificate (the manager probes and orders right after registering). */
export const OWN_ADDRESS_WAITING_POLL_MS = 30_000;
/** Right after a start or a move of Link, while the first certificate is awaited. */
export const OWN_ADDRESS_SOON_POLL_MS = 1_000;
export const OWN_ADDRESS_SOON_FOR_MS = 10 * 60_000;
const STEADY_TICK_MS = 60_000;

export function ownAddressStatePollMs(
  at: number,
  soonUntil: number,
  waiting: boolean,
  renewing: boolean,
): number {
  if (waiting && at < soonUntil) return OWN_ADDRESS_SOON_POLL_MS;
  if (waiting || renewing) return OWN_ADDRESS_WAITING_POLL_MS;
  return OWN_ADDRESS_STATE_POLL_S * 1000;
}

/** Whether the manager's state is due to be read now (`at` and the others in epoch ms). */
export function ownAddressReadDue(o: {
  at: number;
  lastPollAt: number;
  soonUntil: number;
  waiting: boolean;
  renewing: boolean;
}): boolean {
  return o.at - o.lastPollAt >= ownAddressStatePollMs(o.at, o.soonUntil, o.waiting, o.renewing);
}

/** The SHA-256 of a certificate's DER SubjectPublicKeyInfo, lower-case hex (Cert Spotter's `pubkey_sha256`). */
export function spkiSha256(certPem: string): string {
  return spkiOf(new X509Certificate(certPem));
}

function spkiOf(cert: X509Certificate): string {
  const der = cert.publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex');
}

/** A verified certificate the box serves now, for one host. */
export interface ServedOwnAddressCert {
  host: string;
  serial: string;
  spkiSha256: string;
  notBefore: Date;
  notAfter: Date;
  context: SecureContext;
}

/** The host the box is leaving, while it still answers there. */
export interface OwnAddressLeavingHost {
  label: string;
  host: string;
  until: Date;
}

/** A foreign certificate with the timestamp this box first saw it. */
export interface RecordedForeignCertificate extends ForeignCertificate {
  firstSeenAt: string;
}

/** A box's own certificate metadata kept to distinguish its own renewals from foreign certificates in CT. */
export interface OwnAddressCertRecord {
  serial: string;
  spkiSha256: string;
  notBefore: string;
  notAfter: string;
}

/**
 * Verifies a certificate pair handed out by the manager against `expectedHost` and its declared SPKI SHA-256, and
 * builds a TLS 1.2+ `SecureContext`. Throws if the host or SPKI doesn't match or the key/cert pair is invalid.
 *
 * The host and the validity window are read from the certificate itself, not from what the manager says about it:
 * a browser checks the certificate, so serving one that names another host, or trusting dates it doesn't carry,
 * would break visitors while the box believed all was well.
 */
export function verifyOwnAddressCert(
  pair: OwnAddressCertResponse,
  expectedHost: string,
): ServedOwnAddressCert {
  if (pair.host !== expectedHost) throw new Error('the certificate is for another host');
  const cert = new X509Certificate(pair.certPem);
  // Browsers match only the subject alternative names (never the common name), case-insensitively, with wildcards.
  const named = isIP(expectedHost)
    ? cert.checkIP(expectedHost)
    : cert.checkHost(expectedHost, { subject: 'never' });
  if (!named) throw new Error('the certificate doesn’t name this host');
  const spki = spkiOf(cert);
  if (spki !== pair.spkiSha256) throw new Error('the certificate’s key isn’t the one named');
  const context = createSecureContext({ cert: pair.certPem, key: pair.keyPem, minVersion: 'TLSv1.2' });
  return {
    host: expectedHost,
    serial: pair.serial,
    spkiSha256: spki,
    notBefore: cert.validFromDate,
    notAfter: cert.validToDate,
    context,
  };
}

/** Minimal manager interface for reading own-address state, certificates and CT watch results. */
export interface OwnAddressManagerPort {
  ownAddressState?(): Promise<OwnAddressStateResponse>;
  ownAddressCert?(host?: string): Promise<OwnAddressCertResponse>;
  ownAddressCt?(): Promise<OwnAddressCtResponse>;
}

/** Persistence hook for own and foreign certificates (default: in-memory). */
export interface OwnAddressCertStore {
  loadOwnSpkis(): Promise<ReadonlySet<string>>;
  recordOwn(certs: readonly OwnAddressCertRecord[]): Promise<void>;
  loadForeign(): Promise<RecordedForeignCertificate[]>;
  recordForeign(certs: readonly ForeignCertificate[], at: Date): Promise<void>;
}

/** In-memory store for tests or boxes without external persistence configured yet. */
export function createMemoryOwnAddressStore(): OwnAddressCertStore {
  const own = new Set<string>();
  const foreign = new Map<string, RecordedForeignCertificate>();
  return {
    async loadOwnSpkis() {
      return new Set(own);
    },
    async recordOwn(certs) {
      for (const c of certs) own.add(c.spkiSha256);
    },
    async loadForeign() {
      return [...foreign.values()];
    },
    async recordForeign(certs, at) {
      const firstSeenAt = at.toISOString();
      for (const c of certs) {
        if (!foreign.has(c.spkiSha256)) foreign.set(c.spkiSha256, { ...c, firstSeenAt });
      }
    },
  };
}

function isNotFoundManagerError(err: unknown): boolean {
  if (!(err instanceof Error) || err.name !== 'ManagerCallError') return false;
  return (err as Error & { status?: unknown }).status === 404;
}

export interface OwnAddressCertManagerOptions {
  manager: OwnAddressManagerPort;
  store?: OwnAddressCertStore;
  clock?: () => Date;
  log?: BoxLinkLogger;
  /** Whether the owner allows web traffic on the own address (default: `() => true`). */
  reachable?: () => boolean;
  /** Whether browsers may open the address now (default: `() => true`). */
  webOpen?: () => boolean;
  /** Disable background timers (useful in tests). */
  timers?: boolean;
}

/**
 * Storage-agnostic own-address certificate & CT manager: polls the manager's own-address state, verifies and loads
 * TLS contexts for the current and leaving hosts, schedules rapid polling during initial issuance and renewal
 * (past two-thirds of certificate lifetime), watches Certificate Transparency for foreign certificates, and reports
 * relay door classes (`accepts()`).
 */
export class OwnAddressCertManager {
  private state: OwnAddressStateResponse | null = null;
  private ct: OwnAddressCtResponse | null = null;
  private readonly served = new Map<string, ServedOwnAddressCert>();
  private lastHosts: string[] | null = null;
  private foreign: RecordedForeignCertificate[] = [];
  private stateTimer: NodeJS.Timeout | null = null;
  private ctTimer: NodeJS.Timeout | null = null;
  private polling: Promise<void> | null = null;
  private lastAccepts = '';
  private lastLabel: string | null = null;
  private lastPollAt = 0;
  private soonUntil = 0;

  private readonly store: OwnAddressCertStore;
  private readonly clock: () => Date;
  private readonly log: BoxLinkLogger;

  /** What the box takes or is called changed (`fresh`: a new label needs a new relay ticket). */
  onChange: ((fresh: boolean) => void) | null = null;
  /** The address became ready, changed, or its hosts moved. */
  onReady: (() => void) | null = null;
  /** A foreign certificate was found in CT. */
  onForeign: ((found: ForeignCertificate[]) => void) | null = null;
  /** The hosts the box answers at changed (between two definite manager answers). */
  onHosts: ((now: readonly string[], before: readonly string[]) => void) | null = null;

  constructor(private readonly options: OwnAddressCertManagerOptions) {
    this.store = options.store ?? createMemoryOwnAddressStore();
    this.clock = options.clock ?? (() => new Date());
    this.log = options.log ?? silentBoxLinkLogger;
  }

  private now(): Date {
    return this.clock();
  }

  async start(): Promise<void> {
    this.soon();
    this.foreign = await this.store.loadForeign();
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

  /** Read the manager quickly for the next minutes while the first certificate is awaited. */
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

  /** One beat of the read timer: notices the leaving host's end, and reads the manager's state when due. */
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

  private waiting(): boolean {
    const host = this.host();
    return Boolean(
      this.state?.enabled && (this.state.label === undefined || !host || !this.served.has(host)),
    );
  }

  /** Reads the manager's state and serves any new certificate. One at a time. */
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
      if (!isNotFoundManagerError(err)) {
        this.log.debug({ err: String(err) }, 'own address: the manager’s state wasn’t read');
        return;
      }
      state = null;
    }
    this.state = state?.enabled ? state : null;
    await this.settle();
  }

  /** Takes a state the manager answered outside the regular read (e.g. a rename). */
  async accept(state: OwnAddressStateResponse): Promise<void> {
    this.state = state.enabled ? state : null;
    this.soon();
    await this.settle();
    this.scheduleTick();
    this.onReady?.();
  }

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
  }

  private async serveCertificate(host: string, leaving: boolean): Promise<void> {
    const fetchCert = this.options.manager.ownAddressCert?.bind(this.options.manager);
    if (!fetchCert) return;
    try {
      const pair = await (leaving ? fetchCert(host) : fetchCert());
      const verified = verifyOwnAddressCert(pair, host);
      await this.store.recordOwn([pair]);
      this.served.set(host, verified);
      this.log.info({ notAfter: pair.notAfter, leaving }, 'own address: serving a new certificate');
      this.onReady?.();
    } catch (err) {
      this.log.warn({ err: String(err), leaving }, 'own address: the certificate wasn’t taken');
    }
  }

  /** Reads what the CT watch found, records ordered certs as own, and keeps any foreign certificates. */
  async readCt(): Promise<void> {
    const read = this.options.manager.ownAddressCt?.bind(this.options.manager);
    const hosts = this.hosts();
    if (!read || !hosts.length) return;
    let ct: OwnAddressCtResponse;
    try {
      ct = await read();
    } catch (err) {
      this.log.debug({ err: String(err) }, 'own address: the certificate watch wasn’t read');
      return;
    }
    this.ct = ct;
    if (ct.ordered.length) await this.store.recordOwn(ct.ordered);
    const own = await this.store.loadOwnSpkis();
    const found = foreignCertificates({ hosts, own, certs: ct.certs, at: this.now().getTime() });
    const known = new Set(this.foreign.map((f) => f.spkiSha256));
    const fresh = found.filter((f) => !known.has(f.spkiSha256));
    if (!fresh.length) return;
    const at = this.now();
    await this.store.recordForeign(fresh, at);
    this.foreign.push(...fresh.map((f) => ({ ...f, firstSeenAt: at.toISOString() })));
    this.log.warn({ count: fresh.length }, 'own address: a certificate this box didn’t ask for');
    this.onForeign?.(fresh);
    this.notifyChanged();
  }

  /** Foreign certificates still valid now, not known zone certs, covering a currently served host. */
  liveForeign(): RecordedForeignCertificate[] {
    const now = this.now().getTime();
    const hosts = this.hosts();
    return this.foreign.filter(
      (f) =>
        Date.parse(f.notAfter) > now &&
        !knownZoneCertificate(f.spkiSha256, now) &&
        (!hosts.length || coversAny(f.names, hosts)),
    );
  }

  get enabled(): boolean {
    return this.state?.enabled === true;
  }

  host(): string | null {
    return this.state?.host ?? null;
  }

  label(): string | null {
    return this.state?.label ?? null;
  }

  leaving(): OwnAddressLeavingHost | null {
    const leaving = this.state?.leaving;
    const host = this.host();
    if (!leaving || !host || leaving.host === host) return null;
    const until = Date.parse(leaving.until);
    if (!Number.isFinite(until) || until <= this.now().getTime()) return null;
    return { label: leaving.label, host: leaving.host, until: new Date(until) };
  }

  hosts(): string[] {
    const host = this.host();
    if (!host) return [];
    const leaving = this.leaving();
    return leaving ? [host, leaving.host] : [host];
  }

  servesHost(host: string): boolean {
    return this.hosts().includes(host);
  }

  contextFor(host: string): SecureContext | null {
    if (!this.servesHost(host)) return null;
    const served = this.served.get(host);
    if (!served) return null;
    // Only inside the certificate's own window: a browser refuses it before its start as much as after its end.
    const now = this.now();
    return served.notBefore <= now && served.notAfter > now ? served.context : null;
  }

  context(): SecureContext | null {
    const host = this.host();
    return host ? this.contextFor(host) : null;
  }

  webHosts(): string[] {
    return this.hosts().filter((h) => this.contextFor(h) !== null);
  }

  checkHosts(): void {
    this.notifyChanged();
    if (!this.state || !this.host()) return;
    const hosts = this.hosts();
    const before = this.lastHosts;
    if (before && before.join(',') === hosts.join(',')) return;
    this.lastHosts = hosts;
    if (before) {
      this.log.info({ hosts: hosts.length }, 'own address: the hosts it answers at changed');
      this.onHosts?.(hosts, before);
      this.onReady?.();
    }
  }

  ready(): boolean {
    return Boolean(this.host() && this.context());
  }

  serving(): boolean {
    return this.ready() && this.accepts().includes('web');
  }

  webOpen(): boolean {
    return this.options.webOpen ? this.options.webOpen() : true;
  }

  accepts(): RelayDoorClass[] {
    if (!this.state?.label) return [];
    const reach = this.options.reachable ? this.options.reachable() : true;
    return this.webHosts().length && reach && this.webOpen() ? ['web', 'acme'] : ['acme'];
  }

  /** Re-evaluates `accepts()` and `label()` (call after toggling `reachable` externally). */
  notifyChanged(): void {
    const accepts = this.accepts().join(',');
    const label = this.label();
    const fresh = label !== this.lastLabel;
    if (accepts === this.lastAccepts && !fresh) return;
    this.lastAccepts = accepts;
    this.lastLabel = label;
    this.onChange?.(fresh);
  }

  summary(): OwnAddressSummary | null {
    const host = this.host();
    if (!this.state || !host) return null;
    const served = this.context() ? (this.served.get(host) ?? null) : null;
    const failure = served ? undefined : summaryFailure(this.state.acme);
    const leaving = this.leaving();
    const reachable = this.options.reachable ? this.options.reachable() : true;
    return {
      host,
      url: `https://${host}/`,
      state: served ? 'ready' : this.state.acme.state === 'failing' ? 'failing' : 'starting',
      reachable,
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
    };
  }

  watch(): OwnAddressCtResponse | null {
    return this.ct;
  }

  servedUntil(): { serial: string; notAfter: Date } | null {
    const host = this.host();
    const served = host ? this.served.get(host) : undefined;
    return served ? { serial: served.serial, notAfter: served.notAfter } : null;
  }

  acme(): OwnAddressStateResponse['acme'] | null {
    return this.state?.acme ?? null;
  }

  alert(): { kind: 'own_address_foreign'; since: string } | undefined {
    const live = this.liveForeign();
    if (!live.length) return undefined;
    const since = live.map((f) => f.firstSeenAt).sort()[0] as string;
    return { kind: 'own_address_foreign', since };
  }
}
