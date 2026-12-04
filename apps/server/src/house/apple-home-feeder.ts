/**
 * The server's side of Whombat's Apple Home bridge. The bridge runs in the house service; this side:
 * - tells the house service whether Apple Home is on, for which house and with which picks (on every hello, since the
 *   house service may have restarted, and whenever the owner changes Apple Home);
 * - hands it the picked devices from House's own snapshot, whatever source they come from (Home Assistant too), and
 *   after that only what changed: a new house when devices, names or rooms change, otherwise changed states;
 * - runs every write from Apple Home as the Apple Home signer through `house.act` or `house.door` (never straight to a
 *   device), after checking it against the owner's picks again, and answers the house service with the outcome;
 * - keeps the bridge's last status for the owner's Apple Home page.
 */
import {
  APPLE_HOME_OFF,
  appleHomePicksWithin,
  checkAppleHomeWrite,
  type HouseActionErrorCode,
  type HouseActionOutcome,
  type HouseActionResult,
  type HouseAppleHomeBridgeStatus,
  type HouseAppleHomeSettings,
  type HouseAppleHomeSnapshot,
  type HouseAppleHomeStateChange,
  type HouseServicePush,
  type HouseSnapshot,
} from '@whombat/core';
import { asc, sql } from 'drizzle-orm';
import { houses } from '../db/schema/index';
import type { Services } from '../services';
import { houseActionErrorCodeOf } from '../things/kinds/home/ha-plan';
import { appleHomePrincipal, loadAppleHomeSettings, parseAppleHomeSettings } from './apple-home-principal';
import { HouseServiceRpcError, type NativeAppleHomeListener, type NativeHouseEngine } from './native-engine';

/** How often the bridge gets changes at most; Apple Home shows a state a moment late rather than flooding the socket. */
const APPLE_HOME_FEED_THROTTLE_MS = 1_000;
const HANDLED_REQUESTS_MAX = 256;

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

/** The house the bridge gets: every room, and only the devices the owner picked. */
export function appleHomeHouse(
  snapshot: HouseSnapshot,
  settings: HouseAppleHomeSettings,
): HouseAppleHomeSnapshot {
  const picks = appleHomePicksWithin(settings.picks, new Set(snapshot.devices.map((d) => d.id)));
  const picked = new Set([...picks.exposedDeviceIds, ...picks.doors.exposedDeviceIds]);
  return {
    houseName: snapshot.name,
    temperatureUnit: snapshot.temperatureUnit ?? 'C',
    climateLimits: snapshot.climateLimits,
    rooms: snapshot.rooms,
    devices: snapshot.devices.filter((d) => picked.has(d.id)),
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

/** Why the server refused a write the bridge let through, in the words Apple Home's status code comes from. */
function refusal(reason: string): Answer {
  const errorCode: HouseActionErrorCode =
    reason === 'needs_code' ? 'needs_code' : reason === 'unsupported' ? 'unsupported' : 'not_allowed';
  return { outcome: 'failed', errorCode, detail: null };
}

export class AppleHomeFeeder implements NativeAppleHomeListener {
  readonly #services: Services;
  readonly #native: NativeHouseEngine;
  readonly #loadSnapshot: (burrowId: string) => Promise<HouseSnapshot | null>;
  readonly #throttleMs: number;
  readonly #handled = new Set<string>();
  readonly #statusListeners = new Set<(status: HouseAppleHomeBridgeStatus) => void>();

  #target: Target | null = null;
  #status: HouseAppleHomeBridgeStatus = APPLE_HOME_STATUS_OFF;
  /** The house service has the bridge on for `#target` (after a successful configure on this connection). */
  #configured = false;
  /** A new connection: the house service's bridge may be on from before, so an off setting is sent too. */
  #sendOff = false;
  #sentStructure: string | null = null;
  #sentStates = new Map<string, string>();
  #resyncing: Promise<void> | null = null;
  #resyncAgain = false;
  #feedTimer: NodeJS.Timeout | null = null;
  #feeding: Promise<void> | null = null;
  #feedAgain = false;
  #closed = false;

  constructor(
    services: Services,
    native: NativeHouseEngine,
    options: { loadSnapshot: (burrowId: string) => Promise<HouseSnapshot | null>; throttleMs?: number },
  ) {
    this.#services = services;
    this.#native = native;
    this.#loadSnapshot = options.loadSnapshot;
    this.#throttleMs = options.throttleMs ?? APPLE_HOME_FEED_THROTTLE_MS;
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

  /** Something in `burrowId`'s house changed: the bridge gets it within the throttle window. */
  houseChanged(burrowId: string): void {
    if (this.#closed || !this.#configured || this.#target?.burrowId !== burrowId) return;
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
    this.#statusListeners.clear();
  }

  // -------------------------------------------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------------------------------------------

  #setStatus(status: HouseAppleHomeBridgeStatus): void {
    const next = { ...status, pairing: null };
    const changed = JSON.stringify(next) !== JSON.stringify(this.#status);
    this.#status = next;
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
          if (!(err instanceof HouseServiceRpcError && err.code === 'bad_request')) throw err;
        }
      }
      return;
    }
    this.#sendOff = false;
    if (!this.#native.isConfigured) {
      this.#configured = false;
      this.#setStatus({ ...APPLE_HOME_STATUS_OFF, state: 'failed', problem: 'house_service_unavailable' });
      return;
    }
    const snapshot = await this.#loadSnapshot(target.burrowId);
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
      this.#remember(house);
      this.#setStatus(status);
    } catch (err) {
      // Not running yet (just turned on, it starts in a moment) or gone: its hello sets Apple Home up again.
      this.#configured = false;
      this.#setStatus({
        ...APPLE_HOME_STATUS_OFF,
        state: 'failed',
        problem: 'house_service_unavailable',
        houseId: target.houseId,
      });
      if (!(err instanceof HouseServiceRpcError)) throw err;
    }
  }

  #remember(house: HouseAppleHomeSnapshot | null): void {
    this.#sentStructure = house ? structureKey(house) : null;
    this.#sentStates = new Map();
    if (house) for (const [id, entry] of stateKeys(house)) this.#sentStates.set(id, entry.key);
  }

  #feed(): void {
    const target = this.#target;
    if (this.#closed || !target || !this.#configured) return;
    this.#feeding = (async () => {
      try {
        const snapshot = await this.#loadSnapshot(target.burrowId);
        if (!snapshot || this.#closed || this.#target !== target) return;
        const house = appleHomeHouse(snapshot, target.settings);
        const structure = structureKey(house);
        if (structure !== this.#sentStructure) {
          await this.#native.request('homekit.update', { houseId: target.houseId, snapshot: house });
          this.#remember(house);
          return;
        }
        const changes: HouseAppleHomeStateChange[] = [];
        const next = stateKeys(house);
        for (const [id, entry] of next) {
          if (this.#sentStates.get(id) !== entry.key) changes.push(entry.change);
        }
        if (changes.length === 0) return;
        await this.#native.request('homekit.update', { houseId: target.houseId, states: changes });
        for (const change of changes) {
          this.#sentStates.set(`${change.deviceId}/${change.capabilityId}`, JSON.stringify(change.state));
        }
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
        this.houseChanged(target.burrowId);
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
    const snapshot = await this.#loadSnapshot(target.burrowId);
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
