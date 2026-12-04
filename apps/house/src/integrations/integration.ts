// The one shape every native integration has (docs/house/plan.md, "Integrations"): what it finds on the network,
// how it is set up in steps, its instances (five Hue bridges are five instances), its devices and capabilities in
// Whombat's house model, its actions, and what it needs from the network. The house service's host
// (`src/host/`) runs instances, keeps their config sealed in the store, and answers the server; an integration never
// touches the store (only its own `ctx.store`), the socket or another integration.
import type {
  HouseActionCommand,
  HouseActionErrorCode,
  HouseActionOutcome,
  HouseCapabilityKind,
  HouseCapabilityMeta,
  HouseCapabilityState,
  HouseIntegrationId,
  HouseIntegrationSharing,
  HouseNativeDeviceIdentifiers,
  HouseNativeFound,
  HouseNativeInstancePatch,
  HouseNibeRelaySetting,
  HouseNibeRelayStatus,
  HouseSetupAnswer,
  HouseSetupErrorCode,
  HouseSetupStep,
  HouseSetupWords,
  HouseTextKey,
} from '@whombat/core';
import type { z } from 'zod';

/**
 * What the integration needs from the network. The house service opens only what its enabled integrations declare
 * (its own firewall chain ends by dropping the rest), so a need left out here doesn't work on a box.
 */
export interface NetworkNeeds {
  /** mDNS service types it browses, such as `_hue._tcp`. */
  mdns?: string[];
  /** SSDP search targets, such as `urn:schemas-upnp-org:device:ZonePlayer:1`. */
  ssdp?: string[];
  /** UDP ports it listens on (NibeGW sends to one; Motion Blinds' multicast replies), with the group if multicast. */
  udpListen?: { port: number; multicast?: string }[];
  /** True when it sends UDP broadcasts on the home network (KNX/IP search, Shelly Gen1 CoIoT). */
  udpBroadcast?: boolean;
  /** TCP or UDP ports it reaches on devices in the home network (80, 443, 502, 3671, 6053…). */
  homePorts: number[];
  /** Cloud host names it reaches on 443 (milestone 8 only; empty for local integrations). */
  cloudHosts?: string[];
  /**
   * How many ports of the house service's fixed listener block it needs (a callback server, an event push). They are
   * the integration's own, kept for good: its setups and every instance get the same ones, so an integration with
   * several instances shares them through one listener of its own that tells instances apart by path.
   */
  listenerPorts?: number;
  /** True when it uses a serial device plugged into the box (a Zigbee or Z-Wave USB stick). */
  serial?: boolean;
}

/**
 * Key-value store owned by one integration instance, kept inside the house service's own SQLite store instead of
 * loose files on disk (for libraries such as matter.js that persist operational state alongside sealed config).
 */
export interface InstanceStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** Keys starting with `prefix` (every key when omitted). */
  list(prefix?: string): Promise<string[]>;
  /** Removes every key starting with `prefix` (every key when omitted). */
  clear?(prefix?: string): Promise<void>;
}

/** Everything an integration may use while running. Tests pass a fake one (`./testing.ts`). */
export interface IntegrationContext {
  readonly log: {
    info(msg: string, fields?: Record<string, unknown>): void;
    warn(msg: string, fields?: Record<string, unknown>): void;
    error(msg: string, fields?: Record<string, unknown>): void;
  };
  /** Milliseconds since the epoch; tests move it by hand. */
  now(): number;
  setTimeout(fn: () => void, ms: number): { cancel(): void };
  setInterval(fn: () => void, ms: number): { cancel(): void };
  /** `fetch` for the home network; tests replay recorded replies through it. */
  fetch(url: string, init?: RequestInit & { timeoutMs?: number; insecureTls?: boolean }): Promise<Response>;
  /** Aborted when the instance (or a setup) stops: close sockets and stop timers then. */
  readonly signal: AbortSignal;
  /** Browses mDNS for a service type (`_hue._tcp`) for `waitMs`; the host shares one responder between integrations. */
  mdns(serviceType: string, waitMs: number): Promise<MdnsService[]>;
  /** Sends an SSDP search and collects the replies for `waitMs`. */
  ssdp(searchTarget: string, waitMs: number): Promise<SsdpReply[]>;
  /** The serial devices plugged into the box, by their stable `/dev/serial/by-id/…` paths (`network.serial` only). */
  serialDevices?(): Promise<SerialDeviceInfo[]>;
  /**
   * Opens a serial device and serves it to this instance alone on a loopback TCP port, so a library reaches it as
   * `tcp://127.0.0.1:<port>` and the house service needs no native serial addon. Closed by `close()` or the signal.
   */
  serialBridge?(
    path: string,
    options: { baudRate: number; flowControl?: boolean },
  ): Promise<{ port: number; close(): Promise<void> }>;
  /**
   * A folder of this instance's own, for a library that insists on keeping files (a Zigbee network database, a
   * Z-Wave cache). Readable only by the house service, kept in its backup, deleted with the instance. Not sealed:
   * keys and passwords belong in the config.
   */
  readonly dataDir?: string;
  /** Optional per-instance persistent key-value store provided by the host. */
  store?: InstanceStore;
  /**
   * The integration's listener ports from `WHOMBAT_HOUSE_LISTEN_PORTS` (`network.listenerPorts` of them), the same for
   * its setups and every instance, across restarts and updates.
   */
  listenerPorts?: readonly number[];
  /** The box's own address on the home network, for callback URLs; updated when the network moves. */
  localAddress?: string | null;
}

export interface SerialDeviceInfo {
  /** The stable path, `/dev/serial/by-id/usb-…`. */
  path: string;
  /** USB vendor and product ids, four lower-case hex digits each, when the device says. */
  vendorId: string | null;
  productId: string | null;
  manufacturer: string | null;
  product: string | null;
  serialNumber: string | null;
}

export interface MdnsService {
  /** The instance name (`Hue Bridge - 1A2B3C`). */
  name: string;
  host: string;
  addresses: string[];
  port: number;
  txt: Record<string, string>;
}

export interface SsdpReply {
  /** The device description's URL (`LOCATION`). */
  location: string;
  usn: string;
  st: string;
  server: string | null;
  /** The address the reply came from. */
  address: string;
}

/** One capability of a native device: the same shape the server's engines report (`apps/server/src/house/engine.ts`). */
export interface NativeCapability {
  /** Stable within the instance across restarts (a Hue light's id + `on`, a KNX group address). */
  key: string;
  kind: HouseCapabilityKind;
  name: string;
  readOnly: boolean;
  meta: Partial<HouseCapabilityMeta>;
  /** Exact Home Assistant entity `unique_id`s for this capability when moving off Home Assistant. */
  haUniqueIds?: string[];
  /** Device channel number when it ends Home Assistant's `unique_id`. */
  channel?: number;
  /** Numeric register/coil address in the device's protocol table (e.g. Nibe coil `40004`). */
  registerAddress?: number;
}

export interface NativeDevice {
  /** Stable within the instance across restarts and renames (a Hue device id, a Shelly MAC). */
  key: string;
  name: string;
  manufacturer: string | null;
  model: string | null;
  /** The room or zone the hub itself names, as a hint for placing it. */
  suggestedRoom: string | null;
  /** Hardware or protocol identifiers for strict matching when moving off Home Assistant. */
  identifiers?: HouseNativeDeviceIdentifiers;
  capabilities: NativeCapability[];
}

/** Why an instance stopped answering: `auth_revoked` when the hub or device refused the saved key or pairing. */
export type InstanceHealthReason = 'unreachable' | 'auth_revoked';

/** What an instance tells the host while it runs. */
export interface InstanceEvents {
  /** The full device list changed (a light was added to the bridge, a KNX project was imported again). */
  devices(devices: NativeDevice[]): void;
  /** One capability's state changed. `lastChanged` is the device's own time when it says, else the host's. */
  state(deviceKey: string, capabilityKey: string, state: HouseCapabilityState): void;
  /** The hub or device answers again, or stopped answering; `auth_revoked` when it refused the saved key or pairing. */
  health(answering: boolean, reason?: InstanceHealthReason): void;
  /** A button or event was pressed (a Hue dimmer, a DoorBird ring): the trigger for house automations later. */
  event?(deviceKey: string, capabilityKey: string, event: { kind: string; at: number }): void;
  /**
   * The instance's whole config changed (a new address, a new peer, a new counter). Latest wins and is never dropped:
   * the host may coalesce a burst but always stores the last one before the instance starts again. The host validates
   * it with `configSchema`, keeps the instance's identity and re-seals it. Send one update per lasting change, not one
   * per key a library writes.
   */
  config?(config: unknown): void;
}

export interface NativeActionRequest {
  deviceKey: string;
  capabilityKey: string;
  kind: HouseCapabilityKind;
  /** Already checked and resolved by the server (permissions, climate limits, rounding to the device's step). */
  action: HouseActionCommand;
  /**
   * Milliseconds since the epoch: the action may start only before it (10 s after the person asked for a door, 20 s
   * for anything else). `signal` aborts then. Send a command at most once and never after the signal: the person has
   * been told "not confirmed" by then. A throw, or an answer that doesn't fit, counts as `not_confirmed` (the command
   * may have reached the device); answer `failed` yourself only when you know nothing was sent.
   */
  notAfter: number;
  signal: AbortSignal;
}

export interface NativeActionResult {
  outcome: HouseActionOutcome;
  errorCode: HouseActionErrorCode | null;
  /** The device's own refusal text, shown under More detail. */
  detail: string | null;
}

/** An instance setup's answer. `done.config` is the instance's whole new config, stored by the host before it answers
 * "done" (null when unchanged); it names the device it added in `title`. */
export type InstanceSetupResult =
  | { kind: 'step'; step: HouseSetupStep; state: unknown; words?: HouseSetupWords }
  | {
      kind: 'error';
      errorCode: HouseSetupErrorCode;
      /** A catalog key with plain-language guidance, shown with the error. */
      hintKey?: HouseTextKey;
      detail: string | null;
      step: HouseSetupStep | null;
      state: unknown;
      words?: HouseSetupWords;
    }
  | { kind: 'done'; config: unknown | null; title: string };

export interface IntegrationInstance {
  /** The devices as last read; the host asks again after `events.devices`. */
  devices(): NativeDevice[];
  /** The state as last heard, or null when nothing was heard yet. */
  stateOf(deviceKey: string, capabilityKey: string): HouseCapabilityState | null;
  act(req: NativeActionRequest): Promise<NativeActionResult>;
  /** A camera capability's still picture (a DoorBird's camera), or null when the device has none right now. */
  still?(
    deviceKey: string,
    capabilityKey: string,
  ): Promise<{ contentType: string; bytes: Uint8Array } | null>;
  /**
   * For a `single` integration: adds a device to the running instance (a pairing window, an inclusion). The same turns
   * as the definition's setup. `signal` aborts when the person cancels or leaves: close any window you opened.
   */
  beginSetup?(
    from: { found: HouseNativeFound | null; host: string | null },
    signal: AbortSignal,
  ): Promise<InstanceSetupResult>;
  continueSetup?(state: unknown, answer: HouseSetupAnswer, signal: AbortSignal): Promise<InstanceSetupResult>;
  /**
   * Removes one device within `signal` (the host aborts after 30 s). `unpaired`: the device let go of Whombat.
   * `forgotten`: removed here only, the device may still list Whombat (the person is told to reset it). `refused`: this
   * key can't be removed on its own (a light behind a bridge: remove the bridge).
   */
  removeDevice?(
    deviceKey: string,
    signal: AbortSignal,
  ): Promise<{ outcome: 'unpaired' | 'forgotten' } | { outcome: 'refused'; detail: string | null }>;
  /** Close sockets, stop timers. The host also aborts the context's signal. */
  /** Optional live non-secret runtime metadata exposed on `HouseServiceInstanceInfo` (e.g. NibeGW relay status). */
  statusMeta?(): { relayStatus?: HouseNibeRelayStatus | null };
  stop(): Promise<void>;
}

/**
 * The answer to one setup turn: the next step, a refusal (with the step to try again), or the finished config. `words`
 * is the English for the turn's own keys, which an app older than the integration shows instead of a plain line.
 */
export type SetupResult<Config> =
  | { kind: 'step'; step: HouseSetupStep; state: unknown; words?: HouseSetupWords }
  | {
      kind: 'error';
      errorCode: HouseSetupErrorCode;
      /** A catalog key with plain-language guidance (`hue.update_bridge`), shown with the error. */
      hintKey?: HouseTextKey;
      detail: string | null;
      step: HouseSetupStep | null;
      state: unknown;
      words?: HouseSetupWords;
    }
  | { kind: 'done'; config: Config; title: string; uniqueKey: string };

export interface IntegrationDefinition<Config> {
  id: HouseIntegrationId;
  /** Raised when the config's shape changes; `migrateConfig` takes every older one. */
  configVersion: number;
  sharing: HouseIntegrationSharing;
  network: NetworkNeeds;
  /** At most one instance per box; once it runs, later setups go to the running instance's `beginSetup`. */
  single?: boolean;
  /** The instance's config as stored (sealed as a whole, since keys and passwords live in it). */
  configSchema: z.ZodType<Config>;
  migrateConfig?(fromVersion: number, config: unknown): Config;
  /** Finds things on the home network; the host merges what every integration found. */
  discover?(ctx: IntegrationContext): Promise<HouseNativeFound[]>;
  /** Starts setting up from something found, or from an address a person typed. */
  beginSetup(
    ctx: IntegrationContext,
    from: { found: HouseNativeFound | null; host: string | null },
  ): Promise<SetupResult<Config>>;
  /** The next turn, with the state the previous turn returned. */
  continueSetup(
    ctx: IntegrationContext,
    state: unknown,
    answer: HouseSetupAnswer,
  ): Promise<SetupResult<Config>>;
  start(ctx: IntegrationContext, config: Config, events: InstanceEvents): Promise<IntegrationInstance>;
  /**
   * Runs after the instance's `stop()` when the person removes the integration: unpair what can be unpaired, in
   * parallel, within `ctx.signal` (the host aborts after 30 s). Never keep a socket or port after the signal.
   */
  remove?(ctx: IntegrationContext, config: Config): Promise<void>;
  /** Optional non-secret public instance metadata exposed on `HouseServiceInstanceInfo` (e.g. NibeGW gateway & relay). */
  instanceMeta?(config: Config): {
    protocol?: string | null;
    gatewayHost?: string | null;
    relay?: HouseNibeRelaySetting | null;
  };
  /** Optional live config patch handler (e.g. toggling NibeGW read-only relay or calibrating KNX setpoint shifts). */
  configureConfig?(config: Config, patch: HouseNativeInstancePatch): Config;
  /** Every catalog key its setup steps use (`hue.press_link`…), so the apps' catalogs can be checked against it. */
  textKeys: readonly string[];
}

/** Erases the config type so the host can keep every integration in one list. */
export type AnyIntegration = IntegrationDefinition<unknown>;

export function defineIntegration<Config>(def: IntegrationDefinition<Config>): AnyIntegration {
  return def as unknown as AnyIntegration;
}
