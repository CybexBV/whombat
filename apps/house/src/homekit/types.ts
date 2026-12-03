// Public types, constants and injected interfaces for Whombat's Apple Home bridge.
// Uses `@whombat/core` house shapes directly so the house service wires the bridge in with a few lines.
import type {
  HouseActionCommand,
  HouseActionErrorCode,
  HouseActionOutcome,
  HouseCapabilityId,
  HouseCapabilityState,
  HouseClimateLimits,
  HouseDevice,
  HouseDeviceId,
  HouseRoom,
  HouseTempUnit,
} from '@whombat/core';
import type {
  Accessory,
  AccessoryInfo,
  Bridge,
  Categories,
  HAPStatus,
  MDNSAdvertiser,
  PermissionTypes,
} from 'hap-nodejs';
import type { NetworkNeeds } from '../integrations/integration.js';

/** Network requirements declared for the appliance firewall: one allocated listener port and mDNS. */
export const HOMEKIT_NETWORK_NEEDS: NetworkNeeds = {
  mdns: ['_hap._tcp'],
  homePorts: [],
  listenerPorts: 1,
};

/** HAP limits a single bridge to 149 bridged accessories (150 including the bridge itself). */
export const HOMEKIT_MAX_BRIDGED_ACCESSORIES = 149;

/** HAP limits an accessory to 100 services; leave room for AccessoryInformation. */
export const HOMEKIT_MAX_SERVICES_PER_ACCESSORY = 98;

/** Runtime constants mirroring hap-nodejs's ambient const enums so builds work with isolatedModules. */
export const HAP_CATEGORIES = {
  OTHER: 1 as Categories,
  BRIDGE: 2 as Categories,
  FAN: 3 as Categories,
  GARAGE_DOOR_OPENER: 4 as Categories,
  LIGHTBULB: 5 as Categories,
  DOOR_LOCK: 6 as Categories,
  OUTLET: 7 as Categories,
  SWITCH: 8 as Categories,
  THERMOSTAT: 9 as Categories,
  SENSOR: 10 as Categories,
  SECURITY_SYSTEM: 11 as Categories,
  DOOR: 12 as Categories,
  WINDOW: 13 as Categories,
  WINDOW_COVERING: 14 as Categories,
} as const;

export const HAP_STATUS = {
  SUCCESS: 0 as HAPStatus,
  INSUFFICIENT_PRIVILEGES: -70401 as HAPStatus,
  SERVICE_COMMUNICATION_FAILURE: -70402 as HAPStatus,
  RESOURCE_BUSY: -70403 as HAPStatus,
  READ_ONLY_CHARACTERISTIC: -70404 as HAPStatus,
  WRITE_ONLY_CHARACTERISTIC: -70405 as HAPStatus,
  NOTIFICATION_NOT_SUPPORTED: -70406 as HAPStatus,
  OUT_OF_RESOURCE: -70407 as HAPStatus,
  OPERATION_TIMED_OUT: -70408 as HAPStatus,
  RESOURCE_DOES_NOT_EXIST: -70409 as HAPStatus,
  INVALID_VALUE_IN_REQUEST: -70410 as HAPStatus,
  INSUFFICIENT_AUTHORIZATION: -70411 as HAPStatus,
  NOT_ALLOWED_IN_CURRENT_STATE: -70412 as HAPStatus,
} as const;

export const HAP_ADVERTISER_CIAO = 'ciao' as MDNSAdvertiser;

export const HAP_PERMISSION = {
  USER: 0 as PermissionTypes,
  ADMIN: 1 as PermissionTypes,
} as const;

/**
 * Injected synchronous key-value store backed by the house service's SQLite store.
 *
 * SECURITY: This store holds secrets — including the bridge's Ed25519 long-term private key (`signSk`),
 * the HAP setup code (`pincode`), and paired Apple Home controller keys. The host MUST seal every stored
 * value at rest (for example with `/persist/secrets/house.key`). Every value is a UTF-8 JSON string and
 * `hap-nodejs` is never allowed to touch disk files.
 */
export interface HomeKitStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): void;
}

/** Persistent bridge pairing identity kept across restarts until factory reset. */
export interface HomeKitIdentity {
  /** Locally administered unicast MAC formatted as `XX:XX:XX:XX:XX:XX`. */
  username: string;
  /** 8-digit HAP setup code formatted as `XXX-XX-XXX`. */
  pincode: string;
  /** 4-character uppercase alphanumeric HAP setup id used in QR payloads and mDNS setup hash. */
  setupId: string;
}

/**
 * Action policy for doors, locks, gates, garage doors and the alarm when explicitly picked:
 * - `'read_only'` (default): status shown in Apple Home; every write is refused locally before `act`.
 * - `'safe_only'`: locking a lock and arming an alarm go through `house.door`; unlocking, disarming,
 *   and opening, closing or stopping gates, garage doors or doors are refused.
 * - `'allow_act'`: allowed ONLY as an explicit per-device choice under `doors.devicePolicies` (never as
 *   a bridge-wide default). Its House settings control must state plainly that because Apple Home cannot
 *   tell a manual tap from an automation, Apple Home automations on the iPhone (and everyone in that
 *   Apple Home household) can then unlock, open, close or disarm that device too (still routed through
 *   `house.door`). Pulse doors and code-protected locks or alarms always stay read-only.
 */
export type HomeKitDoorActionPolicy = 'read_only' | 'safe_only' | 'allow_act';

/** Bridge-wide default door action policy; `'allow_act'` is intentionally excluded here and per-device only. */
export type HomeKitDefaultDoorActionPolicy = 'read_only' | 'safe_only';

export interface HomeKitDoorExposureConfig {
  /** Separate explicit list of door, lock, gate, garage, door-contact or alarm device ids to expose. */
  exposedDeviceIds: readonly HouseDeviceId[];
  /** Bridge-wide default action policy for picked door devices (`'read_only'` or `'safe_only'`). Defaults to `'read_only'`. */
  actionPolicy?: HomeKitDefaultDoorActionPolicy;
  /**
   * Explicit per-device policy overrides keyed by `HouseDeviceId`.
   * `'allow_act'` is honored only here, off by default, never as a bridge-wide setting.
   */
  devicePolicies?: Readonly<Record<HouseDeviceId, HomeKitDoorActionPolicy>>;
}

/** Owner settings controlling what the Apple Home bridge exposes. Everything starts off by default. */
export interface HomeKitExposureConfig {
  /** Everyday device ids picked by the owner in House settings. Empty by default. */
  exposedDeviceIds: readonly HouseDeviceId[];
  /** Explicit opt-in for doors, locks, gates, garage doors, door contacts and the alarm. */
  doors?: HomeKitDoorExposureConfig;
}

export const EMPTY_HOMEKIT_EXPOSURE: HomeKitExposureConfig = {
  exposedDeviceIds: [],
};

/** Subset of Whombat's house model needed by the bridge, using `@whombat/core` shapes directly. */
export interface HomeKitHouseSnapshot {
  houseName: string;
  temperatureUnit: HouseTempUnit;
  climateLimits: HouseClimateLimits | null;
  rooms: readonly HouseRoom[];
  devices: readonly HouseDevice[];
}

/** Live updates fed from the house service into the bridge. */
export type HomeKitHouseEvent =
  | {
      kind: 'state';
      deviceId: HouseDeviceId;
      capabilityId: HouseCapabilityId;
      state: HouseCapabilityState;
    }
  | {
      kind: 'snapshot';
      snapshot: HomeKitHouseSnapshot;
    };

/** Push-based event stream that returns an unsubscribe function. */
export interface HomeKitEventStream {
  subscribe(listener: (event: HomeKitHouseEvent) => void): () => void;
}

/**
 * Live event source accepted by `createHomeKitBridge`:
 * - a push `HomeKitEventStream`,
 * - an `AsyncIterable<HomeKitHouseEvent>` (never closed with `return()` on `stop()` so `start()` resumes it), or
 * - a factory returning a fresh stream on every `start()` (disposed on `stop()`).
 */
export type HomeKitEventSource =
  | HomeKitEventStream
  | AsyncIterable<HomeKitHouseEvent>
  | (() => HomeKitEventStream | AsyncIterable<HomeKitHouseEvent>);

/** Result returned by the injected house action path (structurally compatible with `HouseActionResult`). */
export interface HomeKitActionOutcome {
  outcome: HouseActionOutcome;
  errorCode?: HouseActionErrorCode | null;
  detail?: string | null;
}

/** Executes an action through Whombat's normal commit-then-act pipeline as the Apple Home principal. */
export type HomeKitActFn = (
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  command: HouseActionCommand,
) => Promise<HomeKitActionOutcome>;

export interface HomeKitLog {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

export interface HomeKitPairedController {
  id: string;
  isAdmin: boolean;
  publicKeyHex: string;
}

export interface HomeKitPairingInfo {
  username: string;
  pincode: string;
  setupId: string;
  /** Standard HomeKit QR setup payload (`X-HM://...`). */
  setupUri: string;
  paired: boolean;
  pairedControllers: HomeKitPairedController[];
  port: number;
}

/**
 * Low-level publishing transport for `hap-nodejs`'s `Bridge`.
 * Production uses TCP + `ciao` mDNS (requiring `bind` to scope mDNS announcements to home interfaces);
 * tests inject an in-memory transport with zero sockets.
 */
export interface HomeKitBridgeTransport {
  publish(
    bridge: Bridge,
    params: {
      identity: HomeKitIdentity;
      port: number;
      bind?: string | string[];
    },
  ): Promise<void>;
  unpublish(bridge: Bridge): Promise<void>;
  accessoryInfo(bridge: Bridge): AccessoryInfo | null;
  updateAdvertisement(bridge: Bridge): void;
  refreshConfiguration(bridge: Bridge): void;
}

export interface HomeKitBridgeOptions {
  /** Initial house state (devices, capabilities with state, rooms, temperature unit, climate limits). */
  initialHouse: HomeKitHouseSnapshot;
  /** Optional stream (or per-start stream factory) of live state changes and snapshot updates. */
  events?: HomeKitEventSource;
  /** Action executor routed through Whombat's normal action path as the Apple Home principal. */
  act: HomeKitActFn;
  /** Injected persistent store backed by the house service's sealed SQLite store. */
  storage: HomeKitStorage;
  /** Owner exposure picks and door rules. Nothing is exposed when omitted. */
  exposure?: HomeKitExposureConfig;
  /** Optional override for the bridge's display name in Apple Home (defaults to `initialHouse.houseName`). */
  bridgeName?: string;
  /** TCP port allocated from the house service's listener block (`1024..65535`, or `0` for tests). */
  port: number;
  /**
   * Home network interface name(s) or address(es) for `ciao` mDNS advertisements.
   * Required when using the default network transport; `hap-nodejs` still binds its TCP listener on
   * `0.0.0.0`/`::` and relies on the house service's firewall chain to admit home-network sources only.
   */
  bind?: string | string[];
  log?: HomeKitLog;
  /** Optional transport override (tests pass an in-memory transport so no sockets open). */
  transport?: HomeKitBridgeTransport;
}

export interface HomeKitBridge {
  /** Publishes the bridge and starts following the event stream. Returns pairing code and QR payload. */
  start(): Promise<HomeKitPairingInfo>;
  /** Stops the bridge and event subscription without erasing pairing data. */
  stop(): Promise<void>;
  /** Re-publishes with updated home-network mDNS bindings after a network move, keeping pairings. */
  rebind(bind: string | string[]): Promise<void>;
  /** Replaces the house snapshot and reconciles exposed accessories and states. */
  updateHouse(snapshot: HomeKitHouseSnapshot): void;
  /** Applies one live capability state change to its bridged accessory. */
  applyStateChange(
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    state: HouseCapabilityState,
  ): void;
  /** Updates which devices and door rules are exposed, reconciling bridged accessories live. */
  updateExposure(exposure: HomeKitExposureConfig): void;
  /** Current setup code, QR payload, port and paired controllers. */
  pairingInfo(): HomeKitPairingInfo;
  /**
   * Unpairs one controller (by id) or all controllers when omitted, preserving bridge identity and
   * identifier cache. Restarts the listener if running so revoked sessions drop immediately.
   */
  unpair(controllerId?: string): Promise<HomeKitPairingInfo>;
  /**
   * Factory-resets the bridge: stops advertising, wipes all stored pairing data and identifier cache,
   * mints a fresh MAC, pincode and setup id, and restarts if it was running.
   */
  reset(): Promise<HomeKitPairingInfo>;
  /** Currently bridged Whombat device ids. */
  exposedDeviceIds(): HouseDeviceId[];
  /** Returns the bridged hap-nodejs Accessory for a device id, or undefined if not exposed. */
  bridgedAccessory(deviceId: HouseDeviceId): Accessory | undefined;
  /** Returns the underlying hap-nodejs Bridge instance. */
  hapBridge(): Bridge;
}

/** Simple in-memory `HomeKitStorage` implementation useful for tests and standalone wiring. */
export function createMemoryHomeKitStorage(
  initial: Readonly<Record<string, string>> = {},
): HomeKitStorage & { snapshot(): Record<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get(key) {
      return map.get(key) ?? null;
    },
    set(key, value) {
      map.set(key, value);
    },
    delete(key) {
      map.delete(key);
    },
    snapshot() {
      return Object.fromEntries([...map.entries()].sort(([a], [b]) => a.localeCompare(b)));
    },
  };
}
