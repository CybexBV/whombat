/**
 * Whombat's Home box coordinator (docs/decisions/home.md):
 * - Off by default: runs zero sockets or timers until a Home box is paired (`home-box-pairing.json`).
 * - Answers `box.status`, `pair.begin`, `pair.prove`, and `unpair` directly. Unpairing first tells the Home box over
 *   the link (it forgets this Whombat too and shows new letters), waiting a few seconds at most.
 * - Forwards every other call over the pinned Noise XX link, checking `owners_only` first.
 * - Emits `homeBox.message` on `burrow:<burrowId>` (and members' `me:<principalId>`) for pairing
 *   and link changes, and on `homebox:<burrowId>` for live Home box updates.
 * - Asks the Home box for screens' widgets (`screenWidget`) as one of Whombat's screens, never as a person, and tells
 *   who listens (`onUnpaired`: the screens) once it is unpaired, so its widgets leave with it.
 */
import { defaultWhombatHome } from '@whombat/agent-runtime/host';
import { topics } from '@whombat/core';
import {
  type Asker,
  type BoxHandle,
  type BoxStatus,
  HOME_API,
  HOME_CALLS,
  HOME_LIVE_TOPIC,
  type HomeAnswer,
  type HomeApiVersion,
  type HomeCall,
  type HomeError,
  HomeWidgetView,
  homeApiAgreement,
  isHomeCallName,
  type PairedBox,
  readCall,
} from '@whombat/home-api';
import { generateIdentity } from '@whombat/secure-channel';
import { eq } from 'drizzle-orm';
import { burrows, principals } from '../db/schema/index';
import type { HomeboxAnswer } from '../desk/widgets/homebox';
import { isMemberSession, type SessionPrincipal } from '../managed/trust';
import { isMemberRow } from '../members/session';
import type { Services } from '../services';
import { buildInfo } from '../version';
import { HomeBoxLink, type HomeBoxLinkState, type HomeLivePayload } from './link';
import { type DiscoveredHomeBox, discoverHomeBoxesViaMdns, type HomeBoxDiscoverer } from './mdns';
import { type PairWithHomeBoxOutcome, type PairWithHomeBoxParams, pairWithHomeBox } from './pair';
import {
  deleteHomeBoxPairing,
  encodeLinkIdentity,
  homeBoxPairingPath,
  type LoadedHomeBoxPairing,
  loadHomeBoxPairing,
  saveHomeBoxPairing,
} from './store';

const DISCOVERY_CACHE_TTL_MS = 60_000;
const POST_PAIR_LINK_WAIT_MS = 2_000;
/** How long unpairing waits for the Home box to hear it; a Home box off the network is forgotten all the same. */
const UNPAIR_TELL_MS = 3_000;
/** How long a screen's widget waits for the Home box: a screen shows what it had meanwhile. */
const SCREEN_ASK_MS = 4_000;
/**
 * Screens ask as one screen that is locked: a Home widget names no person and shows the same locked or not, so one
 * answer serves every screen, and the Home box never takes a screen's ask for more than a locked screen may see.
 */
const SCREEN_ASKER: Asker = { who: 'screen', screen: 'screens', locked: true };

export interface HomeBoxServiceOptions {
  /** Override path to `home-box-pairing.json` (defaults to `$WHOMBAT_HOME/home-box-pairing.json`). */
  readonly pairingFilePath?: string;
  /** Override mDNS discovery (for unit/integration tests). */
  readonly discover?: HomeBoxDiscoverer;
  /** Override pairing transport (for unit tests). */
  readonly pairFn?: (params: PairWithHomeBoxParams) => Promise<PairWithHomeBoxOutcome>;
  /** Tuning overrides for link keepalive/reconnect timers (shortened in tests). */
  readonly link?: {
    readonly connectTimeoutMs?: number;
    readonly handshakeTimeoutMs?: number;
    readonly pingIntervalMs?: number;
    readonly pongTimeoutMs?: number;
    readonly reconnectBaseMs?: number;
    readonly reconnectMaxMs?: number;
    readonly postPairWaitMs?: number;
    readonly unpairTellMs?: number;
  };
}

function answerOk(api: HomeApiVersion, output: unknown): HomeAnswer {
  return { ok: true, api, output };
}

function answerErr(api: HomeApiVersion, error: HomeError): HomeAnswer {
  return { ok: false, api, error };
}

function sanitizeAskerId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  return cleaned.length > 0 ? cleaned : 'whombat';
}

function sanitizeAskerName(raw: string | null | undefined, fallback: string): string {
  const trimmed = (raw ?? '').trim().slice(0, 80);
  return trimmed.length > 0 ? trimmed : fallback;
}

export class HomeBoxService {
  private readonly pairingFilePath: string;
  private readonly discover: HomeBoxDiscoverer;
  private readonly pairFn: (params: PairWithHomeBoxParams) => Promise<PairWithHomeBoxOutcome>;
  private readonly linkOptions: NonNullable<HomeBoxServiceOptions['link']>;

  private pairing: LoadedHomeBoxPairing | null = null;
  private link: HomeBoxLink | null = null;
  private waitingCache: { atMs: number; boxes: Map<BoxHandle, DiscoveredHomeBox> } = {
    atMs: 0,
    boxes: new Map(),
  };
  private pairInFlight = false;
  private closed = false;
  private readonly unpairedListeners = new Set<(by: SessionPrincipal) => Promise<void>>();

  constructor(
    private readonly services: Services,
    options: HomeBoxServiceOptions = {},
  ) {
    const whombatHome = defaultWhombatHome({ WHOMBAT_HOME: services.config.WHOMBAT_HOME });
    this.pairingFilePath = options.pairingFilePath ?? homeBoxPairingPath(whombatHome);
    this.discover = options.discover ?? discoverHomeBoxesViaMdns;
    this.pairFn = options.pairFn ?? pairWithHomeBox;
    this.linkOptions = options.link ?? {};
  }

  /** Loads an existing pairing file if present and starts the link; stays completely idle if unpaired. */
  start(): void {
    if (this.closed) return;
    try {
      const loaded = loadHomeBoxPairing(this.pairingFilePath);
      if (!loaded) return;
      this.pairing = loaded;
      this.startLink(loaded);
    } catch (err) {
      this.services.log.warn({ err: String(err) }, 'home-box: stored pairing file could not be loaded');
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    const active = this.link;
    this.link = null;
    if (active) await active.stop();
  }

  isPaired(): boolean {
    return this.pairing !== null;
  }

  linkState(): HomeBoxLinkState | null {
    return this.link?.status() ?? null;
  }

  /** Calls `listener` with the owner who unpaired, once a Home box is unpaired here; returns what stops it. */
  onUnpaired(listener: (by: SessionPrincipal) => Promise<void>): () => void {
    this.unpairedListeners.add(listener);
    return () => this.unpairedListeners.delete(listener);
  }

  /**
   * What one of a screen's Home widgets shows now (the Home box's `widget` call), checked against the contract; not
   * paired, unreachable or an answer that isn't a widget's view says why instead.
   */
  async screenWidget(
    ref: string,
    lang: HomeCall['lang'],
    deadlineMs = SCREEN_ASK_MS,
  ): Promise<HomeboxAnswer> {
    if (!this.pairing || !this.link) return { ok: false, error: { code: 'not_paired' } };
    const answer = await this.link.ask({
      asker: SCREEN_ASKER,
      minor: HOME_API.minor,
      lang,
      call: 'widget',
      input: { ref },
      deadlineMs,
    });
    if (!answer.ok) return { ok: false, error: answer.error };
    const view = HomeWidgetView.safeParse(answer.output);
    if (view.success) return { ok: true, view: view.data };
    this.services.log.warn({ ref }, 'home-box: a widget’s answer isn’t a widget’s view');
    return { ok: false, error: { code: 'unreachable', since: this.services.clock().toISOString() } };
  }

  /** Handles the single `homeBox.call` session request; Whombat's own asks for a person may wait less (`deadlineMs`). */
  async handleCall(
    principal: SessionPrincipal,
    call: HomeCall,
    options: { deadlineMs?: number } = {},
  ): Promise<HomeAnswer> {
    const versionCheck = homeApiAgreement(call.api, HOME_API);
    if (!versionCheck.ok) {
      return answerErr(HOME_API, {
        code: 'unsupported_version',
        homeBox: HOME_API,
        whoMustUpdate: versionCheck.whoMustUpdate,
      });
    }

    const isOwner = !isMemberSession(principal);
    const asker: Asker = {
      who: 'person',
      person: sanitizeAskerId(principal.account?.id ?? principal.peerId),
      name: sanitizeAskerName(principal.account?.name, isOwner ? 'Owner' : 'Member'),
      role: isOwner ? 'owner' : 'member',
    };

    if (
      call.call === 'box.status' ||
      call.call === 'pair.begin' ||
      call.call === 'pair.prove' ||
      call.call === 'unpair'
    ) {
      if (HOME_CALLS[call.call].owners && !isOwner) {
        return answerErr(HOME_API, { code: 'owners_only' });
      }
      const parsed = readCall(call.call, call.input, call.api.minor, HOME_API.minor);
      if (!parsed.ok) return answerErr(HOME_API, parsed.error);

      switch (call.call) {
        case 'box.status':
          return answerOk(HOME_API, this.buildStatus());
        case 'pair.begin':
          return this.handlePairBegin();
        case 'pair.prove':
          return this.handlePairProve(asker.name, parsed.input as { box: BoxHandle; letters: string });
        case 'unpair':
          return this.handleUnpair(principal, asker, call.lang);
      }
    }

    // Calls answered by the Home box.
    if (!this.pairing || !this.link) {
      return answerErr(HOME_API, { code: 'not_paired' });
    }
    if (isHomeCallName(call.call) && HOME_CALLS[call.call].owners && !isOwner) {
      return answerErr(HOME_API, { code: 'owners_only' });
    }
    if (isHomeCallName(call.call) && HOME_CALLS[call.call].homeAssistant) {
      // Home Assistant forwarding is wired in the Bring in step; fail cleanly when absent.
      return answerErr(HOME_API, { code: 'home_assistant', problem: 'not_connected' });
    }

    return this.link.ask({
      asker,
      minor: call.api.minor,
      lang: call.lang,
      call: call.call,
      input: call.input,
      ...(options.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : {}),
    });
  }

  private buildStatus(): BoxStatus {
    if (!this.pairing) return { paired: false };
    const linkStatus = this.link?.status();
    const record = this.pairing.record;
    const output: PairedBox = {
      paired: true,
      homeBox: {
        key: record.homeBoxKey,
        fingerprint: record.homeBoxFingerprint,
        version: linkStatus?.version ?? record.homeBoxVersion,
        api: linkStatus?.api ?? record.homeBoxApi,
      },
      pairedAt: record.pairedAt,
      pairedBy: record.pairedBy,
      link: {
        state: linkStatus?.state ?? 'unreachable',
        since: linkStatus?.since ?? record.pairedAt,
      },
      mode: 'watching',
    };
    return output;
  }

  private async handlePairBegin(): Promise<HomeAnswer> {
    if (this.pairing) {
      return answerErr(HOME_API, { code: 'already_paired' });
    }
    const found = await this.scanWaitingBoxes();
    return answerOk(HOME_API, {
      waiting: found.map((b) => ({ box: b.box, address: b.address, since: b.since })),
    });
  }

  private async handlePairProve(
    pairedBy: string,
    input: { box: BoxHandle; letters: string },
  ): Promise<HomeAnswer> {
    if (this.pairing) {
      return answerErr(HOME_API, { code: 'already_paired' });
    }
    if (this.pairInFlight) {
      return answerErr(HOME_API, {
        code: 'busy',
        until: new Date(this.services.clock().getTime() + 5_000).toISOString(),
      });
    }
    this.pairInFlight = true;
    try {
      const target = await this.findWaitingBox(input.box);
      if (!target) {
        return answerErr(HOME_API, { code: 'no_box_waiting' });
      }

      const whombatIdentity = await generateIdentity();
      const outcome = await this.pairFn({
        address: target.address,
        port: target.port,
        expectedBoxHandle: input.box,
        letters: input.letters,
        whombatIdentity,
        ownApi: HOME_API,
      });

      if (!outcome.ok) {
        switch (outcome.reason) {
          case 'wrong_letters':
            return answerErr(HOME_API, { code: 'wrong_letters' });
          case 'already_paired':
            return answerErr(HOME_API, { code: 'already_paired' });
          case 'too_many_tries':
            return answerErr(HOME_API, {
              code: 'too_many_tries',
              until: outcome.until ?? this.services.clock().toISOString(),
            });
          case 'unsupported_version':
            return answerErr(HOME_API, {
              code: 'unsupported_version',
              homeBox: outcome.homeBoxApi ?? HOME_API,
              whoMustUpdate: outcome.whoMustUpdate ?? 'home_box',
            });
          default:
            return answerErr(HOME_API, { code: 'no_box_waiting' });
        }
      }

      const pairedAt = this.services.clock().toISOString();
      const loaded = saveHomeBoxPairing(this.pairingFilePath, {
        schemaVersion: 1,
        whombatLinkKeyBase64: encodeLinkIdentity(whombatIdentity),
        homeBoxKey: outcome.homeBoxKey,
        homeBoxFingerprint: outcome.homeBoxFingerprint,
        address: target.address,
        port: target.port,
        homeBoxVersion: outcome.homeBoxVersion,
        homeBoxApi: outcome.homeBoxApi,
        pairedAt,
        pairedBy,
      });

      this.pairing = loaded;
      this.waitingCache = { atMs: 0, boxes: new Map() };
      await this.publishLive(HOME_API, { kind: 'pairing', paired: true });
      const link = this.startLink(loaded);
      await link.waitUntilConnected(this.linkOptions.postPairWaitMs ?? POST_PAIR_LINK_WAIT_MS);
      return answerOk(HOME_API, this.buildStatus());
    } finally {
      this.pairInFlight = false;
    }
  }

  private async handleUnpair(
    principal: SessionPrincipal,
    asker: Asker,
    lang: HomeCall['lang'],
  ): Promise<HomeAnswer> {
    if (!this.pairing) {
      return answerErr(HOME_API, { code: 'not_paired' });
    }
    const active = this.link;
    this.link = null;
    this.pairing = null;
    this.waitingCache = { atMs: 0, boxes: new Map() };
    if (active) {
      // Tell the Home box first, so unpairing here unpairs both: it forgets this Whombat's key and shows new letters.
      // One that is off the network or doesn't answer in time is forgotten here all the same; it is then unpaired on
      // its own screen.
      await active
        .ask({
          asker,
          minor: HOME_API.minor,
          lang,
          call: 'unpair',
          input: {},
          deadlineMs: this.linkOptions.unpairTellMs ?? UNPAIR_TELL_MS,
        })
        .catch(() => null);
      await active.stop();
    }
    deleteHomeBoxPairing(this.pairingFilePath);
    // Purge buffered live Home box frames from the in-memory replay log so unpairing leaves nothing behind.
    const burrowRows = await this.services.db.select({ id: burrows.id }).from(burrows);
    for (const row of burrowRows) {
      this.services.bus.erase({ burrowId: row.id, homebox: true });
    }
    await this.publishLive(HOME_API, { kind: 'pairing', paired: false });
    // What else Whombat showed of the Home box leaves with it (its widgets on the screens); a failure there is logged,
    // the Home box is unpaired all the same.
    for (const listener of this.unpairedListeners)
      await listener(principal).catch((err) =>
        this.services.log.warn(
          { err: String(err) },
          'home-box: what showed the Home box wasn’t all taken away',
        ),
      );
    return answerOk(HOME_API, { unpaired: true as const });
  }

  private async scanWaitingBoxes(): Promise<DiscoveredHomeBox[]> {
    const found = await this.discover({ state: 'waiting', now: this.services.clock });
    const next = new Map<BoxHandle, DiscoveredHomeBox>();
    for (const item of found.slice(0, 8)) next.set(item.box, item);
    this.waitingCache = { atMs: this.services.clock().getTime(), boxes: next };
    return [...next.values()];
  }

  private async findWaitingBox(box: BoxHandle): Promise<DiscoveredHomeBox | null> {
    const nowMs = this.services.clock().getTime();
    if (nowMs - this.waitingCache.atMs <= DISCOVERY_CACHE_TTL_MS) {
      const cached = this.waitingCache.boxes.get(box);
      if (cached) return cached;
    }
    const fresh = await this.scanWaitingBoxes();
    return fresh.find((b) => b.box === box) ?? null;
  }

  private startLink(loaded: LoadedHomeBoxPairing): HomeBoxLink {
    const prev = this.link;
    if (prev) void prev.stop();
    const version = buildInfo().version;

    const link = new HomeBoxLink({
      pairing: loaded,
      whombatVersion: version,
      ownApi: HOME_API,
      clock: this.services.clock,
      connectTimeoutMs: this.linkOptions.connectTimeoutMs,
      handshakeTimeoutMs: this.linkOptions.handshakeTimeoutMs,
      pingIntervalMs: this.linkOptions.pingIntervalMs,
      pongTimeoutMs: this.linkOptions.pongTimeoutMs,
      reconnectBaseMs: this.linkOptions.reconnectBaseMs,
      reconnectMaxMs: this.linkOptions.reconnectMaxMs,
      resolveAddress: async () => {
        const boxes = await this.discover({ state: 'paired', now: this.services.clock });
        const match = boxes.find((b) => b.box === loaded.boxHandle);
        return match ? { address: match.address, port: match.port } : null;
      },
      onAddressConfirmed: (address, port) => {
        if (!this.pairing || this.pairing.record.homeBoxKey !== loaded.record.homeBoxKey) return;
        try {
          this.pairing = saveHomeBoxPairing(this.pairingFilePath, {
            ...this.pairing.record,
            address,
            port,
          });
        } catch (err) {
          this.services.log.warn({ err: String(err) }, 'home-box: could not update confirmed address');
        }
      },
      onStateChange: (state) => {
        if (this.link !== link) return;
        if (
          this.pairing &&
          state.state === 'connected' &&
          (state.version !== this.pairing.record.homeBoxVersion ||
            state.api?.major !== this.pairing.record.homeBoxApi?.major ||
            state.api?.minor !== this.pairing.record.homeBoxApi?.minor)
        ) {
          try {
            this.pairing = saveHomeBoxPairing(this.pairingFilePath, {
              ...this.pairing.record,
              homeBoxVersion: state.version,
              homeBoxApi: state.api,
            });
          } catch (err) {
            this.services.log.warn({ err: String(err) }, 'home-box: could not persist Home box version');
          }
        }
        void this.publishLive(HOME_API, {
          kind: 'link',
          state: state.state,
          since: state.since,
        }).catch((err) =>
          this.services.log.warn({ err: String(err) }, 'home-box: failed to publish link event'),
        );
      },
      onLive: (api, message) => {
        if (this.link !== link) return;
        void this.publishLive(api, message).catch((err) =>
          this.services.log.warn({ err: String(err) }, 'home-box: failed to publish live event'),
        );
      },
      onPeerMismatch: () => {
        this.services.log.warn(
          { box: loaded.boxHandle },
          'home-box: refused connection to a box presenting a different Ed25519 key',
        );
      },
    });
    this.link = link;
    link.start();
    return link;
  }

  private async publishLive(api: HomeApiVersion, message: HomeLivePayload): Promise<void> {
    if (this.closed) return;
    const at = this.services.clock().toISOString();
    const event = { type: 'homeBox.message' as const, api, message };
    const topicKind = Object.hasOwn(HOME_LIVE_TOPIC, message.kind)
      ? HOME_LIVE_TOPIC[message.kind as keyof typeof HOME_LIVE_TOPIC]
      : 'homebox';

    const burrowRows = await this.services.db.select({ id: burrows.id }).from(burrows);
    for (const row of burrowRows) {
      if (topicKind === 'burrow') {
        this.services.bus.publish({
          topic: topics.burrow(row.id),
          event,
          eventId: null,
          at,
          outboxId: null,
        });
        // Members do not subscribe to `burrow:`; deliver pairing/link updates on their `me:` topic too.
        const people = await this.services.db
          .select()
          .from(principals)
          .where(eq(principals.burrowId, row.id));
        for (const p of people) {
          if (p.kind === 'person' && isMemberRow(p)) {
            this.services.bus.publish({
              topic: topics.me(p.id),
              event,
              eventId: null,
              at,
              outboxId: null,
            });
          }
        }
      } else {
        this.services.bus.publish({
          topic: topics.homebox(row.id),
          event,
          eventId: null,
          at,
          outboxId: null,
        });
      }
    }
  }
}
