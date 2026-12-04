/**
 * Read-only UniFi Protect engine for Whombat House: wraps the server's existing Protect kind
 * (`protectSnapshot`) so cameras, sensors, and floodlights show up in House and `house.image`
 * reads camera stills from Protect's `/v1/cameras/<id>/snapshot` endpoint.
 */
import type { HouseCapabilityMeta } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { externalEffect } from '../commit/scope';
import { signedConnectionFetch } from '../connections/http';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections } from '../db/schema/index';
import type { Services } from '../services';
import { IMAGE_DEADLINE_MS, IMAGE_MAX_BYTES } from '../things/images';
import { type ProtectSnapshot, protectSnapshot } from '../things/kinds/home/protect';
import type {
  DiscoveredCapability,
  DiscoveredDevice,
  EngineActionRequest,
  EngineActionResult,
  EngineCameraStill,
  EngineDiscovery,
  EngineHealth,
  HouseEngine,
  LiveCapabilityReading,
} from './engine';

const POLL_TTL_MS = 15_000;
const PROTECT_CAMERA_PREFIX = 'protect:camera:';
const PROTECT_SENSOR_PREFIX = 'protect:sensor:';
const PROTECT_LIGHT_PREFIX = 'protect:light:';
const PROTECT_CAMERA_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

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

interface ProtectSourceState {
  sourceId: string;
  connectionId: string;
  name: string;
  lastRead: ProtectSnapshot | null;
  lastTriedAt: number;
  answering: boolean;
  downSince: Date | null;
}

function capMeta(deviceClass: string | null, matter = true): HouseCapabilityMeta {
  return {
    deviceClass,
    unit: null,
    min: null,
    max: null,
    step: null,
    matter,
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
    out.push({
      externalId: ext,
      deviceExternalId: ext,
      entityId: null,
      unregistered: false,
      ambiguous: false,
      name: cam.name.slice(0, 120),
      externalAreaId: null,
      defaultPlacement: 'unplaced',
      capabilities: [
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
      ],
    });
  }

  for (const sensor of snapshot.sensors ?? []) {
    // Skip leak-mounted sensors until Protect's leak flag is read (ProtectSensor currently exposes opened/battery only).
    if (sensor.mountType?.toLowerCase() === 'leak') continue;
    const devExt = `${PROTECT_SENSOR_PREFIX}${sensor.id}`;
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
        meta: capMeta(sensorDeviceClass(sensor.mountType), true),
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
        meta: capMeta('battery', false),
        position: 1,
      },
    ];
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
    out.push({
      externalId: ext,
      deviceExternalId: ext,
      entityId: null,
      unregistered: false,
      ambiguous: false,
      name: light.name.slice(0, 120),
      externalAreaId: null,
      defaultPlacement: 'unplaced',
      capabilities: [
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
      ],
    });
  }

  return out;
}

export class ProtectHouseEngine implements HouseEngine {
  readonly kind = 'protect' as const;
  readonly readOnly = true;

  readonly #sources = new Map<string, ProtectSourceState>();

  constructor(
    private readonly services: Services,
    private readonly reader: ProtectReader = protectSnapshot,
    private readonly stillFetcher: ProtectStillFetcher = fetchProtectCameraStill,
  ) {}

  async #loadConnection(connectionId: string): Promise<CatalogConnectionRow | null> {
    const [row] = await this.services.db
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, connectionId));
    return row ?? null;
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

    let st = this.#sources.get(sourceId);
    if (!st) {
      st = {
        sourceId,
        connectionId: row.id,
        name: row.label,
        lastRead: null,
        lastTriedAt: 0,
        answering: true,
        downSince: null,
      };
      this.#sources.set(sourceId, st);
    } else {
      st.connectionId = row.id;
      st.name = row.label;
    }

    const now = this.services.clock();
    if (!force && now.getTime() - st.lastTriedAt < POLL_TTL_MS && st.lastRead) {
      return st;
    }
    st.lastTriedAt = now.getTime();

    try {
      const read = await this.reader(this.services, row, now);
      st.lastRead = read;
      st.answering = true;
      st.downSince = null;
    } catch {
      st.answering = false;
      st.downSince ??= now;
    }
    return st;
  }

  async refresh(sourceId: string, connectionId: string | null): Promise<void> {
    if (!connectionId) {
      if (this.#sources.has(sourceId)) this.markDisconnected(sourceId);
      return;
    }
    await this.#readFresh(sourceId, connectionId, false);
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
      });
      return;
    }
    if (name) st.name = name;
    st.answering = false;
    st.downSince ??= this.services.clock();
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
      const read = await this.reader(this.services, row, this.services.clock());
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
    if (!st?.lastRead) return null;
    const stale = !st.answering;
    // Polled Protect snapshots do not report when a state changed; never substitute the poll timestamp.
    const lastChanged = null;

    if (lookup.externalId.startsWith(PROTECT_CAMERA_PREFIX)) {
      const camId = lookup.externalId.slice(PROTECT_CAMERA_PREFIX.length);
      const cam = st.lastRead.cameras.find((c) => c.id === camId);
      if (!cam) return null;
      return {
        state: {
          available: cam.state === 'CONNECTED',
          stale,
          lastChanged,
        },
        contextId: null,
      };
    }

    if (lookup.externalId.startsWith(PROTECT_SENSOR_PREFIX)) {
      const rest = lookup.externalId.slice(PROTECT_SENSOR_PREFIX.length);
      const sep = rest.lastIndexOf(':');
      if (sep < 0) return null;
      const sensorId = rest.slice(0, sep);
      const field = rest.slice(sep + 1);
      const sensor = (st.lastRead.sensors ?? []).find((s) => s.id === sensorId);
      if (!sensor) return null;
      const connected = sensor.state === 'CONNECTED';
      if (field === 'battery') {
        return {
          state: { available: connected, stale, lastChanged, on: sensor.lowBattery },
          contextId: null,
        };
      }
      if (field === 'state') {
        return {
          state: {
            available: connected,
            stale,
            lastChanged,
            on: sensor.opened ?? false,
            contactOpen: sensor.opened,
          },
          contextId: null,
        };
      }
      return null;
    }

    if (lookup.externalId.startsWith(PROTECT_LIGHT_PREFIX)) {
      const lightId = lookup.externalId.slice(PROTECT_LIGHT_PREFIX.length);
      const light = (st.lastRead.lights ?? []).find((l) => l.id === lightId);
      if (!light) return null;
      return {
        state: {
          available: light.state === 'CONNECTED',
          stale,
          lastChanged,
          on: light.on,
        },
        contextId: null,
      };
    }

    return null;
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
    this.#sources.clear();
  }
}
