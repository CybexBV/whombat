/**
 * Unified engine interface for Whombat House: every device source (Home Assistant bridge, Victron
 * read-only engine, and future native integrations) speaks this shape to the House module.
 */
import type {
  HouseActionCommand,
  HouseActionErrorCode,
  HouseActionOutcome,
  HouseCapabilityKind,
  HouseCapabilityMeta,
  HouseCapabilityState,
  HouseClimateLimits,
  HouseDoorKind,
  HouseEngineKind,
  HouseHaEnergyPrefs,
  HouseNameKey,
  HouseServiceDeadline,
  HouseSourceDownReason,
  HouseSummaryLine,
  HouseTempUnit,
} from '@whombat/core';

export interface DiscoveredGroup {
  externalFloorId: string;
  name: string;
  position: number;
}

export interface DiscoveredRoom {
  externalAreaId: string;
  externalFloorId: string | null;
  name: string;
  icon: string | null;
  position: number;
}

export interface DiscoveredCapability {
  externalId: string;
  deviceExternalId: string | null;
  entityId: string | null;
  unregistered: boolean;
  ambiguous: boolean;
  kind: HouseCapabilityKind;
  name: string;
  readOnly: boolean;
  meta: HouseCapabilityMeta;
  position: number;
}

export interface DiscoveredDevice {
  externalId: string;
  deviceExternalId: string | null;
  entityId: string | null;
  unregistered: boolean;
  ambiguous: boolean;
  name: string;
  /** Semantic key when Whombat named this device itself (e.g. Victron flow / GX kind). */
  nameKey?: HouseNameKey | null;
  /** Optional number when Whombat numbered identical default devices (e.g. "Solar charger 1" -> 1). */
  nameNumber?: number | null;
  externalAreaId: string | null;
  /** Default placement hint when newly discovered (Victron defaults to `technical`; HA uses area or `unplaced`). */
  defaultPlacement: 'room' | 'technical' | 'unplaced';
  /** Home Assistant device registry identifiers/connections/serial captured for strict move matching. */
  haIdentifiers?: [string, string][];
  haConnections?: [string, string][];
  haSerialNumber?: string | null;
  capabilities: DiscoveredCapability[];
}

export interface DiscoveredPerson {
  haUserId: string;
  haPersonEntityId: string | null;
  haName: string;
}

export interface EngineDiscovery {
  /** True only when the source answered completely; false proves nothing about missing devices. */
  complete: boolean;
  groups: DiscoveredGroup[];
  rooms: DiscoveredRoom[];
  devices: DiscoveredDevice[];
  people: DiscoveredPerson[];
  temperatureUnit: HouseTempUnit;
  /** Primary Home Assistant `weather.*` entity id when present, persisted across restarts. */
  weatherEntityId?: string | null;
  /** Home Assistant's own energy setup: null when it has none, absent when it wasn't read this time. */
  energyPrefs?: HouseHaEnergyPrefs | null;
}

export interface EngineHealth {
  sourceId: string;
  engine: HouseEngineKind;
  connectionId: string | null;
  name: string;
  answering: boolean;
  downSince: Date | null;
  reason?: HouseSourceDownReason | null;
}

export interface EngineActionRequest {
  sourceId: string;
  connectionId: string | null;
  expectedCallTarget: string | null;
  entityId: string | null;
  externalId: string;
  capabilityKind: HouseCapabilityKind;
  capabilityMeta?: HouseCapabilityMeta;
  doorKind: HouseDoorKind | null;
  name: string;
  action: HouseActionCommand;
  /** Device-level member climate limits (in their own stored unit). */
  deviceClimateLimits?: HouseClimateLimits | null;
  /** House-level member climate limits (in their own stored unit). */
  houseClimateLimits?: HouseClimateLimits | null;
  /** True when acting as the box owner (member limits do not restrict the owner). */
  isOwner?: boolean;
  /** House display temperature unit (the unit `action.temperature` is expressed in). */
  houseTempUnit?: HouseTempUnit;
  /** Source native temperature unit (converted to before sending `set_temperature` when it differs). */
  sourceTempUnit?: HouseTempUnit;
  /**
   * A house automation turning a valve or siren on: when it should go off. The house service keeps it with the action
   * (other engines ignore it), so the device still goes off while the server is down.
   */
  deadline?: HouseServiceDeadline;
}

export interface EngineActionResult {
  outcome: HouseActionOutcome;
  haContextId: string | null;
  errorCode: HouseActionErrorCode | null;
  /** Source's own refusal text (e.g. Home Assistant's error message), shown under More detail. */
  detail: string | null;
}

export interface LiveCapabilityReading {
  state: HouseCapabilityState;
  /** Home Assistant context id of the last state change, when known. */
  contextId: string | null;
}

/** Discrete event emitted by an engine (e.g. a Protect doorbell ring or smart detection). */
export interface HouseEngineEvent {
  externalId: string;
  eventKind: string;
  at: number;
  contextId?: string | null;
}

export interface EngineCameraStill {
  bytes: Buffer | Uint8Array;
  contentType?: string | null;
}

export interface HouseEngine {
  readonly kind: HouseEngineKind;
  readonly readOnly: boolean;
  /** Reads the full layout/devices from the source. */
  discover(sourceId: string, connectionId: string | null): Promise<EngineDiscovery>;
  /** Current health of a source (answering or down since when). */
  health(sourceId: string): EngineHealth | null;
  /** Current live state for one capability, keyed by externalId or entityId. */
  stateOf(
    sourceId: string,
    lookup: {
      externalId: string;
      entityId: string | null;
      kind: HouseCapabilityKind;
      meta: HouseCapabilityMeta;
    },
  ): LiveCapabilityReading | null;
  /** Optional grid power figure (provided by Victron). */
  gridPower?(sourceId: string): HouseSummaryLine['gridPower'];
  /** Optional outside weather fallback (provided by Home Assistant when no box place is set). */
  weather?(sourceId: string): HouseSummaryLine['outsideWeather'];
  /** Optional camera still reader (Home Assistant `camera_proxy`, UniFi Protect snapshot, native `still`). */
  still?(
    sourceId: string,
    lookup: {
      connectionId: string | null;
      externalId: string;
      deviceExternalId: string | null;
      entityId: string | null;
    },
  ): Promise<EngineCameraStill | null>;
  /** Executes a control command against the source. */
  act(req: EngineActionRequest): Promise<EngineActionResult>;
}
