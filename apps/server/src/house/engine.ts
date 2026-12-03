/**
 * Unified engine interface for Whombat House: every device source (Home Assistant bridge, Victron
 * read-only engine, and future native integrations) speaks this shape to the House module.
 */
import type {
  EffectiveClimateLimits,
  HouseActionCommand,
  HouseActionOutcome,
  HouseCapabilityKind,
  HouseCapabilityMeta,
  HouseCapabilityState,
  HouseDoorKind,
  HouseEngineKind,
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
  externalAreaId: string | null;
  /** Default placement hint when newly discovered (Victron defaults to `technical`; HA uses area or `unplaced`). */
  defaultPlacement: 'room' | 'technical' | 'unplaced';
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
}

export interface EngineHealth {
  sourceId: string;
  engine: HouseEngineKind;
  connectionId: string | null;
  name: string;
  answering: boolean;
  downSince: Date | null;
}

export interface EngineActionRequest {
  sourceId: string;
  connectionId: string | null;
  expectedCallTarget: string | null;
  entityId: string | null;
  externalId: string;
  capabilityKind: HouseCapabilityKind;
  doorKind: HouseDoorKind | null;
  name: string;
  action: HouseActionCommand;
  climateLimits: EffectiveClimateLimits;
  /** House display temperature unit (the unit `action.temperature` and `climateLimits` are expressed in). */
  houseTempUnit?: HouseTempUnit;
  /** Source native temperature unit (converted to before sending `set_temperature` when it differs). */
  sourceTempUnit?: HouseTempUnit;
}

export interface EngineActionResult {
  outcome: HouseActionOutcome;
  haContextId: string | null;
  error: string | null;
}

export interface LiveCapabilityReading {
  state: HouseCapabilityState;
  /** Home Assistant context id of the last state change, when known. */
  contextId: string | null;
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
  /** Executes a control command against the source. */
  act(req: EngineActionRequest): Promise<EngineActionResult>;
}
