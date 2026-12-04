/**
 * The server's side of Whombat's Apple Home bridge. The bridge runs in the house service; this side:
 * - tells the house service whether Apple Home is on, for which house and with which picks (on every hello, since the
 *   house service may have restarted, and whenever the owner changes Apple Home);
 * - hands it the picked devices from House's own snapshot, whatever source they come from (Home Assistant too), and
 *   after that only what changed: a new house when devices, names or rooms change, otherwise changed states. Only a
 *   change to a picked device's source (or to the house itself) loads anything, and then only the picked devices;
 * - tries again by itself while the house service is there but couldn't set Apple Home up;
 * - runs every write from Apple Home as the Apple Home signer through `house.act` or `house.door` (never straight to a
 *   device), after checking it against the owner's picks again, and answers the house service with the outcome;
 * - keeps the bridge's last status for the owner's Apple Home page.
 */
import {
  APPLE_HOME_OFF,
  appleHomePickedIds,
  appleHomePicksWithin,
  checkAppleHomeWrite,
  HOUSE_SERVICE_HOMEKIT_STATES_MAX,
  type HouseActionErrorCode,
  type HouseActionOutcome,
  type HouseActionResult,
  type HouseAppleHomeBridgeStatus,
  type HouseAppleHomeSettings,
  type HouseAppleHomeSnapshot,
  type HouseAppleHomeStateChange,
  type HouseServicePush,
  type HouseSnapshot,
  isAppleHomeCapabilityShown,
} from '@whombat/core';
import { asc, sql } from 'drizzle-orm';
import { houses } from '../db/schema/index';
import type { Services } from '../services';
import { houseActionErrorCodeOf } from '../things/kinds/home/ha-plan';
import { appleHomePrincipal, loadAppleHomeSettings, parseAppleHomeSettings } from './apple-home-principal';
import { registerHouseAppleHomeBridgeReady } from './move-gates';
import { HouseServiceRpcError, type NativeAppleHomeListener, type NativeHouseEngine } from './native-engine';

/** How often the bridge gets changes at most; Apple Home shows a state a moment late rather than flooding the socket. */
const APPLE_HOME_FEED_THROTTLE_MS = 1_000;
const HANDLED_REQUESTS_MAX = 256;
/** How soon the server tries setting Apple Home up again while the house service is there but refused. */
const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 60_000;

type ActPush = Extract<HouseServicePush, { event: 'homekit_act' }>;
type Answer = { outcome: HouseActionOutcome; errorCode: HouseActionErrorCode | null; detail: string | null };

interface Target {
  burrowId: string;
  houseId: string;
  settings: HouseAppleHomeSettings;
}

export const APPLE_HOME_STATUS_OFF: HouseAppleHomeBridgeStatus = {
  state: 'off',
  problem: null,
  since: null,
  port: null,
  paired: false,
  controllers: [],
  bridgedCount: 0,
  houseId: null,
  pairing: null,
};

/**
 * The house the bridge gets: every room, and the devices the owner picked, in pick order (the bridge keeps the first
 * ones when it is full, so the same devices show after every restart), each with only the capabilities Apple Home
 * shows.
 */
export function appleHomeHouse(
  snapshot: HouseSnapshot,
  settings: HouseAppleHomeSettings,
): HouseAppleHomeSnapshot {
  const picks = appleHomePicksWithin(settings.picks, new Set(snapshot.devices.map((d) => d.id)));
  const byId = new Map(snapshot.devices.map((d) => [d.id, d]));
  const devices = appleHomePickedIds(picks).flatMap((id) => {
    const device = byId.get(id);
    if (!device) return [];
    const capabilities = device.capabilities.filter((cap) => isAppleHomeCapabilityShown(device, cap, picks));
    return [{ ...device, capabilities }];
  });
  return {
    houseName: snapshot.name,
    temperatureUnit: snapshot.temperatureUnit ?? 'C',
    climateLimits: snapshot.climateLimits,
    rooms: snapshot.rooms,
    devices,
  };
}

/** The house without its states, to tell a new house (names, rooms, devices) from changed states. */
function structureKey(house: HouseAppleHomeSnapshot): string {
  return JSON.stringify({
    ...house,
    devices: house.devices.map((d) => ({
      ...d,
      available: null,
      stale: null,
      capabilities: d.capabilities.map((c) => ({ ...c, available: null, state: null })),
    })),
  });
}

function stateKeys(
  house: HouseAppleHomeSnapshot,
): Map<string, { change: HouseAppleHomeStateChange; key: string }> {
  const out = new Map<string, { change: HouseAppleHomeStateChange; key: string }>();
  for (const dev of house.devices) {
    for (const cap of dev.capabilities) {
      const change = { deviceId: dev.id, capabilityId: cap.id, state: cap.state };
      out.set(`${dev.id}/${cap.id}`, { change, key: JSON.stringify(cap.state) });
    }
  }
  return out;
}

/** What the bridge was last handed: the house's shape and each capability's state. */
export interface AppleHomeSent {
  structure: string | null;
  states: ReadonlyMap<string, string>;
}

export function appleHomeSent(house: HouseAppleHomeSnapshot | null): AppleHomeSent {
  const states = new Map<string, string>();
  if (house) for (const [id, entry] of stateKeys(house)) states.set(id, entry.key);
  return { structure: house ? structureKey(house) : null, states };
}

/**
 * What to hand the bridge next: the whole house when its shape changed or when more states changed than one update
 * carries, else the changed states, else nothing.
 */
export function appleHomeFeedFor(
  house: HouseAppleHomeSnapshot,
  sent: AppleHomeSent,
  maxStates = HOUSE_SERVICE_HOMEKIT_STATES_MAX,
): { snapshot: HouseAppleHomeSnapshot } | { states: HouseAppleHomeStateChange[] } | null {
  if (structureKey(house) !== sent.structure) return { snapshot: house };
  const states: HouseAppleHomeStateChange[] = [];
  for (const [id, entry] of stateKeys(house)) {
    if (sent.states.get(id) !== entry.key) states.push(entry.change);
  }
  if (states.length === 0) return null;
  return states.length > maxStates ? { snapshot: house } : { states };
}

/** Which sources, and which of their entities or native capabilities, the picked devices come from. */
function watchedKeys(house: HouseAppleHomeSnapshot | null): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const dev of house?.devices ?? []) {
    const keys = out.get(dev.source.sourceId) ?? new Set<string>();
    for (const cap of dev.capabilities) {
      if (cap.source.entityId) keys.add(cap.source.entityId);
      keys.add(cap.source.externalId);
    }
    out.set(dev.source.sourceId, keys);
  }
  return out;
}

/** Why the server refused a write the bridge let through, in the words Apple Home's status code comes from. */
function refusal(reason: string): Answer {
  const errorCode: HouseActionErrorCode =
    reason === 'needs_code' ? 'needs_code' : reason === 'unsupported' ? 'unsupported' : 'not_allowed';
  return { outcome: 'failed', errorCode, detail: null };
}

export class AppleHomeFeeder implements NativeAppleHomeListener {
  readonly #services: Services;
  readonly #native: NativeHouseEngine;
  readonly #loadSnapshot: (burrowId: string, deviceIds: readonly string[]) => Promise<HouseSnapshot | null>;
  readonly #throttleMs: number;
  readonly #retryFirstMs: number;
  readonly #retryMaxMs: number;
  readonly #handled = new Set<string>();
  readonly #statusListeners = new Set<(status: HouseAppleHomeBridgeStatus) => void>();

  #target: Target | null = null;
  #status: HouseAppleHomeBridgeStatus = APPLE_HOME_STATUS_OFF;
  /** The house service has the bridge on for `#target` (after a successful configure on this connection). */
  #configured = false;
  /** A new connection: the house service's bridge may be on from before, so an off setting is sent too. */
  #sendOff = false;
  #sent: AppleHomeSent = appleHomeSent(null);
  /** sourceId → the entity ids and native capability ids of picked devices from that source. */
  #watched = new Map<string, Set<string>>();
  #resyncing: Promise<void> | null = null;
  /** The house changed while Apple Home was being set up, after its devices were read: feed once it is. */
  #changedWhileSettingUp = false;
  #retryTimer: NodeJS.Timeout | null = null;
  #retryBackoffMs: number | null = null;
  #resyncAgain = false;
  #feedTimer: NodeJS.Timeout | null = null;
  #feeding: Promise<void> | null = null;
  #feedAgain = false;
  #closed = false;

  constructor(
    services: Services,
    native: NativeHouseEngine,
    options: {
      /** Loads the house with only `deviceIds` (the picked devices, or the one a write is for). */
      loadSnapshot: (burrowId: string, deviceIds: readonly string[]) => Promise<HouseSnapshot | null>;
      throttleMs?: number;
      retryTiming?: { firstMs: number; maxMs: number };
    },
  ) {
    this.#services = services;
    this.#native = native;
    this.#loadSnapshot = options.loadSnapshot;
    this.#throttleMs = options.throttleMs ?? APPLE_HOME_FEED_THROTTLE_MS;
    this.#retryFirstMs = options.retryTiming?.firstMs ?? RETRY_FIRST_MS;
    this.#retryMaxMs = options.retryTiming?.maxMs ?? RETRY_MAX_MS;
  }

  /** The bridge's last known status (no setup code). */
  get status(): HouseAppleHomeBridgeStatus {
    return this.#status;
  }

  /** The burrow whose house Apple Home shows, if it is on. */
  get burrowId(): string | null {
    return this.#target?.burrowId ?? null;
  }

  /** Tells `listener` every status change; returns how to stop. */
  onStatus(listener: (status: HouseAppleHomeBridgeStatus) => void): () => void {
    this.#statusListeners.add(listener);
    return () => this.#statusListeners.delete(listener);
  }

  // -------------------------------------------------------------------------------------------------------------
  // From the house service
  // -------------------------------------------------------------------------------------------------------------

  connected(): void {
    this.#configured = false;
    this.#sendOff = true;
    void this.resync();
  }

  disconnected(): void {
    this.#configured = false;
    // Its next hello sets Apple Home up again; nothing to retry until then.
    this.#settled();
    if (this.#target) {
      this.#setStatus({
        ...this.#status,
        state: 'failed',
        problem: 'house_service_unavailable',
        pairing: null,
      });
    }
  }

  statusPushed(push: Extract<HouseServicePush, { event: 'homekit_status' }>): void {
    if (!this.#target) return;
    this.#setStatus(push.status);
    // The house service speaks but has no bridge set up for us: try again now rather than at the next retry.
    if (!this.#configured && !this.#resyncing) void this.resync();
  }

  act(push: ActPush): void {
    if (this.#closed || this.#handled.has(push.requestId)) return;
    this.#handled.add(push.requestId);
    if (this.#handled.size > HANDLED_REQUESTS_MAX) {
      const oldest = this.#handled.values().next().value;
      if (oldest !== undefined) this.#handled.delete(oldest);
    }
    void (async () => {
      let answer: Answer;
      try {
        answer = await this.#runWrite(push);
      } catch (err) {
        answer = { outcome: 'failed', errorCode: houseActionErrorCodeOf(err), detail: null };
      }
      try {
        await this.#native.request('homekit.answer', { requestId: push.requestId, ...answer });
      } catch (err) {
        this.#services.log.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'apple home answer could not reach the house service',
        );
      }
    })();
  }

  // -------------------------------------------------------------------------------------------------------------
  // From House
  // -------------------------------------------------------------------------------------------------------------

  /** `burrowId`'s house itself changed (devices, names, rooms): the bridge gets it within the throttle window. */
  houseChanged(burrowId: string): void {
    if (this.#closed) return;
    if (this.#resyncing) {
      this.#changedWhileSettingUp = true;
      return;
    }
    if (!this.#configured || this.#target?.burrowId !== burrowId) return;
    this.#scheduleFeed();
  }

  /**
   * States or health of a source changed (`keys`: which entities or native capabilities, when known). Only a source a
   * picked device comes from matters; everything else costs nothing.
   */
  sourceChanged(sourceId: string, keys?: readonly string[]): void {
    if (this.#closed) return;
    if (this.#resyncing) {
      this.#changedWhileSettingUp = true;
      return;
    }
    if (!this.#configured || !this.#target) return;
    const watched = this.#watched.get(sourceId);
    if (!watched) return;
    if (keys && keys.length > 0 && !keys.some((key) => watched.has(key))) return;
    this.#scheduleFeed();
  }

  #scheduleFeed(): void {
    if (this.#feeding) {
      this.#feedAgain = true;
      return;
    }
    if (this.#feedTimer) return;
    this.#feedTimer = setTimeout(() => {
      this.#feedTimer = null;
      this.#feed();
    }, this.#throttleMs);
    this.#feedTimer.unref?.();
  }

  /**
   * Brings the house service in line with the settings: the bridge on with the house, or off. Runs one at a time;
   * a call while one runs runs once more after it.
   */
  resync(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    if (this.#resyncing) {
      this.#resyncAgain = true;
      return this.#resyncing;
    }
    const run = async (): Promise<void> => {
      do {
        this.#resyncAgain = false;
        try {
          await this.#resyncOnce();
        } catch (err) {
          this.#services.log.warn(
            { err: err instanceof Error ? err.message : String(err) },
            'apple home could not be set up in the house service',
          );
          this.#retryLater();
        }
      } while (this.#resyncAgain && !this.#closed);
    };
    this.#resyncing = run().finally(() => {
      this.#resyncing = null;
    });
    return this.#resyncing;
  }

  /** Asks the house service for the bridge's status, with the setup code when `withPairing`. */
  async readStatus(withPairing: boolean): Promise<HouseAppleHomeBridgeStatus> {
    if (!this.#target || !this.#native.connected) return this.#status;
    try {
      const status = await this.#native.request('homekit.status', { withPairing });
      this.#setStatus({ ...status, pairing: null });
      return status;
    } catch {
      return this.#status;
    }
  }

  async unpair(controllerId?: string): Promise<HouseAppleHomeBridgeStatus> {
    const status = await this.#native.request('homekit.unpair', controllerId ? { controllerId } : {});
    this.#setStatus(status);
    return status;
  }

  async reset(): Promise<HouseAppleHomeBridgeStatus> {
    const status = await this.#native.request('homekit.reset', {});
    this.#setStatus({ ...status, pairing: null });
    return status;
  }

  close(): void {
    this.#closed = true;
    if (this.#feedTimer) clearTimeout(this.#feedTimer);
    this.#feedTimer = null;
    this.#settled();
    this.#statusListeners.clear();
    registerHouseAppleHomeBridgeReady(this.#services, false);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------------------------------------------

  /** The house service is there but couldn't set Apple Home up: try again later, a little later each time. */
  #retryLater(): void {
    if (this.#closed || this.#retryTimer || !this.#native.connected) return;
    const delay =
      this.#retryBackoffMs === null
        ? this.#retryFirstMs
        : Math.min(this.#retryBackoffMs * 2, this.#retryMaxMs);
    this.#retryBackoffMs = delay;
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      void this.resync();
    }, delay);
    this.#retryTimer.unref?.();
  }

  #settled(): void {
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    this.#retryBackoffMs = null;
  }

  #setStatus(status: HouseAppleHomeBridgeStatus): void {
    const next = { ...status, pairing: null };
    const changed = JSON.stringify(next) !== JSON.stringify(this.#status);
    this.#status = next;
    // A device Home Assistant showed in Apple Home may move off Home Assistant only while this bridge runs.
    registerHouseAppleHomeBridgeReady(this.#services, next.state === 'running');
    if (!changed) return;
    for (const listener of this.#statusListeners) {
      try {
        listener(next);
      } catch {
        // A listener's failure never stops the bridge's own work.
      }
    }
  }

  async #loadTarget(): Promise<Target | null> {
    // One bridge per box: the first house that has Apple Home on (a box holds one house today).
    const rows = await this.#services.db
      .select({ burrowId: houses.burrowId, houseId: houses.id, appleHome: houses.appleHome })
      .from(houses)
      .where(sql`${houses.appleHome} ->> 'enabled' = 'true'`)
      .orderBy(asc(houses.createdAt))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const settings = parseAppleHomeSettings(row.appleHome);
    return settings.enabled ? { burrowId: row.burrowId, houseId: row.houseId, settings } : null;
  }

  async #resyncOnce(): Promise<void> {
    const target = await this.#loadTarget();
    const sendOff = this.#target !== null || this.#configured || this.#sendOff;
    this.#target = target;
    if (!target) {
      this.#configured = false;
      this.#remember(null);
      this.#setStatus(APPLE_HOME_STATUS_OFF);
      if (sendOff && this.#native.connected) {
        this.#sendOff = false;
        try {
          await this.#native.request('homekit.configure', {
            enabled: false,
            houseId: null,
            picks: APPLE_HOME_OFF.picks,
            snapshot: null,
          });
        } catch (err) {
          // A house service from before Apple Home has no bridge to turn off.
          if (!(err instanceof HouseServiceRpcError && err.code === 'bad_request')) {
            this.#sendOff = true;
            throw err;
          }
        }
      }
      this.#settled();
      return;
    }
    this.#sendOff = false;
    if (!this.#native.isConfigured) {
      this.#configured = false;
      this.#setStatus({ ...APPLE_HOME_STATUS_OFF, state: 'failed', problem: 'house_service_unavailable' });
      return;
    }
    // What changes from here on isn't in the house read now; it follows once the bridge is set up.
    this.#changedWhileSettingUp = false;
    const snapshot = await this.#loadSnapshot(target.burrowId, appleHomePickedIds(target.settings.picks));
    const house = snapshot ? appleHomeHouse(snapshot, target.settings) : null;
    const picks = snapshot
      ? appleHomePicksWithin(target.settings.picks, new Set(snapshot.devices.map((d) => d.id)))
      : target.settings.picks;
    try {
      const status = await this.#native.request('homekit.configure', {
        enabled: true,
        houseId: target.houseId,
        picks,
        snapshot: house,
      });
      this.#configured = true;
      this.#settled();
      this.#remember(house);
      this.#setStatus(status);
      if (this.#changedWhileSettingUp) {
        this.#changedWhileSettingUp = false;
        this.#scheduleFeed();
      }
    } catch (err) {
      // Not running yet (just turned on, it starts in a moment) or gone: its hello sets Apple Home up again. Still
      // there but refusing: try again in a while.
      this.#configured = false;
      this.#setStatus({
        ...APPLE_HOME_STATUS_OFF,
        state: 'failed',
        problem: 'house_service_unavailable',
        houseId: target.houseId,
      });
      if (!(err instanceof HouseServiceRpcError)) throw err;
      this.#retryLater();
    }
  }

  #remember(house: HouseAppleHomeSnapshot | null): void {
    this.#sent = appleHomeSent(house);
    this.#watched = watchedKeys(house);
  }

  #feed(): void {
    const target = this.#target;
    if (this.#closed || !target || !this.#configured) return;
    this.#feeding = (async () => {
      try {
        const snapshot = await this.#loadSnapshot(target.burrowId, appleHomePickedIds(target.settings.picks));
        if (!snapshot || this.#closed || this.#target !== target) return;
        const house = appleHomeHouse(snapshot, target.settings);
        const next = appleHomeFeedFor(house, this.#sent);
        if (!next) return;
        await this.#native.request('homekit.update', { houseId: target.houseId, ...next });
        this.#remember(house);
      } catch (err) {
        this.#services.log.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'apple home could not hand the house service its devices',
        );
      }
    })().finally(() => {
      this.#feeding = null;
      if (this.#feedAgain) {
        this.#feedAgain = false;
        this.#scheduleFeed();
      }
    });
  }

  /** One write from Apple Home, checked again here and run as the Apple Home signer. */
  async #runWrite(push: ActPush): Promise<Answer> {
    // Right after a (re)connect the settings may still be loading.
    if (this.#resyncing) await this.#resyncing;
    const target = this.#target;
    if (!target || target.houseId !== push.houseId) return refusal('not_picked');
    if (this.#services.clock().getTime() > Date.parse(push.notAfter)) {
      return { outcome: 'failed', errorCode: 'not_reached', detail: null };
    }
    const settings = await loadAppleHomeSettings(this.#services.db, target.burrowId);
    if (!settings.enabled) return refusal('not_picked');
    const snapshot = await this.#loadSnapshot(target.burrowId, [push.deviceId]);
    const device = snapshot?.devices.find((d) => d.id === push.deviceId);
    if (!device) return { outcome: 'failed', errorCode: 'unavailable', detail: null };
    const check = checkAppleHomeWrite(device, push.capabilityId, push.action, settings.picks);
    if (!check.allowed) return refusal(check.reason);

    const actorId = await appleHomePrincipal.ensure(this.#services, target.burrowId);
    const res = await this.#services.pipeline.commit(
      check.op,
      {
        deviceId: push.deviceId,
        capabilityId: push.capabilityId,
        action: push.action,
        notAfter: push.notAfter,
      },
      { burrowId: target.burrowId, actorId },
    );
    if (res.status !== 'ok') return refusal('not_picked');
    const result = res.result as HouseActionResult;
    return { outcome: result.outcome, errorCode: result.errorCode ?? null, detail: result.detail ?? null };
  }
}
