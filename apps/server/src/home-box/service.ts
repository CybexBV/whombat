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
 * - Answers what the Home box asks (`box_ask`): its backups at Whombat's backup place (`backups.ts`), its updates from
 *   Home's release channel (`updates.ts`), the time, and Home Assistant's states for Compare (`ha.ts`). The Home box's
 *   backups are Whombat's to list and delete for owners (`backups`, `backups.delete`), paired or not.
 * - Bring in (`import.preview`): reads Home Assistant through the connection, a GitHub repository or an uploaded zip,
 *   and sends its summary with the ask as chunks (`bring-in/`); the Home box never gets a token or a file.
 */
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { defaultWhombatHome } from '@whombat/agent-runtime/host';
import { topics } from '@whombat/core';
import {
  type Asker,
  BOX_ASKS,
  type BoxAskName,
  type BoxHandle,
  type BoxStatus,
  HA_SUMMARY_MAX_BYTES,
  HOME_API,
  HOME_CALLS,
  HOME_LIVE_TOPIC,
  HOME_MESSAGE_MAX_BYTES,
  type HomeAnswer,
  type HomeApiVersion,
  type HomeAssistantSummary,
  type HomeCall,
  type HomeError,
  HomeWidgetView,
  homeApiAgreement,
  homeJsonBytes,
  type ImportFrom,
  isHomeCallName,
  type PairedBox,
  readCall,
} from '@whombat/home-api';
import { generateIdentity } from '@whombat/secure-channel';
import { eq } from 'drizzle-orm';
import { burrows, principals } from '../db/schema/index';
import type { HomeboxAnswer } from '../desk/widgets/homebox';
import { hostsFor } from '../hosts/service';
import type { BackupPort } from '../managed/backup-port';
import { githubScope } from '../managed/providers/github-adapter';
import { isMemberSession, type SessionPrincipal } from '../managed/trust';
import { isMemberRow } from '../members/session';
import type { Services } from '../services';
import { buildInfo } from '../version';
import { HOME_BACKUP_MAX_BYTES, HomeBackupError, HomeBackupShelf, homeBackupPlaceOf } from './backups';
import {
  BringInError,
  type GithubReader,
  HaReadError,
  SummaryTooBigError,
  summaryFromGithub,
  summaryFromZip,
} from './bring-in/index';
import { connectionHomeAssistant, type FindHomeAssistant, HaStatesError, HomeAssistantReads } from './ha';
import { type HomeImportUploads, homeImportUploads } from './import-uploads';
import {
  type BoxAnswerResult,
  type BoxAskBytes,
  HomeBoxLink,
  type HomeBoxLinkState,
  type HomeLivePayload,
} from './link';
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
import { HomeReleases, HomeUpdateError } from './updates';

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
/** How long the Home box may take over Bring in's preview, the summary's chunks included. */
const IMPORT_ASK_MS = 120_000;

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
  /** The backup service's local API: where the box backs up to, and so where the Home box's backups go. */
  readonly backupPort?: BackupPort;
  /** Overrides (tests): the Home box's backups, Home's release channel, the Home Assistant Whombat reads. */
  readonly backups?: HomeBackupShelf;
  readonly releases?: HomeReleases;
  readonly homeAssistant?: FindHomeAssistant;
  /** GitHub as this Whombat's connection reads it for Bring in; null when GitHub isn't connected. */
  readonly github?: () => Promise<GithubReader | null>;
  readonly imports?: HomeImportUploads;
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
  private readonly backups: HomeBackupShelf;
  private readonly releases: HomeReleases;
  private readonly homeAssistant: HomeAssistantReads;
  private readonly github: () => Promise<GithubReader | null>;
  private readonly importsOverride: HomeImportUploads | undefined;
  /** Where a backup's chunks wait, checked, before they go to the backup place. */
  private readonly spoolDir: string;

  constructor(
    private readonly services: Services,
    options: HomeBoxServiceOptions = {},
  ) {
    const whombatHome = defaultWhombatHome({ WHOMBAT_HOME: services.config.WHOMBAT_HOME });
    this.pairingFilePath = options.pairingFilePath ?? homeBoxPairingPath(whombatHome);
    this.discover = options.discover ?? discoverHomeBoxesViaMdns;
    this.pairFn = options.pairFn ?? pairWithHomeBox;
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
    this.homeAssistant = new HomeAssistantReads(
      options.homeAssistant ?? connectionHomeAssistant(services),
      services.clock,
    );
    this.github = options.github ?? (() => connectedGithub(services));
    this.importsOverride = options.imports;
    this.spoolDir = join(whombatHome, 'home-box-spool');
  }

  private get imports(): HomeImportUploads {
    return this.importsOverride ?? homeImportUploads(this.services);
  }

  /** Loads an existing pairing file if present and starts the link; stays completely idle if unpaired. */
  start(): void {
    if (this.closed) return;
    // A backup a restart cut short is let go: the Home box sends it again.
    rmSync(this.spoolDir, { recursive: true, force: true });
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

    // The Home box's backups Whombat keeps: Whombat's own to answer, paired or not.
    if (call.call === 'backups' || call.call === 'backups.delete') {
      if (!isOwner) return answerErr(HOME_API, { code: 'owners_only' });
      const parsed = readCall(call.call, call.input, call.api.minor, HOME_API.minor);
      if (!parsed.ok) return answerErr(HOME_API, parsed.error);
      return call.call === 'backups'
        ? this.listBackups()
        : this.deleteBackup((parsed.input as { name: string }).name);
    }

    // Calls answered by the Home box.
    if (!this.pairing || !this.link) {
      return answerErr(HOME_API, { code: 'not_paired' });
    }
    if (isHomeCallName(call.call) && HOME_CALLS[call.call].owners && !isOwner) {
      return answerErr(HOME_API, { code: 'owners_only' });
    }
    if (isHomeCallName(call.call) && HOME_CALLS[call.call].homeAssistant) {
      return this.bringIn(asker, call);
    }

    const answer = await this.link.ask({
      asker,
      minor: call.api.minor,
      lang: call.lang,
      call: call.call,
      input: call.input,
      ...(options.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : {}),
    });
    if (call.call === 'settings' && answer.ok) return this.withHomeAssistant(answer);
    return answer;
  }

  /** The Home box's backups at the backup place, newest last; `place` false when Whombat has none. */
  private async listBackups(): Promise<HomeAnswer> {
    try {
      const listed = await this.backups.list();
      return answerOk(HOME_API, {
        backups: (listed ?? []).map((b) => ({ name: b.name, bytes: b.bytes, at: b.at })),
        place: listed !== null,
      });
    } catch {
      return answerErr(HOME_API, { code: 'unreachable', since: this.services.clock().toISOString() });
    }
  }

  private async deleteBackup(name: string): Promise<HomeAnswer> {
    try {
      if (!(await this.backups.delete(name)))
        return answerErr(HOME_API, { code: 'not_found', what: 'backup' });
      return answerOk(HOME_API, { deleted: true as const });
    } catch (err) {
      if (err instanceof HomeBackupError && err.code === 'no_backup_place')
        return answerErr(HOME_API, { code: 'not_found', what: 'backup' });
      return answerErr(HOME_API, { code: 'unreachable', since: this.services.clock().toISOString() });
    }
  }

  /** The settings' Home Assistant as Whombat's connection has it: the Home box keeps none of its own. */
  private async withHomeAssistant(answer: Extract<HomeAnswer, { ok: true }>): Promise<HomeAnswer> {
    const output = answer.output;
    if (!output || typeof output !== 'object' || Array.isArray(output)) return answer;
    const homeAssistant = await this.homeAssistant.settings().catch(() => null);
    if (!homeAssistant) return answer;
    const filled = { ...answer, output: { ...(output as Record<string, unknown>), homeAssistant } };
    return homeJsonBytes(filled) <= HOME_MESSAGE_MAX_BYTES ? filled : answer;
  }

  /**
   * Bring in's preview: Whombat reads Home Assistant the way the owner chose, sums it up, and asks the Home box with the
   * summary as the ask's chunks. What couldn't be read is answered here and never reaches the Home box.
   */
  private async bringIn(asker: Asker, call: HomeCall): Promise<HomeAnswer> {
    const link = this.link;
    if (!link) return answerErr(HOME_API, { code: 'not_paired' });
    const parsed = readCall(call.call, call.input, call.api.minor, HOME_API.minor);
    if (!parsed.ok) return answerErr(HOME_API, parsed.error);
    const from = (parsed.input as { from: ImportFrom }).from;
    let summary: HomeAssistantSummary;
    try {
      summary = await this.summaryFrom(from);
    } catch (err) {
      return answerErr(HOME_API, bringInRefusal(err, call.api.minor));
    }
    const bytes = new Uint8Array(Buffer.from(JSON.stringify(summary), 'utf8'));
    if (bytes.byteLength > HA_SUMMARY_MAX_BYTES) return answerErr(HOME_API, { code: 'too_big' });
    return link.ask({
      asker,
      minor: call.api.minor,
      lang: call.lang,
      call: call.call,
      input: call.input,
      attached: { kind: 'home_assistant_summary', bytes },
      deadlineMs: IMPORT_ASK_MS,
    });
  }

  private async summaryFrom(from: ImportFrom): Promise<HomeAssistantSummary> {
    const readAt = this.services.clock();
    if (from.kind === 'home_assistant') {
      const summary = await this.homeAssistant.summary();
      if (!summary) throw new HaNotConnected();
      return summary;
    }
    if (from.kind === 'github') {
      const github = await this.github().catch(() => null);
      if (!github) throw new BringInError({ code: 'import_source', source: 'github', problem: 'not_found' });
      return summaryFromGithub(github, from.repo, from.ref, readAt);
    }
    const file = this.imports.take(from.upload);
    if (!file) throw new BringInError({ code: 'import_source', source: 'upload', problem: 'not_found' });
    try {
      return await summaryFromZip(file, readAt);
    } finally {
      // Read once: the zip goes whatever Bring in made of it.
      rmSync(file, { force: true });
    }
  }

  /** What the Home box asks Whombat; every input is checked against the contract first. */
  private async answerBoxAsk(ask: BoxAskName, input: unknown, bytes: BoxAskBytes): Promise<BoxAnswerResult> {
    const parsed = BOX_ASKS[ask].input.safeParse(input ?? {});
    if (!parsed.success) return { ok: false, error: { code: 'invalid_input' } };
    try {
      switch (ask) {
        case 'time':
          return { ok: true, output: { now: this.services.clock().toISOString() } };
        case 'backup.put': {
          const want = parsed.data as { name: string; bytes: number; sha256: string };
          return { ok: true, output: await this.putBackup(want, bytes) };
        }
        case 'backup.list': {
          const listed = await this.backups.list();
          if (!listed) return { ok: false, error: { code: 'no_backup_place' } };
          return {
            ok: true,
            output: { backups: listed.map((b) => ({ name: b.name, bytes: b.bytes, at: b.at })) },
          };
        }
        case 'backup.get': {
          const { name } = parsed.data as { name: string };
          const found = await this.backups.get(name);
          if (!found) return { ok: false, error: { code: 'not_found' } };
          const sent = await bytes.send(found.body);
          if (sent.bytes !== found.entry.bytes || sent.sha256 !== found.entry.sha256)
            return { ok: false, error: { code: 'offline' } };
          return { ok: true, output: { name, bytes: sent.bytes, sha256: sent.sha256 } };
        }
        case 'update.check': {
          const { channel, current } = parsed.data as { channel: 'stable' | 'beta'; current: string };
          return { ok: true, output: await this.releases.check(channel, current) };
        }
        case 'update.signed': {
          const { channel, version } = parsed.data as { channel: 'stable' | 'beta'; version: string | null };
          return { ok: true, output: await this.releases.signed(channel, version) };
        }
        case 'update.get': {
          const { channel, version } = parsed.data as { channel: 'stable' | 'beta'; version: string };
          const { file, body } = await this.releases.file(channel, version);
          const sent = await bytes.send(body);
          if (sent.bytes !== file.bytes || sent.sha256 !== file.sha256)
            return { ok: false, error: { code: 'offline' } };
          return { ok: true, output: { version, bytes: sent.bytes, sha256: sent.sha256 } };
        }
        case 'ha.states': {
          const { entities } = parsed.data as { entities: string[] };
          return { ok: true, output: await this.homeAssistant.states(entities) };
        }
      }
    } catch (err) {
      if (
        err instanceof HomeBackupError ||
        err instanceof HomeUpdateError ||
        err instanceof HaStatesError ||
        err instanceof BoxAskRefused
      )
        return { ok: false, error: { code: err.code } };
      this.services.log.warn({ ask, err: String(err) }, 'home-box: a box ask failed');
      return { ok: false, error: { code: 'offline' } };
    }
    return { ok: false, error: { code: 'invalid_input' } };
  }

  /**
   * A backup from the Home box: its chunks are written to a file as they come and checked against the size and sha256
   * it named, and only a whole, matching backup goes to the backup place.
   */
  private async putBackup(
    want: { name: string; bytes: number; sha256: string },
    bytes: BoxAskBytes,
  ): Promise<{ kept: true; at: string }> {
    if (want.bytes > HOME_BACKUP_MAX_BYTES) throw new HomeBackupError('too_big', 'That backup is too big.');
    if (!(await this.backups.hasPlace())) throw new HomeBackupError('no_backup_place', 'No backup place.');
    if (!bytes.incoming) throw new HomeBackupError('offline', 'The backup’s bytes didn’t come.');
    mkdirSync(this.spoolDir, { recursive: true, mode: 0o700 });
    const file = join(
      this.spoolDir,
      `${createHash('sha256').update(want.name).digest('hex').slice(0, 16)}-${Date.now()}`,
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
      const { at } = await this.backups.put(want.name, file, want.bytes, want.sha256);
      return { kept: true, at };
    } finally {
      rmSync(file, { force: true });
    }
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
      onBoxAsk: (ask, input, bytes) => this.answerBoxAsk(ask, input, bytes),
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

/** A box ask Whombat turns down with one of the link's codes. */
class BoxAskRefused extends Error {
  constructor(readonly code: 'invalid_input' | 'too_big') {
    super(code);
    this.name = 'BoxAskRefused';
  }
}

/** This Whombat has no Home Assistant connection. */
class HaNotConnected extends Error {
  override name = 'HaNotConnected';
}

/**
 * Why Bring in couldn't read Home Assistant, as the asker understands it: an app below minor 1 doesn't know `not_admin`
 * or `no_knx`, and hears `refused` instead.
 */
export function bringInRefusal(err: unknown, askerMinor: number): HomeError {
  if (err instanceof HaNotConnected) return { code: 'home_assistant', problem: 'not_connected' };
  if (err instanceof HaReadError) {
    const problem = err.problem;
    if (askerMinor < 1 && (problem === 'not_admin' || problem === 'no_knx'))
      return { code: 'home_assistant', problem: 'refused' };
    return { code: 'home_assistant', problem };
  }
  if (err instanceof BringInError) return err.error;
  if (err instanceof SummaryTooBigError) return { code: 'too_big' };
  return { code: 'home_assistant', problem: 'unreachable' };
}

/** GitHub as this Whombat's connection reads it, for the burrow it was connected for; null when it isn't. */
async function connectedGithub(services: Services): Promise<GithubReader | null> {
  const adapter = services.github?.adapter;
  if (!adapter) return null;
  const burrowId = await hostsFor(services)
    .homeBurrowId()
    .catch(() => null);
  if (!burrowId || !(await services.github.isConnected(burrowId))) return null;
  const scoped = <T>(read: () => Promise<T>) => githubScope.run({ burrowId }, read);
  return {
    branchTree: (repo, ref) => scoped(() => adapter.branchTree(repo, ref)),
    blobAt: (repo, sha, max) => scoped(() => adapter.blobAt(repo, sha, max)),
  };
}
