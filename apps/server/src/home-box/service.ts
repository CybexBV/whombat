/**
 * Whombat's Home API 2 coordinator (docs/decisions/home.md):
 * - Off by default: runs zero sockets or timers when `$WHOMBAT_HOME/home-links/` has no files; deletes any legacy 1.x
 *   `home-box-pairing.json` on startup.
 * - Links under Whombat's own content key (`whombatIdentity`), keeping one mode-0600 `HomeLinkFile` per linked Home
 *   box in `$WHOMBAT_HOME/home-links/<box>.json` (at most `HOME_LINK_FILES_MAX` = 8).
 * - Answers Whombat's own calls on `homeBox.call` at Home API major 2: `boxes`, `boxes.add`, `join.find`, `unlink`,
 *   `tunnel.open`, `tunnel.send`, `tunnel.close`, `backups`, `backups.delete`, `ha.candidates`, `ha.handOver`. Refuses
 *   1.x with `unsupported_version` (`whoMustUpdate: 'whombat'`) and Home-box-only calls with `unknown_call`.
 * - Enforces `whombatOwner` (`not_allowed`, `need: 'owner'`): anyone signed in may call `join.find` and tunnels; only
 *   the Whombat's owner manages its links, kept backups, and Home Assistant candidate checks and token hand-over.
 * - Carries sealed tunnels (`HomeTunnelManager`) unread between the opening session (`homebox:<tunnel>`) and either a
 *   waiting Home box's letters port or a linked Home box over its link.
 * - Publishes link changes (`links`, `link`) only on the owner's `me:<principalId>` topic. Never publishes the Home
 *   box's own live messages to any topic.
 * - Asks a linked Home box for screens' widgets (`screens` job) and assistant reads (`agents` job), and answers the
 *   Home box's `box_ask`s (`time`, `notify`, `backup.*` with `backups` job, `update.*` with `updates` job).
 */
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { defaultWhombatHome } from '@whombat/agent-runtime/host';
import { notificationPreferencesOf, type PushPayload, topics } from '@whombat/core';
import { formatLocaleOf, safeLocaleOrNull } from '@whombat/core/i18n';
import {
  BOX_ASKS,
  type BoxAskName,
  type BoxHandle,
  type ControlInput,
  ControlOutput,
  HOME_API,
  HOME_BOX_PORTS,
  HOME_CALLS,
  HOME_LINK_FILES_MAX,
  HOME_RULES_MINOR,
  type HomeAnswer,
  type HomeApiVersion,
  type HomeCall,
  type HomeCallName,
  type HomeError,
  type HomeLinkFile,
  type HomeLinkReach,
  type HomeRole,
  HomeWidgetView,
  homeApiAgreement,
  type Lang,
  type LinkAsker,
  type LinkJob,
  type LinkRefused,
  linkedBoxOf,
  type PeerIdString,
  parseHomeWidgetRef,
  readCall,
  SceneApplyOutput,
  type TunnelClosedWhy,
  type TunnelId,
} from '@whombat/home-api/v2';
import { type ByteStream, fingerprint, type Identity } from '@whombat/secure-channel';
import { and, eq } from 'drizzle-orm';
import { accounts, burrows, principals } from '../db/schema/index';
import type {
  HomeboxAnswer,
  HomeboxControlAnswer,
  HomeboxSceneAnswer,
  ScreenHomeboxAsker,
} from '../desk/widgets/homebox';
import { GENERIC_PUSH_TITLE, genericPushText, previewBody, previewTitle } from '../domain/push-preview';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import type { BackupPort } from '../managed/backup-port';
import { isMemberSession, type SessionPrincipal } from '../managed/trust';
import { isMemberRow } from '../members/session';
import { devicesForPrincipal } from '../push/devices';
import type { ControlPushOptions } from '../push/sender';
import type { Services } from '../services';
import { buildInfo } from '../version';
import { HOME_BACKUP_MAX_BYTES, HomeBackupError, HomeBackupShelf, homeBackupPlaceOf } from './backups';
import { type HaHandoverOptions, handOverHomeAssistant, listHaCandidates } from './ha-handover';
import {
  type BoxAnswerResult,
  type BoxAskBytes,
  HomeBoxLink,
  type HomeBoxLinkState,
  type HomeLivePayload,
  type LinkWelcomeInfo,
} from './link';
import { type DiscoveredHomeBox, discoverHomeBoxesViaMdns, type HomeBoxDiscoverer } from './mdns';
import {
  boxHandleFromFingerprint,
  deleteHomeLinkFile,
  deleteLegacyHomeBoxPairing,
  homeLinksDir,
  loadAllHomeLinkFiles,
  saveHomeLinkFile,
} from './store';
import { HomeTunnelManager } from './tunnels';
import { HomeReleases, HomeUpdateError } from './updates';

const DISCOVERY_CACHE_TTL_MS = 60_000;
/** How long `boxes.add` waits for the Home box's `welcome` or `refused` on the new link. */
const ADD_LINK_WAIT_MS = 10_000;
/** How long `unlink` waits to send `unlinked: left` before stopping the link anyway. */
const UNLINK_TELL_MS = 2_000;
/** How long a screen's widget ask waits for the Home box. */
const SCREEN_ASK_MS = 4_000;
/** How long a screen's control ask waits for the Home box (includes device confirmation wait). */
const SCREEN_CONTROL_MS = 8_000;

function screenLinkAsker(asker: ScreenHomeboxAsker): LinkAsker {
  const name = asker.name?.trim().slice(0, 80);
  const shows = asker.shows?.filter((ref) => parseHomeWidgetRef(ref) !== null).slice(0, 64);
  return {
    who: 'screen',
    screen: asker.screen,
    locked: asker.locked,
    ...(name ? { name } : {}),
    ...(shows !== undefined ? { shows } : {}),
  };
}

export interface HomeBoxServiceOptions {
  /** Override folder holding `<box>.json` link files (defaults to `$WHOMBAT_HOME/home-links`). */
  readonly linksDir?: string;
  /** Whombat's own Ed25519 content identity (the key its apps' sessions show). */
  readonly whombatIdentity?: Identity;
  /** Override mDNS discovery (for unit/integration tests). */
  readonly discover?: HomeBoxDiscoverer;
  /** Optional connector for reaching a Home box through its own Link (own-address door or relay). */
  readonly connectOwnLink?: (
    box: PeerIdString,
    reach: Extract<HomeLinkReach, { route: 'own_link' }>,
  ) => Promise<ByteStream>;
  /** Tuning overrides for link and tunnel timers (shortened in tests). */
  readonly link?: {
    readonly connectTimeoutMs?: number;
    readonly handshakeTimeoutMs?: number;
    readonly pingIntervalMs?: number;
    readonly pongTimeoutMs?: number;
    readonly reconnectBaseMs?: number;
    readonly reconnectMaxMs?: number;
    readonly addWaitMs?: number;
    readonly unlinkTellMs?: number;
    readonly tunnelIdleMs?: number;
  };
  /** The backup service's local API: where the box backs up to, and so where the Home box's backups go. */
  readonly backupPort?: BackupPort;
  /** Overrides (tests): the Home box's backups, Home's release channel, join-waiting notification hook, HA hand-over. */
  readonly backups?: HomeBackupShelf;
  readonly releases?: HomeReleases;
  readonly haHandover?: HaHandoverOptions;
  readonly onJoinWaiting?: (info: {
    readonly box: PeerIdString;
    readonly principal: string;
    readonly join: string;
    readonly name: string;
    readonly until: string;
  }) => Promise<boolean> | boolean;
}

interface ManagedLink {
  file: HomeLinkFile;
  link: HomeBoxLink | null;
}

/** One linked Home box that allows this Whombat's assistant (`agents` job). */
export interface AgentHomeBox {
  readonly box: PeerIdString;
  readonly name: string;
  readonly role: HomeRole;
  readonly api: HomeApiVersion | null;
  readonly connected: boolean;
  readonly rulesSupported: boolean;
}

function answerOk(api: HomeApiVersion, output: unknown): HomeAnswer {
  return { ok: true, api, output };
}

function answerErr(api: HomeApiVersion, error: HomeError): HomeAnswer {
  return { ok: false, api, error };
}

export class HomeBoxService {
  private readonly whombatHome: string;
  private readonly linksDir: string;
  private readonly whombatIdentity: Identity | null;
  private readonly discover: HomeBoxDiscoverer;
  private readonly connectOwnLink?: (
    box: PeerIdString,
    reach: Extract<HomeLinkReach, { route: 'own_link' }>,
  ) => Promise<ByteStream>;
  private readonly linkOptions: NonNullable<HomeBoxServiceOptions['link']>;
  private readonly backups: HomeBackupShelf;
  private readonly releases: HomeReleases;
  private readonly haHandover?: HaHandoverOptions;
  private readonly onJoinWaiting?: HomeBoxServiceOptions['onJoinWaiting'];
  private readonly spoolDir: string;
  private readonly tunnels: HomeTunnelManager;

  private readonly links = new Map<PeerIdString, ManagedLink>();
  private readonly boxLocks = new Map<PeerIdString, Promise<void>>();
  private waitingCache: { atMs: number; boxes: Map<BoxHandle, DiscoveredHomeBox> } = {
    atMs: 0,
    boxes: new Map(),
  };
  private closed = false;
  private readonly screensLostListeners = new Set<(principalId: string) => Promise<void>>();
  private readonly screenLiveListeners = new Set<(box: PeerIdString, message: HomeLivePayload) => void>();

  constructor(
    private readonly services: Services,
    options: HomeBoxServiceOptions = {},
  ) {
    this.whombatHome = defaultWhombatHome({ WHOMBAT_HOME: services.config.WHOMBAT_HOME });
    this.linksDir = options.linksDir ?? homeLinksDir(this.whombatHome);
    this.whombatIdentity = options.whombatIdentity ?? null;
    this.discover = options.discover ?? discoverHomeBoxesViaMdns;
    this.connectOwnLink = options.connectOwnLink;
    this.linkOptions = options.link ?? {};
    this.backups =
      options.backups ??
      new HomeBackupShelf({ place: () => homeBackupPlaceOf(options.backupPort), clock: services.clock });
    this.releases =
      options.releases ??
      new HomeReleases({
        baseUrl: services.config.WHOMBAT_HOME_RELEASES_URL,
        policy: { allowPrivate: services.config.WHOMBAT_OUTBOUND_ALLOW_PRIVATE === true },
      });
    this.haHandover = options.haHandover;
    this.onJoinWaiting = options.onJoinWaiting;
    this.spoolDir = join(this.whombatHome, 'home-box-spool');
    this.tunnels = new HomeTunnelManager({
      idleMs: this.linkOptions.tunnelIdleMs,
      connectTimeoutMs: this.linkOptions.connectTimeoutMs,
      emit: (topic, message) => {
        if (this.closed) return;
        this.services.bus.publish({
          topic,
          event: { type: 'homeBox.message', api: HOME_API, message },
          eventId: null,
          at: this.services.clock().toISOString(),
        });
      },
    });
  }

  /** Loads stored Home API 2 link files and starts their links; deletes any legacy 1.x pairing file. */
  start(): void {
    if (this.closed) return;
    rmSync(this.spoolDir, { recursive: true, force: true });
    deleteLegacyHomeBoxPairing(this.whombatHome);

    const files = loadAllHomeLinkFiles(this.linksDir, (name, err) => {
      this.services.log.warn(
        { file: name, err: String(err) },
        'home-box: stored link file could not be loaded',
      );
    });
    const nowMs = this.services.clock().getTime();
    for (const file of files) {
      if (file.link.state === 'waiting_approval' && Date.parse(file.link.until) <= nowMs) {
        deleteHomeLinkFile(this.linksDir, file.box);
        continue;
      }
      if (!this.whombatIdentity || file.whombat !== this.whombatIdentity.peerId) {
        this.services.log.warn(
          { box: file.box },
          'home-box: stored link belongs to a different Whombat key; leaving unreachable',
        );
        this.links.set(file.box, { file, link: null });
        continue;
      }
      const entry: ManagedLink = { file, link: null };
      this.links.set(file.box, entry);
      entry.link = this.createLink(entry);
      entry.link.start();
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.tunnels.closeAll();
    const active = [...this.links.values()];
    this.links.clear();
    await Promise.all(active.map((e) => e.link?.stop()));
  }

  /** Whether this Whombat has any linked Home box that allows the `screens` job. */
  isPaired(): boolean {
    return this.firstScreenLink() !== null;
  }

  /** Snapshot of one linked Home box's live link state (or the first link's when `box` is omitted). */
  linkState(box?: PeerIdString): HomeBoxLinkState | null {
    const entry = box ? this.links.get(box) : this.links.values().next().value;
    return entry?.link?.status() ?? null;
  }

  /** Active tunnel count (diagnostics & tests). */
  activeTunnelCount(): number {
    return this.tunnels.activeCount();
  }

  /** Whether `sessionId` owns the active tunnel `tunnelId` (authorizes `homebox:<tunnel>` subscriptions). */
  ownsTunnel(tunnelId: string, sessionId: string | undefined): boolean {
    return this.tunnels.owns(tunnelId, sessionId);
  }

  /** Closes every tunnel opened by `sessionId` when that Whombat session closes. */
  closeSessionTunnels(sessionId: string): void {
    this.tunnels.closeForSession(sessionId);
  }

  /** Called when this Whombat loses its last link with the `screens` job (unlinked or job turned off). */
  onScreensLost(listener: (principalId: string) => Promise<void>): () => void {
    this.screensLostListeners.add(listener);
    return () => this.screensLostListeners.delete(listener);
  }

  /** Called when a linked Home box with the `screens` job sends a `live` frame over the link (never on a topic). */
  onScreenLive(listener: (box: PeerIdString, message: HomeLivePayload) => void): () => void {
    this.screenLiveListeners.add(listener);
    return () => this.screenLiveListeners.delete(listener);
  }

  /**
   * What one of a screen's Home widgets shows now (the Home box's `widget` call, with `screens` job), asked with that
   * screen's real id and lock state, checked against the contract; no screens-enabled link, unreachable, or an invalid
   * answer says why instead.
   */
  async screenWidget(
    ref: string,
    lang: Lang,
    asker: ScreenHomeboxAsker,
    deadlineMs = SCREEN_ASK_MS,
  ): Promise<HomeboxAnswer> {
    const entry = this.firstScreenLink();
    if (!entry?.link) return { ok: false, error: { code: 'not_linked' } };
    const answer = await entry.link.ask({
      asker: screenLinkAsker(asker),
      minor: HOME_API.minor,
      lang,
      call: 'widget',
      input: { ref },
      deadlineMs,
    });
    if (!answer.ok) return { ok: false, error: answer.error };
    const view = HomeWidgetView.safeParse(answer.output);
    if (view.success) return { ok: true, view: view.data, minor: Math.min(answer.api.minor, HOME_API.minor) };
    this.services.log.warn({ ref }, 'home-box: a widget’s answer isn’t a widget’s view');
    return { ok: false, error: { code: 'unreachable', since: this.services.clock().toISOString() } };
  }

  /**
   * Sends one device control from a screen (the Home box's `control` call, with `screens` job), carrying that screen's
   * real id, name, lock state and the Home widgets its dashboard shows so the Home box enforces scope and door unlock.
   */
  async screenControl(
    input: ControlInput,
    lang: Lang,
    asker: ScreenHomeboxAsker,
    deadlineMs = SCREEN_CONTROL_MS,
  ): Promise<HomeboxControlAnswer> {
    const entry = this.firstScreenLink();
    if (!entry?.link) return { ok: false, error: { code: 'not_linked' } };
    const answer = await entry.link.ask({
      asker: screenLinkAsker({ ...asker, shows: asker.shows ?? [] }),
      minor: HOME_API.minor,
      lang,
      call: 'control',
      input,
      deadlineMs,
    });
    if (!answer.ok) return { ok: false, error: answer.error };
    const parsed = ControlOutput.safeParse(answer.output);
    if (parsed.success) return { ok: true, result: parsed.data };
    this.services.log.warn(
      { device: input.device, control: input.control },
      'home-box: a control’s answer isn’t a control’s output',
    );
    return { ok: false, error: { code: 'unreachable', since: this.services.clock().toISOString() } };
  }

  /**
   * Applies a scene pressed on a screen (the Home box's `scenes.apply`, with `screens` job, from Home API 2.1), carrying
   * that screen's real id, name, lock state and the Home widgets its dashboard shows, so the Home box applies only the
   * scenes of a room whose Room widget the screen shows.
   */
  async screenScene(
    input: { scene: string; request: string },
    lang: Lang,
    asker: ScreenHomeboxAsker,
    deadlineMs = SCREEN_CONTROL_MS,
  ): Promise<HomeboxSceneAnswer> {
    const entry = this.firstScreenLink();
    if (!entry?.link) return { ok: false, error: { code: 'not_linked' } };
    const answer = await entry.link.ask({
      asker: screenLinkAsker({ ...asker, shows: asker.shows ?? [] }),
      minor: HOME_API.minor,
      lang,
      call: 'scenes.apply',
      input,
      deadlineMs,
    });
    if (!answer.ok) return { ok: false, error: answer.error };
    const parsed = SceneApplyOutput.safeParse(answer.output);
    if (parsed.success) return { ok: true, result: parsed.data };
    this.services.log.warn({ scene: input.scene }, 'home-box: a scene’s answer isn’t a scene’s output');
    return { ok: false, error: { code: 'unreachable', since: this.services.clock().toISOString() } };
  }

  /** The Home API minor the screens' Home box speaks with this Whombat; null before it said (Scenes need 2.1). */
  screenMinor(): number | null {
    const api = this.firstScreenLink()?.link?.status().api;
    return api?.major === HOME_API.major ? Math.min(api.minor, HOME_API.minor) : null;
  }

  /** Whether this Whombat has any linked Home box that allows the `agents` job. */
  hasAgentLink(): boolean {
    return this.firstAgentLink() !== null;
  }

  /** Linked Home boxes that allow this Whombat's assistant (`agents` job), connected ones first. */
  agentBoxes(): AgentHomeBox[] {
    const out: AgentHomeBox[] = [];
    for (const entry of this.links.values()) {
      if (entry.file.link.state !== 'linked' || !entry.file.link.jobs.includes('agents') || !entry.link) {
        continue;
      }
      const status = entry.link.status();
      const api = status.api ?? entry.file.api;
      out.push({
        box: entry.file.box,
        name: entry.file.link.name,
        role: entry.file.link.you.role,
        api,
        connected: entry.link.isConnected(),
        rulesSupported: api !== null && api.major === HOME_API.major && api.minor >= HOME_RULES_MINOR,
      });
    }
    return out.sort((a, b) => Number(b.connected) - Number(a.connected));
  }

  /** Asks a linked Home box with the `agents` job on behalf of the Whombat's assistant (reads and drafts only). */
  async agentAsk(
    call: HomeCallName,
    input: unknown,
    lang: Lang,
    options: { readonly box?: PeerIdString; readonly deadlineMs?: number } = {},
  ): Promise<HomeAnswer> {
    if (!HOME_CALLS[call].agents) {
      return answerErr(HOME_API, { code: 'not_allowed', need: HOME_CALLS[call].need ?? 'owner' });
    }
    const entry = options.box ? this.links.get(options.box) : this.firstAgentLink();
    if (!entry?.link || entry.file.link.state !== 'linked') {
      return answerErr(HOME_API, { code: 'not_linked' });
    }
    return entry.link.ask({
      asker: { who: 'agent' },
      minor: HOME_API.minor,
      lang,
      call,
      input,
      deadlineMs: options.deadlineMs,
    });
  }

  /** Handles the single `homeBox.call` session request at Home API 2. */
  async handleCall(
    principal: SessionPrincipal,
    call: HomeCall,
    options: { readonly sessionId?: string | null; readonly deadlineMs?: number } = {},
  ): Promise<HomeAnswer> {
    const versionCheck = homeApiAgreement(call.api, HOME_API);
    if (!versionCheck.ok) {
      return answerErr(HOME_API, {
        code: 'unsupported_version',
        homeBox: HOME_API,
        whoMustUpdate: versionCheck.whoMustUpdate,
      });
    }

    const parsed = readCall('whombat', call.call, call.input, call.api.minor, HOME_API.minor);
    if (!parsed.ok) {
      return answerErr(HOME_API, parsed.error);
    }

    const isOwner = !isMemberSession(principal) && !principal.assistant && Boolean(principal.account);
    if (HOME_CALLS[parsed.call].whombatOwner && !isOwner) {
      return answerErr(HOME_API, { code: 'not_allowed', need: 'owner' });
    }

    switch (parsed.call) {
      case 'boxes':
        return this.handleBoxes();
      case 'join.find':
        return this.handleJoinFind();
      case 'boxes.add':
        return this.handleBoxesAdd(
          principal,
          parsed.input as {
            box: PeerIdString;
            via: { route: 'home_network'; handle: BoxHandle } | { route: 'own_link'; host?: string };
          },
        );
      case 'unlink':
        return this.handleUnlink((parsed.input as { box: PeerIdString }).box);
      case 'tunnel.open':
        return this.handleTunnelOpen(
          options.sessionId ?? null,
          parsed.input as { to: 'letters'; box: BoxHandle } | { to: 'home_box'; box: PeerIdString },
        );
      case 'tunnel.send':
        return this.handleTunnelSend(
          options.sessionId ?? null,
          parsed.input as { tunnel: TunnelId; seq: number; data: string },
        );
      case 'tunnel.close':
        return this.handleTunnelClose(
          options.sessionId ?? null,
          (parsed.input as { tunnel: TunnelId }).tunnel,
        );
      case 'backups':
        return this.listBackups((parsed.input as { box: PeerIdString }).box);
      case 'backups.delete': {
        const { box, name } = parsed.input as { box: PeerIdString; name: string };
        return this.deleteBackup(box, name);
      }
      case 'ha.candidates':
        return this.handleHaCandidates();
      case 'ha.handOver': {
        const { connection, box } = parsed.input as { connection: string; box: PeerIdString };
        return this.handleHaHandOver(connection, box);
      }
      default:
        return answerErr(HOME_API, { code: 'unknown_call', call: call.call.slice(0, 64) });
    }
  }

  /* Whombat's own calls ---------------------------------------------------------------------------------------- */

  private handleBoxes(): HomeAnswer {
    const boxes = [...this.links.values()].map((entry) => {
      const st = entry.link?.status() ?? null;
      return linkedBoxOf(entry.file, st ? { state: st.state, since: st.since } : null);
    });
    return answerOk(HOME_API, { boxes });
  }

  private async handleHaCandidates(): Promise<HomeAnswer> {
    const out = await listHaCandidates(this.services, this.haHandover);
    return answerOk(HOME_API, out);
  }

  private async handleHaHandOver(connection: string, box: PeerIdString): Promise<HomeAnswer> {
    const entry = this.links.get(box);
    if (entry?.file.link.state !== 'linked') {
      return answerErr(HOME_API, { code: 'not_linked' });
    }
    const role = entry.file.link.you.role;
    if (role !== 'owner' && role !== 'admin') {
      return answerErr(HOME_API, { code: 'not_allowed', need: 'admin' });
    }
    const res = await handOverHomeAssistant(
      this.services,
      connection,
      box,
      entry.file.link.name,
      this.haHandover,
    );
    return res.ok ? answerOk(HOME_API, res.output) : answerErr(HOME_API, res.error);
  }

  private async handleJoinFind(): Promise<HomeAnswer> {
    const found = await this.scanWaitingBoxes();
    return answerOk(HOME_API, {
      waiting: found.map((b) => ({
        box: b.box,
        address: b.address,
        since: b.since,
        claimed: b.claimed,
      })),
    });
  }

  /** Serializes link mutations (`boxes.add`, `unlink`) per Home box so concurrent calls never leak a probe link. */
  private async withBoxLock<T>(box: PeerIdString, fn: () => Promise<T>): Promise<T> {
    const prev = this.boxLocks.get(box) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => current);
    this.boxLocks.set(box, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.boxLocks.get(box) === tail) {
        this.boxLocks.delete(box);
      }
    }
  }

  private handleBoxesAdd(
    principal: SessionPrincipal,
    input: {
      box: PeerIdString;
      via: { route: 'home_network'; handle: BoxHandle } | { route: 'own_link'; host?: string };
    },
  ): Promise<HomeAnswer> {
    return this.withBoxLock(input.box, () => this.handleBoxesAddLocked(principal, input));
  }

  private async handleBoxesAddLocked(
    principal: SessionPrincipal,
    input: {
      box: PeerIdString;
      via: { route: 'home_network'; handle: BoxHandle } | { route: 'own_link'; host?: string };
    },
  ): Promise<HomeAnswer> {
    if (!this.whombatIdentity) {
      return answerErr(HOME_API, { code: 'unreachable', since: this.services.clock().toISOString() });
    }
    const existing = this.links.get(input.box);
    if (!existing && this.links.size >= HOME_LINK_FILES_MAX) {
      return answerErr(HOME_API, { code: 'full', what: 'boxes' });
    }

    let reach: HomeLinkReach;
    if (input.via.route === 'home_network') {
      const target = await this.findWaitingBox(input.via.handle);
      if (!target) {
        return answerErr(HOME_API, { code: 'no_box_waiting' });
      }
      reach = {
        route: 'home_network',
        handle: input.via.handle,
        address: target.address,
        port: target.linkPort ?? HOME_BOX_PORTS.link,
      };
    } else {
      reach = { route: 'own_link', ...(input.via.host ? { host: input.via.host } : {}) };
    }

    const ownerPrincipal = await this.resolveOwnerPrincipalId(principal);
    const boxFingerprint = fingerprint(input.box);
    const since = existing?.file.since ?? this.services.clock().toISOString();

    if (existing?.link) {
      await existing.link.stop();
      existing.link = null;
    }

    // Start the link and wait for the Home box's first answer before writing any file.
    let committed: ManagedLink | null = null;
    const probe = this.createProbeLink(input.box, reach, {
      onAfterCommitted: () => (committed && this.links.get(input.box) === committed ? committed : null),
    });
    probe.start();
    const first = await probe.waitForFirstOutcome(this.linkOptions.addWaitMs ?? ADD_LINK_WAIT_MS);

    if (first.kind === 'welcome') {
      const file = saveHomeLinkFile(this.linksDir, {
        v: 1,
        box: input.box,
        fingerprint: boxFingerprint,
        reach,
        whombat: this.whombatIdentity.peerId,
        principal: ownerPrincipal,
        link: {
          state: 'linked',
          name: first.info.name,
          you: first.info.you,
          jobs: [...first.info.jobs],
        },
        version: first.info.version,
        api: first.info.api,
        since,
        seen: first.info.since,
      });
      committed = { file, link: probe };
      this.links.set(input.box, committed);
      this.publishMe(file.principal, { kind: 'links' });
      this.publishMe(file.principal, {
        kind: 'link',
        box: file.box,
        state: 'connected',
        since: first.info.since,
      });
      return answerOk(HOME_API, linkedBoxOf(file, { state: 'connected', since: first.info.since }));
    }

    if (first.kind === 'refused' && first.refused.reason === 'waiting_approval') {
      const file = saveHomeLinkFile(this.linksDir, {
        v: 1,
        box: input.box,
        fingerprint: boxFingerprint,
        reach,
        whombat: this.whombatIdentity.peerId,
        principal: ownerPrincipal,
        link: { state: 'waiting_approval', until: first.refused.until },
        version: null,
        api: null,
        since,
        seen: null,
      });
      committed = { file, link: probe };
      this.links.set(input.box, committed);
      this.publishMe(file.principal, { kind: 'links' });
      return answerOk(HOME_API, linkedBoxOf(file, null));
    }

    // Any other refusal or unreachable writes nothing; stop the probe and restore previous link if any.
    await probe.stop();
    if (existing && this.whombatIdentity && existing.file.whombat === this.whombatIdentity.peerId) {
      existing.link = this.createLink(existing);
      existing.link.start();
    }

    if (first.kind === 'refused') {
      return answerErr(HOME_API, errorFromLinkRefusal(first.refused));
    }
    return answerErr(HOME_API, { code: 'unreachable', since: first.since });
  }

  private handleUnlink(box: PeerIdString): Promise<HomeAnswer> {
    return this.withBoxLock(box, () => this.handleUnlinkLocked(box));
  }

  private async handleUnlinkLocked(box: PeerIdString): Promise<HomeAnswer> {
    const entry = this.links.get(box);
    if (!entry) {
      return answerErr(HOME_API, { code: 'not_linked' });
    }
    const hadScreens = entry.file.link.state === 'linked' && entry.file.link.jobs.includes('screens');
    this.links.delete(box);
    this.tunnels.closeForBox(box, 'removed');
    if (entry.link) {
      await entry.link.sendUnlinkedAndStop(this.linkOptions.unlinkTellMs ?? UNLINK_TELL_MS);
    }
    deleteHomeLinkFile(this.linksDir, box);
    this.publishMe(entry.file.principal, { kind: 'links' });
    if (hadScreens && !this.hasScreenLink()) {
      await this.notifyScreensLost(entry.file.principal);
    }
    return answerOk(HOME_API, { unlinked: true as const });
  }

  private async handleTunnelOpen(
    sessionId: string | null,
    input: { to: 'letters'; box: BoxHandle } | { to: 'home_box'; box: PeerIdString },
  ): Promise<HomeAnswer> {
    if (!sessionId) {
      return answerErr(HOME_API, { code: 'tunnel', problem: 'closed' });
    }
    if (input.to === 'letters') {
      const target = await this.findWaitingBox(input.box);
      if (!target) {
        return answerErr(HOME_API, { code: 'no_box_waiting' });
      }
      const opened = await this.tunnels.openLetters(
        sessionId,
        { address: target.address, port: target.port },
        this.services.clock().toISOString(),
      );
      if (!opened.ok) return answerErr(HOME_API, opened.error);
      return answerOk(HOME_API, { tunnel: opened.tunnel, route: 'whombat' as const });
    }
    const entry = this.links.get(input.box);
    if (!entry?.link || entry.file.link.state !== 'linked') {
      return answerErr(HOME_API, { code: 'not_linked' });
    }
    const opened = await this.tunnels.openHomeBox(sessionId, entry.link);
    if (!opened.ok) return answerErr(HOME_API, opened.error);
    return answerOk(HOME_API, { tunnel: opened.tunnel, route: 'whombat' as const });
  }

  private async handleTunnelSend(
    sessionId: string | null,
    input: { tunnel: TunnelId; seq: number; data: string },
  ): Promise<HomeAnswer> {
    if (!sessionId) {
      return answerErr(HOME_API, { code: 'not_found', what: 'tunnel' });
    }
    const res = await this.tunnels.send(sessionId, input.tunnel, input.seq, input.data);
    if (!res.ok) return answerErr(HOME_API, res.error);
    return answerOk(HOME_API, { sent: true as const });
  }

  private handleTunnelClose(sessionId: string | null, tunnel: TunnelId): HomeAnswer {
    if (!sessionId) {
      return answerErr(HOME_API, { code: 'not_found', what: 'tunnel' });
    }
    const res = this.tunnels.close(sessionId, tunnel);
    if (!res.ok) return answerErr(HOME_API, res.error);
    return answerOk(HOME_API, { closed: true as const });
  }

  /* Backups (per Home box, kept after unlinking) --------------------------------------------------------------- */

  private async listBackups(box: PeerIdString): Promise<HomeAnswer> {
    try {
      const listed = await this.backups.list(box);
      return answerOk(HOME_API, {
        backups: (listed ?? []).map((b) => ({ name: b.name, bytes: b.bytes, at: b.at })),
        place: listed !== null,
      });
    } catch {
      return answerErr(HOME_API, { code: 'unreachable', since: this.services.clock().toISOString() });
    }
  }

  private async deleteBackup(box: PeerIdString, name: string): Promise<HomeAnswer> {
    try {
      if (!(await this.backups.delete(name, box))) {
        return answerErr(HOME_API, { code: 'not_found', what: 'backup' });
      }
      return answerOk(HOME_API, { deleted: true as const });
    } catch (err) {
      if (err instanceof HomeBackupError && err.code === 'no_backup_place') {
        return answerErr(HOME_API, { code: 'not_found', what: 'backup' });
      }
      return answerErr(HOME_API, { code: 'unreachable', since: this.services.clock().toISOString() });
    }
  }

  /* Box asks from a linked Home box ---------------------------------------------------------------------------- */

  private async answerBoxAsk(
    box: PeerIdString,
    principalId: string,
    ask: BoxAskName,
    input: unknown,
    bytes: BoxAskBytes,
  ): Promise<BoxAnswerResult> {
    const raw = input ?? {};
    try {
      switch (ask) {
        case 'time': {
          if (!BOX_ASKS.time.input.safeParse(raw).success) {
            return { ok: false, error: { code: 'invalid_input' } };
          }
          return { ok: true, output: { now: this.services.clock().toISOString() } };
        }
        case 'notify': {
          const parsed = BOX_ASKS.notify.input.safeParse(raw);
          if (!parsed.success) return { ok: false, error: { code: 'invalid_input' } };
          // Home API 2.4's take-over notice is told with the move's backend; until then nobody is told.
          if (parsed.data.what !== 'join_waiting') return { ok: true, output: { told: false } };
          const told = await this.handleJoinWaitingNotify({
            box,
            principal: principalId,
            join: parsed.data.join,
            name: parsed.data.name,
            until: parsed.data.until,
          });
          return { ok: true, output: { told } };
        }
        case 'backup.put': {
          const parsed = BOX_ASKS['backup.put'].input.safeParse(raw);
          if (!parsed.success) return { ok: false, error: { code: 'invalid_input' } };
          return { ok: true, output: await this.putBackup(box, parsed.data, bytes) };
        }
        case 'backup.list': {
          if (!BOX_ASKS['backup.list'].input.safeParse(raw).success) {
            return { ok: false, error: { code: 'invalid_input' } };
          }
          const listed = await this.backups.list(box);
          if (!listed) return { ok: false, error: { code: 'no_backup_place' } };
          return {
            ok: true,
            output: { backups: listed.map((b) => ({ name: b.name, bytes: b.bytes, at: b.at })) },
          };
        }
        case 'backup.get': {
          const parsed = BOX_ASKS['backup.get'].input.safeParse(raw);
          if (!parsed.success) return { ok: false, error: { code: 'invalid_input' } };
          const found = await this.backups.get(parsed.data.name, box);
          if (!found) return { ok: false, error: { code: 'not_found' } };
          const sent = await bytes.send(found.body);
          if (sent.bytes !== found.entry.bytes || sent.sha256 !== found.entry.sha256) {
            return { ok: false, error: { code: 'offline' } };
          }
          return { ok: true, output: { name: parsed.data.name, bytes: sent.bytes, sha256: sent.sha256 } };
        }
        case 'update.check': {
          const parsed = BOX_ASKS['update.check'].input.safeParse(raw);
          if (!parsed.success) return { ok: false, error: { code: 'invalid_input' } };
          return { ok: true, output: await this.releases.check(parsed.data.channel, parsed.data.current) };
        }
        case 'update.signed': {
          const parsed = BOX_ASKS['update.signed'].input.safeParse(raw);
          if (!parsed.success) return { ok: false, error: { code: 'invalid_input' } };
          return { ok: true, output: await this.releases.signed(parsed.data.channel, parsed.data.version) };
        }
        case 'update.get': {
          const parsed = BOX_ASKS['update.get'].input.safeParse(raw);
          if (!parsed.success) return { ok: false, error: { code: 'invalid_input' } };
          const { file, body } = await this.releases.file(parsed.data.channel, parsed.data.version);
          const sent = await bytes.send(body);
          if (sent.bytes !== file.bytes || sent.sha256 !== file.sha256) {
            return { ok: false, error: { code: 'offline' } };
          }
          return {
            ok: true,
            output: { version: parsed.data.version, bytes: sent.bytes, sha256: sent.sha256 },
          };
        }
      }
    } catch (err) {
      if (err instanceof HomeBackupError || err instanceof HomeUpdateError || err instanceof BoxAskRefused) {
        return { ok: false, error: { code: err.code } };
      }
      this.services.log.warn({ ask, err: String(err) }, 'home-box: a box ask failed');
      return { ok: false, error: { code: 'offline' } };
    }
    return { ok: false, error: { code: 'invalid_input' } };
  }

  private async handleJoinWaitingNotify(info: {
    readonly box: PeerIdString;
    readonly principal: string;
    readonly join: string;
    readonly name: string;
    readonly until: string;
  }): Promise<boolean> {
    if (this.onJoinWaiting) {
      return Boolean(await this.onJoinWaiting(info));
    }
    const push = this.services.push;
    if (!push) return false;
    try {
      const [row] = await this.services.db
        .select({
          burrowSlug: burrows.slug,
          preferences: accounts.preferences,
        })
        .from(principals)
        .innerJoin(burrows, eq(burrows.id, principals.burrowId))
        .leftJoin(accounts, eq(accounts.id, principals.accountId))
        .where(eq(principals.id, info.principal))
        .limit(1);
      if (!row) return false;

      const prefLocale = safeLocaleOrNull((row.preferences as { locale?: unknown } | null)?.locale);
      const locale = prefLocale ? formatLocaleOf(prefLocale) : await burrowLocale(this.services);
      const previewsOff = Boolean(
        row.preferences && notificationPreferencesOf(row.preferences).previews === false,
      );
      const preview = previewsOff
        ? null
        : {
            title: previewTitle(tServer(locale, 'managed.homeBox.joinWaiting.title')),
            body: previewBody(tServer(locale, 'managed.homeBox.joinWaiting.body', { name: info.name })),
          };
      const payload: PushPayload = {
        burrow: row.burrowSlug,
        notificationId: null,
        kind: 'needs_you',
        title: preview?.title ?? GENERIC_PUSH_TITLE,
        body: preview?.body ?? genericPushText('needs_you', locale),
        path: '/home',
        ...(preview ? {} : { preview: false }),
      };
      const options: ControlPushOptions = {
        group: `home-join:${info.join}`,
        ...(preview ? { preview } : {}),
      };

      let sent = false;
      if (push.control) {
        await push.control([info.principal], payload, options);
        sent = true;
      }
      const devices = await devicesForPrincipal(this.services.db, info.principal);
      if (devices.length) {
        await push.sendAll(devices, payload);
        sent = true;
      }
      return sent;
    } catch {
      return false;
    }
  }

  private async putBackup(
    box: PeerIdString,
    want: { name: string; bytes: number; sha256: string },
    bytes: BoxAskBytes,
  ): Promise<{ kept: true; at: string }> {
    if (want.bytes > HOME_BACKUP_MAX_BYTES) throw new HomeBackupError('too_big', 'That backup is too big.');
    if (!(await this.backups.hasPlace())) throw new HomeBackupError('no_backup_place', 'No backup place.');
    if (!bytes.incoming) throw new HomeBackupError('offline', 'The backup’s bytes didn’t come.');
    mkdirSync(this.spoolDir, { recursive: true, mode: 0o700 });
    const file = join(
      this.spoolDir,
      `${createHash('sha256').update(`${box}:${want.name}`).digest('hex').slice(0, 16)}-${Date.now()}`,
    );
    try {
      const hash = createHash('sha256');
      let got = 0;
      const out = createWriteStream(file, { mode: 0o600 });
      const closed = new Promise<void>((resolve, reject) => {
        out.once('close', resolve);
        out.once('error', reject);
      });
      try {
        for await (const piece of bytes.incoming) {
          got += piece.byteLength;
          if (got > want.bytes) throw new BoxAskRefused('invalid_input');
          hash.update(piece);
          if (!out.write(piece)) await new Promise<void>((resolve) => out.once('drain', resolve));
        }
      } finally {
        out.end();
        await closed;
      }
      if (got !== want.bytes || hash.digest('hex') !== want.sha256) throw new BoxAskRefused('invalid_input');
      const { at } = await this.backups.put(want.name, file, want.bytes, want.sha256, box);
      return { kept: true, at };
    } finally {
      rmSync(file, { force: true });
    }
  }

  /* Link lifecycle & persistence ------------------------------------------------------------------------------- */

  private createLink(entry: ManagedLink): HomeBoxLink {
    return this.createProbeLink(entry.file.box, entry.file.reach, {
      initialVersion: entry.file.version,
      initialApi: entry.file.api,
      initialJobs: entry.file.link.state === 'linked' ? entry.file.link.jobs : [],
      initialSeen: entry.file.seen ?? entry.file.since,
      waitingUntil: entry.file.link.state === 'waiting_approval' ? entry.file.link.until : null,
      onAfterCommitted: () => (this.links.get(entry.file.box) === entry ? entry : null),
    });
  }

  private createProbeLink(
    box: PeerIdString,
    reach: HomeLinkReach,
    extra: {
      readonly initialVersion?: string | null;
      readonly initialApi?: HomeApiVersion | null;
      readonly initialJobs?: readonly LinkJob[];
      readonly initialSeen?: string | null;
      readonly waitingUntil?: string | null;
      readonly onAfterCommitted: () => ManagedLink | null;
    },
  ): HomeBoxLink {
    const whombatIdentity = this.whombatIdentity as Identity;
    const handle = reach.route === 'home_network' ? reach.handle : boxHandleFromFingerprint(fingerprint(box));
    const version = buildInfo().version;

    return new HomeBoxLink({
      box,
      reach,
      whombatIdentity,
      whombatVersion: version,
      ownApi: HOME_API,
      initialVersion: extra.initialVersion,
      initialApi: extra.initialApi,
      initialJobs: extra.initialJobs,
      initialSeen: extra.initialSeen,
      waitingUntil: extra.waitingUntil,
      clock: this.services.clock,
      connectTimeoutMs: this.linkOptions.connectTimeoutMs,
      handshakeTimeoutMs: this.linkOptions.handshakeTimeoutMs,
      pingIntervalMs: this.linkOptions.pingIntervalMs,
      pongTimeoutMs: this.linkOptions.pongTimeoutMs,
      reconnectBaseMs: this.linkOptions.reconnectBaseMs,
      reconnectMaxMs: this.linkOptions.reconnectMaxMs,
      connectOwnLink: this.connectOwnLink,
      resolveAddress:
        reach.route === 'home_network'
          ? async () => {
              const boxes = await this.discover({ state: 'waiting', now: this.services.clock });
              const match = boxes.find((b) => b.box === handle);
              return match ? { address: match.address, port: match.linkPort ?? HOME_BOX_PORTS.link } : null;
            }
          : undefined,
      onAddressConfirmed: (address, port) => {
        const entry = extra.onAfterCommitted();
        if (entry?.file.reach.route !== 'home_network') return;
        try {
          entry.file = saveHomeLinkFile(this.linksDir, {
            ...entry.file,
            reach: { ...entry.file.reach, address, port },
          });
        } catch (err) {
          this.services.log.warn({ err: String(err) }, 'home-box: could not update confirmed address');
        }
      },
      onWelcome: (info) => {
        const entry = extra.onAfterCommitted();
        if (!entry) return;
        this.handleLinkWelcome(entry, info);
      },
      onRefused: (refused) => {
        const entry = extra.onAfterCommitted();
        if (!entry) return;
        this.handleLinkRefused(entry, refused);
      },
      onWaitingExpired: () => {
        const entry = extra.onAfterCommitted();
        if (!entry) return;
        void this.dropLink(entry, 'removed');
      },
      onJobsChange: (jobs) => {
        const entry = extra.onAfterCommitted();
        if (entry?.file.link.state !== 'linked') return;
        const hadScreens = entry.file.link.jobs.includes('screens');
        try {
          entry.file = saveHomeLinkFile(this.linksDir, {
            ...entry.file,
            link: { ...entry.file.link, jobs: [...jobs] },
          });
        } catch (err) {
          this.services.log.warn({ err: String(err) }, 'home-box: could not persist link jobs');
        }
        this.publishMe(entry.file.principal, { kind: 'links' });
        if (hadScreens && !jobs.includes('screens') && !this.hasScreenLink()) {
          void this.notifyScreensLost(entry.file.principal);
        }
      },
      onUnlinked: () => {
        const entry = extra.onAfterCommitted();
        if (!entry) return;
        void this.dropLink(entry, 'removed');
      },
      onStateChange: (state) => {
        const entry = extra.onAfterCommitted();
        if (entry?.file.link.state !== 'linked') return;
        if (state.state === 'unreachable') {
          this.publishMe(entry.file.principal, {
            kind: 'link',
            box,
            state: 'unreachable',
            since: state.since,
          });
        }
      },
      onDisconnect: () => {
        this.tunnels.closeForBox(box, 'unreachable');
      },
      onLive: (_api, message) => {
        const entry = extra.onAfterCommitted();
        if (entry?.file.link.state !== 'linked') return;
        if (entry.file.link.jobs.includes('screens')) {
          for (const listener of this.screenLiveListeners) {
            try {
              listener(box, message);
            } catch {
              // ignore broken screen listener
            }
          }
        }
      },
      onPeerMismatch: () => {
        this.services.log.warn(
          { box },
          'home-box: refused connection to a box presenting a different Ed25519 key',
        );
      },
      onBoxAsk: (ask, input, bytes) => {
        const entry = extra.onAfterCommitted();
        const principalId = entry?.file.principal ?? 'owner';
        return this.answerBoxAsk(box, principalId, ask, input, bytes);
      },
      onSealedData: (tunnel, seq, data) => {
        this.tunnels.onLinkSealedData(box, tunnel, seq, data);
      },
      onSealedClose: (tunnel, why) => {
        this.tunnels.onLinkSealedClose(box, tunnel, why);
      },
    });
  }

  private handleLinkWelcome(entry: ManagedLink, info: LinkWelcomeInfo): void {
    const prev = entry.file.link;
    const wasWaiting = prev.state === 'waiting_approval';
    const metaChanged =
      wasWaiting ||
      prev.name !== info.name ||
      prev.you.person !== info.you.person ||
      prev.you.name !== info.you.name ||
      prev.you.role !== info.you.role ||
      prev.jobs.length !== info.jobs.length ||
      prev.jobs.some((j, i) => j !== info.jobs[i]);
    const hadScreens = prev.state === 'linked' && prev.jobs.includes('screens');

    try {
      entry.file = saveHomeLinkFile(this.linksDir, {
        ...entry.file,
        link: {
          state: 'linked',
          name: info.name,
          you: info.you,
          jobs: [...info.jobs],
        },
        version: info.version,
        api: info.api,
        seen: info.since,
      });
    } catch (err) {
      this.services.log.warn({ err: String(err) }, 'home-box: could not persist link welcome');
    }

    if (metaChanged) {
      this.publishMe(entry.file.principal, { kind: 'links' });
    }
    this.publishMe(entry.file.principal, {
      kind: 'link',
      box: entry.file.box,
      state: 'connected',
      since: info.since,
    });
    if (hadScreens && !info.jobs.includes('screens') && !this.hasScreenLink()) {
      void this.notifyScreensLost(entry.file.principal);
    }
  }

  private handleLinkRefused(entry: ManagedLink, refused: LinkRefused): void {
    if (refused.reason === 'waiting_approval') {
      if (entry.file.link.state === 'waiting_approval' && entry.file.link.until !== refused.until) {
        try {
          entry.file = saveHomeLinkFile(this.linksDir, {
            ...entry.file,
            link: { state: 'waiting_approval', until: refused.until },
          });
          this.publishMe(entry.file.principal, { kind: 'links' });
        } catch {
          // ignore
        }
      }
      return;
    }
    if (refused.reason === 'removed' || refused.reason === 'not_linked') {
      void this.dropLink(entry, 'removed');
    }
  }

  private async dropLink(entry: ManagedLink, why: TunnelClosedWhy): Promise<void> {
    if (this.links.get(entry.file.box) !== entry) return;
    const hadScreens = entry.file.link.state === 'linked' && entry.file.link.jobs.includes('screens');
    this.links.delete(entry.file.box);
    this.tunnels.closeForBox(entry.file.box, why);
    if (entry.link) await entry.link.stop();
    deleteHomeLinkFile(this.linksDir, entry.file.box);
    this.publishMe(entry.file.principal, { kind: 'links' });
    if (hadScreens && !this.hasScreenLink()) {
      await this.notifyScreensLost(entry.file.principal);
    }
  }

  /* Helpers ---------------------------------------------------------------------------------------------------- */

  private hasScreenLink(): boolean {
    return this.firstScreenLink() !== null;
  }

  private firstScreenLink(): ManagedLink | null {
    let fallback: ManagedLink | null = null;
    for (const entry of this.links.values()) {
      if (entry.file.link.state !== 'linked' || !entry.file.link.jobs.includes('screens') || !entry.link) {
        continue;
      }
      if (entry.link.isConnected()) return entry;
      fallback ??= entry;
    }
    return fallback;
  }

  private firstAgentLink(): ManagedLink | null {
    let fallback: ManagedLink | null = null;
    for (const entry of this.links.values()) {
      if (entry.file.link.state !== 'linked' || !entry.file.link.jobs.includes('agents') || !entry.link) {
        continue;
      }
      if (entry.link.isConnected()) return entry;
      fallback ??= entry;
    }
    return fallback;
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

  private async resolveOwnerPrincipalId(principal: SessionPrincipal): Promise<string> {
    const accountId = principal.account?.id;
    if (accountId) {
      try {
        const rows = await this.services.db
          .select({ id: principals.id, memberAccess: principals.memberAccess })
          .from(principals)
          .where(and(eq(principals.accountId, accountId), eq(principals.kind, 'person')));
        const ownerRow = rows.find((r) => !isMemberRow(r));
        if (ownerRow?.id) return ownerRow.id;
      } catch {
        // Fallback for unit tests with minimal fake DBs.
      }
    }
    const raw = (accountId ?? principal.peerId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
    return raw.length > 0 ? raw : 'owner';
  }

  private publishMe(
    principalId: string,
    message:
      | { kind: 'links' }
      | { kind: 'link'; box: PeerIdString; state: 'connected' | 'unreachable'; since: string },
  ): void {
    if (this.closed) return;
    this.services.bus.publish({
      topic: topics.me(principalId),
      event: { type: 'homeBox.message', api: HOME_API, message },
      eventId: null,
      at: this.services.clock().toISOString(),
    });
  }

  private async notifyScreensLost(principalId: string): Promise<void> {
    for (const listener of this.screensLostListeners) {
      await listener(principalId).catch((err) =>
        this.services.log.warn(
          { err: String(err) },
          'home-box: what showed the Home box wasn’t all taken away',
        ),
      );
    }
  }
}

function errorFromLinkRefusal(refused: LinkRefused): HomeError {
  switch (refused.reason) {
    case 'not_linked':
      return { code: 'not_linked' };
    case 'removed':
      return { code: 'removed' };
    case 'waiting_approval':
      return { code: 'waiting_approval', until: refused.until };
    case 'unsupported_version':
      return {
        code: 'unsupported_version',
        homeBox: refused.api,
        whoMustUpdate: refused.whoMustUpdate,
      };
  }
}

class BoxAskRefused extends Error {
  constructor(readonly code: 'invalid_input' | 'too_big' | 'offline') {
    super(code);
  }
}
