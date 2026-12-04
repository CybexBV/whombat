/**
 * Read-only UniFi Protect engine for Whombat House: wraps the server's Protect kind
 * (`protectSnapshot` / `protectFreshSnapshot`) and live WebSocket event stream (`protect-events.ts`)
 * so cameras, doorbells, motion, smart detections, contact/leak sensors, and floodlights feed House
 * live views, automations, the alarm, Apple Home, and history, and so Home Assistant's `unifiprotect`
 * devices can move onto Protect keeping their Whombat ids.
 */
import type {
  HouseCapabilityMeta,
  HouseCapabilityState,
  HouseNameKey,
  HouseNativeDeviceIdentifiers,
  HouseServiceNativeDevice,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import { externalEffect } from '../commit/scope';
import { signedConnectionFetch } from '../connections/http';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections } from '../db/schema/index';
import type { Services } from '../services';
import { IMAGE_DEADLINE_MS, IMAGE_MAX_BYTES } from '../things/images';
import {
  type ProtectCamera,
  type ProtectSensor,
  type ProtectSnapshot,
  protectFreshSnapshot,
  protectSnapshot,
} from '../things/kinds/home/protect';
import {
  onProtectStreamConnected,
  onProtectStreamEvent,
  type ProtectStreamEvent,
} from '../things/kinds/home/protect-events';
import type {
  DiscoveredCapability,
  DiscoveredDevice,
  EngineActionRequest,
  EngineActionResult,
  EngineCameraStill,
  EngineDiscovery,
  EngineHealth,
  HouseEngine,
  HouseEngineEvent,
  LiveCapabilityReading,
} from './engine';

const POLL_TTL_MS = 15_000;
const PROTECT_EVENT_DEDUPE_MAX = 2048;
/** Small skew buffer so a poll returning the same ring already delivered live never double-fires. */
const RING_POLL_SKEW_MS = 2_000;
const PROTECT_CAMERA_PREFIX = 'protect:camera:';
const PROTECT_SENSOR_PREFIX = 'protect:sensor:';
const PROTECT_LIGHT_PREFIX = 'protect:light:';
const PROTECT_CAMERA_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** Protect smart-detection wire names normalized to the same event kinds House automations use. */
const PROTECT_SMART_KIND: Readonly<Record<string, string>> = Object.freeze({
  person: 'person',
  vehicle: 'vehicle',
  animal: 'animal',
  package: 'package',
  licensePlate: 'license_plate',
  face: 'face',
  alrmSmoke: 'smoke',
  smoke_cmonx: 'smoke',
  alrmCmonx: 'co',
  alrmGlassBreak: 'glass',
  alrmSiren: 'siren',
  alrmBabyCry: 'baby_cry',
  alrmSpeak: 'speak',
  alrmBark: 'bark',
  alrmBurglar: 'burglar',
  alrmCarHorn: 'car_horn',
});

export type ProtectReader = (
  services: Services,
  row: CatalogConnectionRow,
  now: Date,
) => Promise<ProtectSnapshot>;

export type ProtectStillFetcher = (
  services: Services,
  row: CatalogConnectionRow,
  cameraId: string,
) => Promise<EngineCameraStill | null>;

export interface ProtectEngineCallbacks {
  onStateChanged?: (sourceId: string, changedExternalIds: string[]) => void;
  onEvent?: (sourceId: string, event: HouseEngineEvent) => void;
  onHealthChanged?: (sourceId: string) => void;
}

interface LiveOverlay {
  state: HouseCapabilityState;
  atMs: number;
  contextId: string | null;
  /** Event-only readings (`:ring`, `:detection`) keep their last timestamp across polls. */
  stickyEvent?: boolean;
}

interface ProtectSourceState {
  sourceId: string;
  connectionId: string;
  name: string;
  lastRead: ProtectSnapshot | null;
  lastTriedAt: number;
  answering: boolean;
  downSince: Date | null;
  hasBaseline: boolean;
  readings: Map<string, LiveCapabilityReading>;
  overlays: Map<string, LiveOverlay>;
  seenEventKeys: Set<string>;
  lastEmittedRingAtMs: Map<string, number>;
}

/** Normalizes a Protect smart-detection type name (video or audio) into a stable lowercase event kind. */
export function normalizeProtectSmartKind(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const mapped = PROTECT_SMART_KIND[trimmed];
  if (mapped) return mapped;
  return trimmed.toLowerCase();
}

function capMeta(
  deviceClass: string | null,
  matter = true,
  extra?: { unit?: string | null; nameKey?: HouseNameKey | null; isContact?: boolean },
): HouseCapabilityMeta {
  return {
    deviceClass,
    unit: extra?.unit ?? null,
    min: null,
    max: null,
    step: null,
    matter,
    ...(extra?.nameKey ? { nameKey: extra.nameKey } : {}),
    ...(extra?.isContact ? { isContact: true } : {}),
  };
}

function sensorDeviceClass(mountType: string | null): string {
  switch (mountType?.toLowerCase()) {
    case 'door':
      return 'door';
    case 'garage':
      return 'garage_door';
    case 'window':
      return 'window';
    case 'leak':
      return 'moisture';
    default:
      return 'opening';
  }
}

function isLeakMount(sensor: Pick<ProtectSensor, 'mountType'>): boolean {
  return sensor.mountType?.toLowerCase() === 'leak';
}

function cameraSupportsSmartDetections(cam: ProtectCamera): boolean {
  return cam.smartDetectTypes === undefined || cam.smartDetectTypes.length > 0;
}

function sensorLeakState(sensor: ProtectSensor): boolean {
  if (typeof sensor.leakDetected === 'boolean') return sensor.leakDetected;
  return sensor.leakDetectedAt != null;
}

function protectIdentifiersFor(
  rawId: string,
  mac: string | null | undefined,
  nvrId: string | null | undefined,
): HouseNativeDeviceIdentifiers {
  const uniqueIds = new Set<string>([rawId]);
  if (nvrId) uniqueIds.add(`${nvrId}_${rawId}`);
  const macs: string[] = [];
  if (mac?.trim()) {
    macs.push(mac.trim());
    const cleanMac = mac
      .trim()
      .replace(/[^a-f0-9]/gi, '')
      .toLowerCase();
    if (cleanMac.length === 12) uniqueIds.add(cleanMac);
  }
  return {
    ...(macs.length ? { macs } : {}),
    uniqueIds: [...uniqueIds],
  };
}

async function fetchProtectCameraStill(
  services: Services,
  row: CatalogConnectionRow,
  cameraId: string,
): Promise<EngineCameraStill | null> {
  const url = `${row.baseUrl.replace(/\/+$/, '')}/v1/cameras/${encodeURIComponent(cameraId)}/snapshot?highQuality=false`;
  const res = await externalEffect(
    'house.image',
    () =>
      signedConnectionFetch(
        services,
        row,
        {
          method: 'GET',
          url,
          headers: { Accept: 'image/webp,image/png,image/jpeg' },
        },
        { maxBytes: IMAGE_MAX_BYTES, deadlineMs: IMAGE_DEADLINE_MS },
      ),
    { idempotent: true },
  );
  if (res.status < 200 || res.status >= 300 || res.body.length === 0) return null;
  return {
    bytes: res.body,
    contentType: res.headers['content-type'] ?? null,
  };
}

/** Converts a `ProtectSnapshot` into House devices and read-only capabilities. Pure. */
export function mapProtectSnapshot(snapshot: ProtectSnapshot): DiscoveredDevice[] {
  const out: DiscoveredDevice[] = [];

  for (const cam of snapshot.cameras) {
    const ext = `${PROTECT_CAMERA_PREFIX}${cam.id}`;
    const caps: DiscoveredCapability[] = [
      {
        externalId: ext,
        deviceExternalId: ext,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: 'camera',
        name: cam.name.slice(0, 120),
        readOnly: true,
        meta: capMeta(cam.doorbell ? 'doorbell' : null, true),
        position: 0,
      },
      {
        externalId: `${ext}:motion`,
        deviceExternalId: ext,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: 'binary',
        name: 'Motion',
        readOnly: true,
        meta: capMeta('motion', true, { nameKey: 'motion' }),
        position: 1,
      },
    ];
    let pos = 2;
    if (cam.doorbell) {
      caps.push({
        externalId: `${ext}:ring`,
        deviceExternalId: ext,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: 'button',
        name: 'Doorbell',
        readOnly: true,
        meta: capMeta('doorbell', true, { nameKey: 'doorbell' }),
        position: pos++,
      });
    }
    if (cameraSupportsSmartDetections(cam)) {
      caps.push({
        externalId: `${ext}:detection`,
        deviceExternalId: ext,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: 'button',
        name: 'Smart detection',
        readOnly: true,
        meta: capMeta('detection', false, { nameKey: 'smart_detection' }),
        position: pos++,
      });
    }
    out.push({
      externalId: ext,
      deviceExternalId: ext,
      entityId: null,
      unregistered: false,
      ambiguous: false,
      name: cam.name.slice(0, 120),
      externalAreaId: null,
      defaultPlacement: 'unplaced',
      capabilities: caps,
    });
  }

  for (const sensor of snapshot.sensors ?? []) {
    const devExt = `${PROTECT_SENSOR_PREFIX}${sensor.id}`;
    const leakOnly = isLeakMount(sensor);
    const caps: DiscoveredCapability[] = [
      {
        externalId: `${devExt}:state`,
        deviceExternalId: devExt,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: 'binary',
        name: sensor.name.slice(0, 120),
        readOnly: true,
        meta: leakOnly
          ? capMeta('moisture', true, { nameKey: 'water_leak' })
          : capMeta(sensorDeviceClass(sensor.mountType), true, { isContact: true }),
        position: 0,
      },
      {
        externalId: `${devExt}:battery`,
        deviceExternalId: devExt,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: 'binary',
        name: `${sensor.name} battery`.slice(0, 120),
        readOnly: true,
        meta: capMeta('battery', false, { nameKey: 'low_battery' }),
        position: 1,
      },
    ];
    let pos = 2;
    if (typeof sensor.motionDetected === 'boolean') {
      caps.push({
        externalId: `${devExt}:motion`,
        deviceExternalId: devExt,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: 'binary',
        name: 'Motion',
        readOnly: true,
        meta: capMeta('motion', true, { nameKey: 'motion' }),
        position: pos++,
      });
    }
    if (!leakOnly && typeof sensor.leakDetected === 'boolean') {
      caps.push({
        externalId: `${devExt}:leak`,
        deviceExternalId: devExt,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: 'binary',
        name: 'Water leak',
        readOnly: true,
        meta: capMeta('moisture', true, { nameKey: 'water_leak' }),
        position: pos++,
      });
    }
    if (typeof sensor.temperatureC === 'number') {
      caps.push({
        externalId: `${devExt}:temperature`,
        deviceExternalId: devExt,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: 'sensor',
        name: 'Temperature',
        readOnly: true,
        meta: capMeta('temperature', false, { unit: '°C', nameKey: 'temperature' }),
        position: pos++,
      });
    }
    if (typeof sensor.humidityPct === 'number') {
      caps.push({
        externalId: `${devExt}:humidity`,
        deviceExternalId: devExt,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: 'sensor',
        name: 'Humidity',
        readOnly: true,
        meta: capMeta('humidity', false, { unit: '%', nameKey: 'humidity' }),
        position: pos++,
      });
    }
    if (typeof sensor.illuminanceLux === 'number') {
      caps.push({
        externalId: `${devExt}:illuminance`,
        deviceExternalId: devExt,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: 'sensor',
        name: 'Illuminance',
        readOnly: true,
        meta: capMeta('illuminance', false, { unit: 'lx', nameKey: 'illuminance' }),
        position: pos++,
      });
    }
    out.push({
      externalId: devExt,
      deviceExternalId: devExt,
      entityId: null,
      unregistered: false,
      ambiguous: false,
      name: sensor.name.slice(0, 120),
      externalAreaId: null,
      defaultPlacement: 'unplaced',
      capabilities: caps,
    });
  }

  for (const light of snapshot.lights ?? []) {
    const ext = `${PROTECT_LIGHT_PREFIX}${light.id}`;
    const caps: DiscoveredCapability[] = [
      {
        externalId: ext,
        deviceExternalId: ext,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: 'light',
        name: light.name.slice(0, 120),
        readOnly: true,
        meta: capMeta(null, true),
        position: 0,
      },
    ];
    if (typeof light.motionDetected === 'boolean') {
      caps.push({
        externalId: `${ext}:motion`,
        deviceExternalId: ext,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: 'binary',
        name: 'Motion',
        readOnly: true,
        meta: capMeta('motion', true, { nameKey: 'motion' }),
        position: 1,
      });
    }
    out.push({
      externalId: ext,
      deviceExternalId: ext,
      entityId: null,
      unregistered: false,
      ambiguous: false,
      name: light.name.slice(0, 120),
      externalAreaId: null,
      defaultPlacement: 'unplaced',
      capabilities: caps,
    });
  }

  return out;
}

/**
 * Converts a `ProtectSnapshot` into move-matching descriptors with strict hardware/Protect identifiers
 * and exact Protect capability `externalId`s. Pure.
 */
export function mapProtectMoveDevices(snapshot: ProtectSnapshot): HouseServiceNativeDevice[] {
  const discovered = mapProtectSnapshot(snapshot);
  const byExt = new Map(discovered.map((d) => [d.externalId, d]));
  const out: HouseServiceNativeDevice[] = [];
  const pushDevice = (ext: string, rawId: string, mac: string | null | undefined): void => {
    const dev = byExt.get(ext);
    if (!dev) return;
    out.push({
      key: dev.externalId,
      name: dev.name,
      manufacturer: 'Ubiquiti',
      model: null,
      suggestedRoom: null,
      identifiers: protectIdentifiersFor(rawId, mac, snapshot.nvrId),
      capabilities: dev.capabilities.map((cap) => ({
        key: cap.externalId,
        kind: cap.kind,
        name: cap.name,
        readOnly: cap.readOnly,
        meta: cap.meta,
      })),
    });
  };

  for (const cam of snapshot.cameras) {
    pushDevice(`${PROTECT_CAMERA_PREFIX}${cam.id}`, cam.id, cam.mac);
  }
  for (const sensor of snapshot.sensors ?? []) {
    pushDevice(`${PROTECT_SENSOR_PREFIX}${sensor.id}`, sensor.id, sensor.mac);
  }
  for (const light of snapshot.lights ?? []) {
    pushDevice(`${PROTECT_LIGHT_PREFIX}${light.id}`, light.id, light.mac);
  }
  return out;
}

function readingsFromSnapshot(snapshot: ProtectSnapshot, stale: boolean): Map<string, LiveCapabilityReading> {
  const out = new Map<string, LiveCapabilityReading>();
  const put = (ext: string, state: HouseCapabilityState) => {
    out.set(ext, { state, contextId: null });
  };

  for (const cam of snapshot.cameras) {
    const ext = `${PROTECT_CAMERA_PREFIX}${cam.id}`;
    const connected = cam.state === 'CONNECTED';
    put(ext, { available: connected, stale, lastChanged: null });
    put(`${ext}:motion`, {
      available: connected,
      stale,
      lastChanged: cam.lastMotionAt?.toISOString() ?? null,
      on: cam.motionDetected ?? false,
    });
    if (cam.doorbell) {
      const ringIso = cam.lastRingAt?.toISOString() ?? null;
      put(`${ext}:ring`, {
        available: connected,
        stale,
        lastChanged: ringIso,
        ...(ringIso ? { lastPressedAt: ringIso } : {}),
      });
    }
    if (cameraSupportsSmartDetections(cam)) {
      put(`${ext}:detection`, {
        available: connected,
        stale,
        lastChanged: null,
      });
    }
  }

  for (const sensor of snapshot.sensors ?? []) {
    const devExt = `${PROTECT_SENSOR_PREFIX}${sensor.id}`;
    const connected = sensor.state === 'CONNECTED';
    if (isLeakMount(sensor)) {
      put(`${devExt}:state`, {
        available: connected,
        stale,
        lastChanged: sensor.leakDetectedAt?.toISOString() ?? null,
        on: sensorLeakState(sensor),
      });
    } else {
      put(`${devExt}:state`, {
        available: connected,
        stale,
        lastChanged: sensor.openStatusChangedAt?.toISOString() ?? null,
        on: sensor.opened ?? false,
        contactOpen: sensor.opened,
      });
    }
    put(`${devExt}:battery`, {
      available: connected,
      stale,
      lastChanged: null,
      on: sensor.lowBattery,
    });
    if (typeof sensor.motionDetected === 'boolean') {
      put(`${devExt}:motion`, {
        available: connected,
        stale,
        lastChanged: sensor.motionDetectedAt?.toISOString() ?? null,
        on: sensor.motionDetected,
      });
    }
    if (!isLeakMount(sensor) && typeof sensor.leakDetected === 'boolean') {
      put(`${devExt}:leak`, {
        available: connected,
        stale,
        lastChanged: sensor.leakDetectedAt?.toISOString() ?? null,
        on: sensorLeakState(sensor),
      });
    }
    if (typeof sensor.temperatureC === 'number') {
      put(`${devExt}:temperature`, {
        available: connected,
        stale,
        lastChanged: null,
        temperature: sensor.temperatureC,
        value: sensor.temperatureC,
        unit: '°C',
      });
    }
    if (typeof sensor.humidityPct === 'number') {
      put(`${devExt}:humidity`, {
        available: connected,
        stale,
        lastChanged: null,
        value: sensor.humidityPct,
        unit: '%',
      });
    }
    if (typeof sensor.illuminanceLux === 'number') {
      put(`${devExt}:illuminance`, {
        available: connected,
        stale,
        lastChanged: null,
        value: sensor.illuminanceLux,
        unit: 'lx',
      });
    }
  }

  for (const light of snapshot.lights ?? []) {
    const ext = `${PROTECT_LIGHT_PREFIX}${light.id}`;
    const connected = light.state === 'CONNECTED';
    put(ext, { available: connected, stale, lastChanged: null, on: light.on });
    if (typeof light.motionDetected === 'boolean') {
      put(`${ext}:motion`, {
        available: connected,
        stale,
        lastChanged: light.lastMotionAt?.toISOString() ?? null,
        on: light.motionDetected,
      });
    }
  }

  return out;
}

function rememberDedupe(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  if (seen.size > PROTECT_EVENT_DEDUPE_MAX) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return true;
}

function stateDiffers(prev: LiveCapabilityReading | undefined, next: LiveCapabilityReading): boolean {
  if (!prev) return true;
  return JSON.stringify(prev.state) !== JSON.stringify(next.state);
}

export class ProtectHouseEngine implements HouseEngine {
  readonly kind = 'protect' as const;
  readonly readOnly = true;

  readonly #sources = new Map<string, ProtectSourceState>();
  readonly #customReader: ProtectReader | null;
  readonly #callbacks: ProtectEngineCallbacks;
  #stopEvents: (() => void) | null = null;
  #stopConnected: (() => void) | null = null;
  #closed = false;

  constructor(
    private readonly services: Services,
    reader?: ProtectReader,
    private readonly stillFetcher: ProtectStillFetcher = fetchProtectCameraStill,
    callbacks: ProtectEngineCallbacks = {},
  ) {
    this.#customReader = reader ?? null;
    this.#callbacks = callbacks;
    this.#stopEvents = onProtectStreamEvent(services, (connectionId, event) => {
      if (this.#closed) return;
      this.handleStreamEvent(connectionId, event);
    });
    this.#stopConnected = onProtectStreamConnected(services, (connectionId) => {
      if (this.#closed) return;
      void this.handleStreamConnected(connectionId).catch((err) => {
        this.services.log.warn(
          { connectionId, err: err instanceof Error ? err.message : String(err) },
          'house protect reconnect refresh failed',
        );
      });
    });
  }

  #ensureSource(sourceId: string, connectionId: string, name: string): ProtectSourceState {
    let st = this.#sources.get(sourceId);
    if (!st) {
      st = {
        sourceId,
        connectionId,
        name,
        lastRead: null,
        lastTriedAt: 0,
        answering: true,
        downSince: null,
        hasBaseline: false,
        readings: new Map(),
        overlays: new Map(),
        seenEventKeys: new Set(),
        lastEmittedRingAtMs: new Map(),
      };
      this.#sources.set(sourceId, st);
    } else {
      st.connectionId = connectionId;
      st.name = name;
    }
    return st;
  }

  /** Registers an active Protect source synchronously so stream events reach it before the first poll completes. */
  attachSource(sourceId: string, connectionId: string, name: string): void {
    this.#ensureSource(sourceId, connectionId, name);
  }

  async #loadConnection(connectionId: string): Promise<CatalogConnectionRow | null> {
    const [row] = await this.services.db
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, connectionId));
    return row ?? null;
  }

  async #readSnapshot(row: CatalogConnectionRow, now: Date, force: boolean): Promise<ProtectSnapshot> {
    if (this.#customReader) return this.#customReader(this.services, row, now);
    return force ? protectFreshSnapshot(this.services, row, now) : protectSnapshot(this.services, row, now);
  }

  #applySnapshot(st: ProtectSourceState, read: ProtectSnapshot, pollStartedAt: number): void {
    const hadBaseline = st.hasBaseline;
    const prevAnswering = st.answering;
    st.lastRead = read;
    st.answering = true;
    st.downSince = null;
    st.hasBaseline = true;

    const freshReadings = readingsFromSnapshot(read, false);
    const merged = new Map<string, LiveCapabilityReading>();

    for (const [ext, fresh] of freshReadings) {
      const overlay = st.overlays.get(ext);
      if (!overlay) {
        merged.set(ext, fresh);
        continue;
      }
      // Never let an in-flight poll that started before a live stream event roll back that event.
      if (pollStartedAt < overlay.atMs) {
        merged.set(ext, {
          state: { ...overlay.state, stale: false },
          contextId: overlay.contextId,
        });
        continue;
      }
      if (overlay.stickyEvent) {
        // Polls do not carry the latest smart detection (or may lag a recent ring), so keep the newer timestamp/value.
        const freshPressed = fresh.state.lastPressedAt ? Date.parse(fresh.state.lastPressedAt) : 0;
        const overlayPressed = overlay.state.lastPressedAt ? Date.parse(overlay.state.lastPressedAt) : 0;
        if (overlayPressed >= freshPressed) {
          merged.set(ext, {
            state: {
              ...fresh.state,
              ...(overlay.state.lastPressedAt ? { lastPressedAt: overlay.state.lastPressedAt } : {}),
              ...(overlay.state.lastChanged ? { lastChanged: overlay.state.lastChanged } : {}),
              ...(overlay.state.value !== undefined ? { value: overlay.state.value } : {}),
            },
            contextId: overlay.contextId,
          });
          continue;
        }
      }
      st.overlays.delete(ext);
      merged.set(ext, fresh);
    }

    for (const [ext, overlay] of st.overlays) {
      if (!merged.has(ext) && (pollStartedAt < overlay.atMs || overlay.stickyEvent)) {
        merged.set(ext, {
          state: { ...overlay.state, stale: false },
          contextId: overlay.contextId,
        });
      }
    }

    const changed: string[] = [];
    for (const [ext, reading] of merged) {
      if (stateDiffers(st.readings.get(ext), reading)) changed.push(ext);
    }
    for (const ext of st.readings.keys()) {
      if (!merged.has(ext)) changed.push(ext);
    }
    st.readings = merged;

    // Detect a doorbell ring missed while the event stream was down; seed silently on initial baseline.
    const missedRings: HouseEngineEvent[] = [];
    for (const cam of read.cameras) {
      if (!cam.doorbell || !cam.lastRingAt) continue;
      const ringMs = cam.lastRingAt.getTime();
      const prevMs = st.lastEmittedRingAtMs.get(cam.id);
      if (!hadBaseline || prevMs === undefined) {
        st.lastEmittedRingAtMs.set(cam.id, ringMs);
      } else if (ringMs > prevMs + RING_POLL_SKEW_MS) {
        st.lastEmittedRingAtMs.set(cam.id, ringMs);
        missedRings.push({
          externalId: `${PROTECT_CAMERA_PREFIX}${cam.id}:ring`,
          eventKind: 'press',
          at: ringMs,
          contextId: null,
        });
      }
    }

    if (prevAnswering !== st.answering) {
      this.#callbacks.onHealthChanged?.(st.sourceId);
    }
    if (changed.length > 0) {
      this.#callbacks.onStateChanged?.(st.sourceId, changed);
    }
    for (const ev of missedRings) {
      this.#callbacks.onEvent?.(st.sourceId, ev);
    }
  }

  #markReadingsStale(st: ProtectSourceState): void {
    const changed: string[] = [];
    for (const [ext, reading] of st.readings) {
      if (!reading.state.stale) {
        st.readings.set(ext, { ...reading, state: { ...reading.state, stale: true } });
        changed.push(ext);
      }
    }
    if (changed.length > 0) this.#callbacks.onStateChanged?.(st.sourceId, changed);
  }

  async #readFresh(
    sourceId: string,
    connectionId: string,
    force = false,
  ): Promise<ProtectSourceState | null> {
    const row = await this.#loadConnection(connectionId);
    if (row?.catalogId !== 'unifi_protect' || row.status !== 'active') {
      if (this.#sources.has(sourceId)) this.markDisconnected(sourceId);
      return null;
    }

    const st = this.#ensureSource(sourceId, row.id, row.label);
    const now = this.services.clock();
    if (!force && now.getTime() - st.lastTriedAt < POLL_TTL_MS && st.lastRead) {
      return st;
    }
    const pollStartedAt = now.getTime();
    st.lastTriedAt = pollStartedAt;

    try {
      const read = await this.#readSnapshot(row, now, force);
      // Guard against the source being detached while the HTTP request was in flight.
      if (this.#sources.get(sourceId) !== st) return null;
      this.#applySnapshot(st, read, pollStartedAt);
    } catch {
      if (this.#sources.get(sourceId) !== st) return null;
      const wasAnswering = st.answering;
      st.answering = false;
      st.downSince ??= now;
      if (wasAnswering) {
        this.#markReadingsStale(st);
        this.#callbacks.onHealthChanged?.(st.sourceId);
      }
    }
    return st;
  }

  async refresh(sourceId: string, connectionId: string | null, opts?: { force?: boolean }): Promise<void> {
    if (!connectionId) {
      if (this.#sources.has(sourceId)) this.markDisconnected(sourceId);
      return;
    }
    await this.#readFresh(sourceId, connectionId, opts?.force ?? false);
  }

  #setLiveState(
    st: ProtectSourceState,
    ext: string,
    state: HouseCapabilityState,
    atMs: number,
    contextId: string | null,
    stickyEvent = false,
  ): boolean {
    st.overlays.set(ext, { state, atMs, contextId, stickyEvent });
    const next: LiveCapabilityReading = { state, contextId };
    const prev = st.readings.get(ext);
    const changed = stateDiffers(prev, next);
    st.readings.set(ext, next);
    return changed;
  }

  /** Applies one live Protect WebSocket event to all House sources backed by `connectionId`. */
  handleStreamEvent(connectionId: string, event: ProtectStreamEvent): void {
    const now = this.services.clock();
    const nowMs = now.getTime();

    for (const st of this.#sources.values()) {
      if (st.connectionId !== connectionId) continue;
      if (event.kind === 'event') {
        this.#applyStreamEventToSource(st, event, now, nowMs);
      } else {
        this.#applyStreamDeviceToSource(st, event, nowMs);
      }
    }
  }

  #applyStreamEventToSource(
    st: ProtectSourceState,
    event: Extract<ProtectStreamEvent, { kind: 'event' }>,
    now: Date,
    nowMs: number,
  ): void {
    const stale = !st.answering;

    if (event.eventType === 'ring') {
      if (!rememberDedupe(st.seenEventKeys, `ring:${event.eventId}`)) return;
      const ext = `${PROTECT_CAMERA_PREFIX}${event.deviceId}:ring`;
      const stamp = (event.at ?? now).toISOString();
      const prevRing = st.lastEmittedRingAtMs.get(event.deviceId) ?? 0;
      st.lastEmittedRingAtMs.set(event.deviceId, Math.max(prevRing, (event.at ?? now).getTime(), nowMs));
      const changed = this.#setLiveState(
        st,
        ext,
        { available: true, stale, lastChanged: stamp, lastPressedAt: stamp },
        nowMs,
        event.eventId,
        true,
      );
      if (changed) this.#callbacks.onStateChanged?.(st.sourceId, [ext]);
      this.#callbacks.onEvent?.(st.sourceId, {
        externalId: ext,
        eventKind: 'press',
        at: nowMs,
        contextId: event.eventId,
      });
      return;
    }

    if (
      event.eventType === 'smartDetectZone' ||
      event.eventType === 'smartDetectLine' ||
      event.eventType === 'smartDetectLoiterZone' ||
      event.eventType === 'smartAudioDetect'
    ) {
      const ext = `${PROTECT_CAMERA_PREFIX}${event.deviceId}:detection`;
      const stamp = (event.at ?? now).toISOString();
      const kinds = [
        ...new Set(event.detected.map(normalizeProtectSmartKind).filter((k): k is string => Boolean(k))),
      ];
      for (const kind of kinds) {
        if (!rememberDedupe(st.seenEventKeys, `smart:${event.eventId}:${kind}`)) continue;
        const changed = this.#setLiveState(
          st,
          ext,
          { available: true, stale, lastChanged: stamp, lastPressedAt: stamp, value: kind },
          nowMs,
          event.eventId,
          true,
        );
        if (changed) this.#callbacks.onStateChanged?.(st.sourceId, [ext]);
        this.#callbacks.onEvent?.(st.sourceId, {
          externalId: ext,
          eventKind: kind,
          at: nowMs,
          contextId: event.eventId,
        });
      }
      return;
    }

    if (event.eventType === 'motion') {
      const active = event.end === null;
      if (!rememberDedupe(st.seenEventKeys, `motion:${event.eventId}:${active ? '1' : '0'}`)) return;
      const ext = `${PROTECT_CAMERA_PREFIX}${event.deviceId}:motion`;
      const stamp = ((active ? event.at : (event.end ?? event.at)) ?? now).toISOString();
      if (
        this.#setLiveState(
          st,
          ext,
          { available: true, stale, lastChanged: stamp, on: active },
          nowMs,
          event.eventId,
        )
      ) {
        this.#callbacks.onStateChanged?.(st.sourceId, [ext]);
      }
      return;
    }

    if (event.eventType === 'sensorOpened' || event.eventType === 'sensorClosed') {
      const known = st.lastRead?.sensors?.find((s) => s.id === event.deviceId);
      if (known && isLeakMount(known)) return;
      const opened = event.eventType === 'sensorOpened' ? event.end === null : false;
      if (
        !rememberDedupe(st.seenEventKeys, `sensor:${event.eventId}:${event.eventType}:${opened ? '1' : '0'}`)
      ) {
        return;
      }
      const ext = `${PROTECT_SENSOR_PREFIX}${event.deviceId}:state`;
      const stamp = ((opened ? event.at : (event.end ?? event.at)) ?? now).toISOString();
      if (
        this.#setLiveState(
          st,
          ext,
          { available: true, stale, lastChanged: stamp, on: opened, contactOpen: opened },
          nowMs,
          event.eventId,
        )
      ) {
        this.#callbacks.onStateChanged?.(st.sourceId, [ext]);
      }
      return;
    }

    if (event.eventType === 'sensorMotion') {
      const active = event.end === null;
      if (!rememberDedupe(st.seenEventKeys, `sensor:${event.eventId}:motion:${active ? '1' : '0'}`)) return;
      const ext = `${PROTECT_SENSOR_PREFIX}${event.deviceId}:motion`;
      const stamp = ((active ? event.at : (event.end ?? event.at)) ?? now).toISOString();
      if (
        this.#setLiveState(
          st,
          ext,
          { available: true, stale, lastChanged: stamp, on: active },
          nowMs,
          event.eventId,
        )
      ) {
        this.#callbacks.onStateChanged?.(st.sourceId, [ext]);
      }
      return;
    }

    if (event.eventType === 'sensorWaterLeak' || event.eventType === 'sensorLeak') {
      const wet = event.end === null;
      if (!rememberDedupe(st.seenEventKeys, `sensor:${event.eventId}:leak:${wet ? '1' : '0'}`)) return;
      const known = st.lastRead?.sensors?.find((s) => s.id === event.deviceId);
      const ext =
        !known || isLeakMount(known)
          ? `${PROTECT_SENSOR_PREFIX}${event.deviceId}:state`
          : `${PROTECT_SENSOR_PREFIX}${event.deviceId}:leak`;
      const stamp = ((wet ? event.at : (event.end ?? event.at)) ?? now).toISOString();
      if (
        this.#setLiveState(
          st,
          ext,
          { available: true, stale, lastChanged: stamp, on: wet },
          nowMs,
          event.eventId,
        )
      ) {
        this.#callbacks.onStateChanged?.(st.sourceId, [ext]);
      }
      return;
    }

    if (event.eventType === 'sensorBatteryLow') {
      const low = event.end === null;
      if (!rememberDedupe(st.seenEventKeys, `sensor:${event.eventId}:battery:${low ? '1' : '0'}`)) return;
      const ext = `${PROTECT_SENSOR_PREFIX}${event.deviceId}:battery`;
      const stamp = ((low ? event.at : (event.end ?? event.at)) ?? now).toISOString();
      if (
        this.#setLiveState(
          st,
          ext,
          { available: true, stale, lastChanged: stamp, on: low },
          nowMs,
          event.eventId,
        )
      ) {
        this.#callbacks.onStateChanged?.(st.sourceId, [ext]);
      }
      return;
    }

    if (event.eventType === 'lightMotion') {
      const active = event.end === null;
      if (!rememberDedupe(st.seenEventKeys, `light:${event.eventId}:motion:${active ? '1' : '0'}`)) return;
      const ext = `${PROTECT_LIGHT_PREFIX}${event.deviceId}:motion`;
      const stamp = ((active ? event.at : (event.end ?? event.at)) ?? now).toISOString();
      if (
        this.#setLiveState(
          st,
          ext,
          { available: true, stale, lastChanged: stamp, on: active },
          nowMs,
          event.eventId,
        )
      ) {
        this.#callbacks.onStateChanged?.(st.sourceId, [ext]);
      }
    }
  }

  #applyStreamDeviceToSource(
    st: ProtectSourceState,
    event: Extract<ProtectStreamEvent, { kind: 'device' }>,
    nowMs: number,
  ): void {
    const stale = !st.answering;
    const changed: string[] = [];
    const connected = event.state !== undefined ? event.state === 'CONNECTED' : true;

    if (event.modelKey === 'camera') {
      const ext = `${PROTECT_CAMERA_PREFIX}${event.deviceId}`;
      if (event.state !== undefined) {
        const prev = st.readings.get(ext)?.state;
        if (
          this.#setLiveState(
            st,
            ext,
            { available: connected, stale, lastChanged: prev?.lastChanged ?? null },
            nowMs,
            null,
          )
        ) {
          changed.push(ext);
        }
      }
      if (typeof event.motionDetected === 'boolean') {
        const mExt = `${ext}:motion`;
        const stamp = event.lastMotionAt?.toISOString() ?? st.readings.get(mExt)?.state.lastChanged ?? null;
        if (
          this.#setLiveState(
            st,
            mExt,
            { available: connected, stale, lastChanged: stamp, on: event.motionDetected },
            nowMs,
            null,
          )
        ) {
          changed.push(mExt);
        }
      }
      if (changed.length > 0) this.#callbacks.onStateChanged?.(st.sourceId, changed);
      return;
    }

    if (event.modelKey === 'sensor') {
      const devExt = `${PROTECT_SENSOR_PREFIX}${event.deviceId}`;
      const known = st.lastRead?.sensors?.find((s) => s.id === event.deviceId);
      const leakMount = known ? isLeakMount(known) : false;

      if (!leakMount && typeof event.opened === 'boolean') {
        const sExt = `${devExt}:state`;
        const stamp =
          event.openStatusChangedAt?.toISOString() ?? st.readings.get(sExt)?.state.lastChanged ?? null;
        if (
          this.#setLiveState(
            st,
            sExt,
            { available: connected, stale, lastChanged: stamp, on: event.opened, contactOpen: event.opened },
            nowMs,
            null,
          )
        ) {
          changed.push(sExt);
        }
      }
      if (typeof event.leakDetected === 'boolean') {
        const lExt = leakMount ? `${devExt}:state` : `${devExt}:leak`;
        const stamp = event.leakDetectedAt?.toISOString() ?? st.readings.get(lExt)?.state.lastChanged ?? null;
        if (
          this.#setLiveState(
            st,
            lExt,
            { available: connected, stale, lastChanged: stamp, on: event.leakDetected },
            nowMs,
            null,
          )
        ) {
          changed.push(lExt);
        }
      }
      if (typeof event.motionDetected === 'boolean') {
        const mExt = `${devExt}:motion`;
        const stamp =
          event.motionDetectedAt?.toISOString() ?? st.readings.get(mExt)?.state.lastChanged ?? null;
        if (
          this.#setLiveState(
            st,
            mExt,
            { available: connected, stale, lastChanged: stamp, on: event.motionDetected },
            nowMs,
            null,
          )
        ) {
          changed.push(mExt);
        }
      }
      if (typeof event.lowBattery === 'boolean') {
        const bExt = `${devExt}:battery`;
        if (
          this.#setLiveState(
            st,
            bExt,
            { available: connected, stale, lastChanged: null, on: event.lowBattery },
            nowMs,
            null,
          )
        ) {
          changed.push(bExt);
        }
      }
      if (changed.length > 0) this.#callbacks.onStateChanged?.(st.sourceId, changed);
      return;
    }

    const lExt = `${PROTECT_LIGHT_PREFIX}${event.deviceId}`;
    if (typeof event.lightOn === 'boolean') {
      if (
        this.#setLiveState(
          st,
          lExt,
          { available: connected, stale, lastChanged: null, on: event.lightOn },
          nowMs,
          null,
        )
      ) {
        changed.push(lExt);
      }
    }
    if (typeof event.motionDetected === 'boolean') {
      const mExt = `${lExt}:motion`;
      const stamp = event.lastMotionAt?.toISOString() ?? st.readings.get(mExt)?.state.lastChanged ?? null;
      if (
        this.#setLiveState(
          st,
          mExt,
          { available: connected, stale, lastChanged: stamp, on: event.motionDetected },
          nowMs,
          null,
        )
      ) {
        changed.push(mExt);
      }
    }
    if (changed.length > 0) this.#callbacks.onStateChanged?.(st.sourceId, changed);
  }

  /** Reconciles cached state after a Protect event stream connects or reconnects by forcing a fresh snapshot. */
  async handleStreamConnected(connectionId: string): Promise<void> {
    const sources = [...this.#sources.values()].filter((s) => s.connectionId === connectionId);
    for (const st of sources) {
      await this.refresh(st.sourceId, st.connectionId, { force: true });
    }
  }

  /** Returns cached move-matching descriptors for `sourceId` without issuing an HTTP request. */
  getCachedMoveDevices(sourceId: string): HouseServiceNativeDevice[] {
    const st = this.#sources.get(sourceId);
    if (!st?.lastRead) return [];
    return mapProtectMoveDevices(st.lastRead);
  }

  /** Forces a fresh Protect read and returns move-matching descriptors, or null when Protect is not answering. */
  async fetchMoveDevices(
    sourceId: string,
    connectionId: string | null,
  ): Promise<HouseServiceNativeDevice[] | null> {
    if (!connectionId) return null;
    const st = await this.#readFresh(sourceId, connectionId, true);
    if (!st?.answering || !st.lastRead) return null;
    return mapProtectMoveDevices(st.lastRead);
  }

  markDisconnected(sourceId: string, name?: string, connectionId?: string | null): void {
    const st = this.#sources.get(sourceId);
    if (!st) {
      if (!name) return;
      this.#sources.set(sourceId, {
        sourceId,
        connectionId: connectionId ?? '',
        name,
        lastRead: null,
        lastTriedAt: 0,
        answering: false,
        downSince: this.services.clock(),
        hasBaseline: false,
        readings: new Map(),
        overlays: new Map(),
        seenEventKeys: new Set(),
        lastEmittedRingAtMs: new Map(),
      });
      this.#callbacks.onHealthChanged?.(sourceId);
      return;
    }
    const wasAnswering = st.answering;
    if (name) st.name = name;
    st.answering = false;
    st.downSince ??= this.services.clock();
    if (wasAnswering) {
      this.#markReadingsStale(st);
      this.#callbacks.onHealthChanged?.(sourceId);
    }
  }

  sourcesByConnectionId(connectionId: string): string[] {
    const out: string[] = [];
    for (const st of this.#sources.values()) {
      if (st.connectionId === connectionId) out.push(st.sourceId);
    }
    return out;
  }

  async discover(sourceId: string, connectionId: string | null): Promise<EngineDiscovery> {
    const empty: EngineDiscovery = {
      complete: false,
      groups: [],
      rooms: [],
      devices: [],
      people: [],
      temperatureUnit: 'C',
    };
    if (!connectionId) return empty;
    if (this.#sources.has(sourceId)) {
      const st = await this.#readFresh(sourceId, connectionId, true);
      if (!st?.answering || !st.lastRead) return empty;
      return {
        complete: true,
        groups: [],
        rooms: [],
        devices: mapProtectSnapshot(st.lastRead),
        people: [],
        temperatureUnit: 'C',
      };
    }
    const row = await this.#loadConnection(connectionId);
    if (row?.catalogId !== 'unifi_protect' || row.status !== 'active') return empty;
    try {
      const read = await this.#readSnapshot(row, this.services.clock(), true);
      return {
        complete: true,
        groups: [],
        rooms: [],
        devices: mapProtectSnapshot(read),
        people: [],
        temperatureUnit: 'C',
      };
    } catch {
      return empty;
    }
  }

  health(sourceId: string): EngineHealth | null {
    const st = this.#sources.get(sourceId);
    if (!st) return null;
    return {
      sourceId: st.sourceId,
      engine: 'protect',
      connectionId: st.connectionId,
      name: st.name,
      answering: st.answering,
      downSince: st.downSince,
    };
  }

  stateOf(sourceId: string, lookup: { externalId: string }): LiveCapabilityReading | null {
    const st = this.#sources.get(sourceId);
    if (!st) return null;
    return st.readings.get(lookup.externalId) ?? null;
  }

  /** Fetches a fresh camera snapshot from UniFi Protect (`/v1/cameras/<id>/snapshot?highQuality=false`). */
  async still(
    sourceId: string,
    lookup: {
      connectionId: string | null;
      externalId: string;
      deviceExternalId: string | null;
      entityId: string | null;
    },
  ): Promise<EngineCameraStill | null> {
    if (!lookup.externalId.startsWith(PROTECT_CAMERA_PREFIX)) return null;
    const cameraId = lookup.externalId.slice(PROTECT_CAMERA_PREFIX.length);
    if (!PROTECT_CAMERA_ID_RE.test(cameraId)) return null;
    const st = this.#sources.get(sourceId);
    if (st && !st.answering) return null;
    const connectionId = lookup.connectionId ?? st?.connectionId ?? null;
    if (!connectionId) return null;
    const row = await this.#loadConnection(connectionId);
    if (row?.catalogId !== 'unifi_protect' || row.status !== 'active') return null;
    try {
      return await this.stillFetcher(this.services, row, cameraId);
    } catch {
      return null;
    }
  }

  async act(_req: EngineActionRequest): Promise<EngineActionResult> {
    return {
      outcome: 'failed',
      haContextId: null,
      errorCode: 'read_only',
      detail: null,
    };
  }

  detachSource(sourceId: string): void {
    this.#sources.delete(sourceId);
  }

  close(): void {
    this.#closed = true;
    this.#stopEvents?.();
    this.#stopEvents = null;
    this.#stopConnected?.();
    this.#stopConnected = null;
    this.#sources.clear();
  }
}
