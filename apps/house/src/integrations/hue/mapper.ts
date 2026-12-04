// Pure CLIP API v2 resource store, Whombat House device/capability mapping, incremental SSE updates, and action planning.
import { type HouseActionErrorCode, type HouseCapabilityState, mixRgbWhite } from '@whombat/core';
import type { NativeActionRequest, NativeCapability, NativeDevice } from '../integration.js';
import {
  DEFAULT_MIREK_MAX,
  DEFAULT_MIREK_MIN,
  HUE_GAMUT_C,
  hueLightLevelToLux,
  kelvinToMirek,
  mirekToKelvin,
  resolveHueGamut,
  rgbToXy,
  xyToRgb,
} from './color.js';
import type { HueCommandLane } from './queue.js';
import type {
  HueAnyResource,
  HueBridgeResource,
  HueButtonResource,
  HueConnectivityResource,
  HueContactResource,
  HueDevicePowerResource,
  HueDeviceResource,
  HueGamut,
  HueGroupedLightResource,
  HueGroupResource,
  HueLightLevelResource,
  HueLightResource,
  HueMotionResource,
  HueSceneResource,
  HueSseEnvelope,
  HueTemperatureResource,
} from './types.js';

export interface HueCapabilityBinding {
  deviceKey: string;
  capabilityKey: string;
  resourceType:
    | 'light'
    | 'grouped_light'
    | 'scene'
    | 'motion'
    | 'temperature'
    | 'light_level'
    | 'contact'
    | 'button'
    | 'device_power';
  resourceId: string;
  capability: NativeCapability;
  minMirek: number;
  maxMirek: number;
  gamut: HueGamut | null;
}

export interface HueButtonPressEvent {
  deviceKey: string;
  capabilityKey: string;
  kind: string;
  at: number;
}

export interface HueUpdateDelta {
  devicesChanged: boolean;
  devices: NativeDevice[];
  stateChanges: { deviceKey: string; capabilityKey: string; state: HouseCapabilityState }[];
  buttonEvents: HueButtonPressEvent[];
  /** True when an SSE `update` referenced a tracked resource ID not in the local store (triggers a full re-read). */
  needsResync: boolean;
}

const TRACKED_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'device',
  'light',
  'grouped_light',
  'room',
  'zone',
  'scene',
  'motion',
  'temperature',
  'light_level',
  'contact',
  'button',
  'device_power',
  'zigbee_connectivity',
  'zgp_connectivity',
  'wifi_connectivity',
  'bridge',
]);

export type HueActionPlan =
  | {
      ok: true;
      lane: HueCommandLane;
      path: string;
      body: Record<string, unknown>;
    }
  | {
      ok: false;
      errorCode: HouseActionErrorCode;
    };

function capMapKey(deviceKey: string, capabilityKey: string): string {
  return `${deviceKey}::${capabilityKey}`;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function trimName(raw: string | undefined, fallback: string): string {
  const t = raw?.trim();
  return (t && t.length > 0 ? t : fallback).slice(0, 120);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Deep-merges a partial CLIP v2 SSE resource patch into an existing resource without dropping sibling fields. */
function mergeResource<T extends HueAnyResource>(existing: T, patch: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...existing };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    const prev = out[k];
    if (isPlainObject(prev) && isPlainObject(v)) {
      out[k] = mergeResource(prev as HueAnyResource, v);
    } else {
      out[k] = v;
    }
  }
  return out as T;
}

function statesEqual(a: HouseCapabilityState | undefined, b: HouseCapabilityState): boolean {
  if (!a) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function isPlugResource(light: HueLightResource, device: HueDeviceResource | undefined): boolean {
  return light.metadata?.archetype === 'plug' || device?.product_data?.product_archetype === 'plug';
}

function isPlugLight(light: HueLightResource, device: HueDeviceResource): boolean {
  return isPlugResource(light, device) && !light.dimming && !light.color && !light.color_temperature;
}

function parseIsoMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function normalizeIsoTimestamp(iso: string | undefined): string | null {
  const ms = parseIsoMs(iso);
  return ms !== null ? new Date(ms).toISOString() : null;
}

function buttonReportSignature(res: HueButtonResource): string | null {
  const report = res.button?.button_report;
  if (report?.event) return `${report.updated ?? ''}|${report.event}`;
  if (res.button?.last_event) return `|${res.button.last_event}`;
  return null;
}

/**
 * Holds the complete CLIP API v2 resource graph for one Hue bridge and projects it to Whombat's `NativeDevice`
 * list and per-capability `HouseCapabilityState` map.
 */
export class HueResourceStore {
  readonly #devices = new Map<string, HueDeviceResource>();
  readonly #lights = new Map<string, HueLightResource>();
  readonly #groupedLights = new Map<string, HueGroupedLightResource>();
  readonly #rooms = new Map<string, HueGroupResource>();
  readonly #zones = new Map<string, HueGroupResource>();
  readonly #scenes = new Map<string, HueSceneResource>();
  readonly #motions = new Map<string, HueMotionResource>();
  readonly #temperatures = new Map<string, HueTemperatureResource>();
  readonly #lightLevels = new Map<string, HueLightLevelResource>();
  readonly #contacts = new Map<string, HueContactResource>();
  readonly #buttons = new Map<string, HueButtonResource>();
  readonly #devicePowers = new Map<string, HueDevicePowerResource>();
  readonly #connectivities = new Map<string, HueConnectivityResource>();
  readonly #bridges = new Map<string, HueBridgeResource>();

  #stale = false;
  #devicesSnapshot: NativeDevice[] = [];
  #devicesSignature = '';
  #states = new Map<string, HouseCapabilityState>();
  #bindings = new Map<string, HueCapabilityBinding>();
  #lastChanged = new Map<string, string | null>();
  #seenButtons = new Map<string, string>();

  devices(): NativeDevice[] {
    return this.#devicesSnapshot;
  }

  stateOf(deviceKey: string, capabilityKey: string): HouseCapabilityState | null {
    return this.#states.get(capMapKey(deviceKey, capabilityKey)) ?? null;
  }

  bindingOf(deviceKey: string, capabilityKey: string): HueCapabilityBinding | undefined {
    return this.#bindings.get(capMapKey(deviceKey, capabilityKey));
  }

  /** Replaces the full resource graph after an initial read or reconnect full read. Never replays stale button presses. */
  replaceAll(resources: readonly HueAnyResource[]): HueUpdateDelta {
    this.#devices.clear();
    this.#lights.clear();
    this.#groupedLights.clear();
    this.#rooms.clear();
    this.#zones.clear();
    this.#scenes.clear();
    this.#motions.clear();
    this.#temperatures.clear();
    this.#lightLevels.clear();
    this.#contacts.clear();
    this.#buttons.clear();
    this.#devicePowers.clear();
    this.#connectivities.clear();
    this.#bridges.clear();

    for (const r of resources) {
      this.#upsertResource(r);
    }

    // Record existing button reports as already seen so restarts and reconnects never replay old presses.
    this.#seenButtons.clear();
    for (const btn of this.#buttons.values()) {
      const sig = buttonReportSignature(btn);
      if (sig) this.#seenButtons.set(btn.id, sig);
    }

    this.#stale = false;
    return this.#recompute(null, false);
  }

  /** Marks every cached capability state stale (when the bridge stops answering) while keeping last heard values. */
  markStale(stale: boolean): { deviceKey: string; capabilityKey: string; state: HouseCapabilityState }[] {
    if (this.#stale === stale) return [];
    this.#stale = stale;
    const changes: { deviceKey: string; capabilityKey: string; state: HouseCapabilityState }[] = [];
    for (const [k, prev] of this.#states.entries()) {
      if (prev.stale === stale) continue;
      const next: HouseCapabilityState = { ...prev, stale };
      this.#states.set(k, next);
      const binding = this.#bindings.get(k);
      if (binding) {
        changes.push({ deviceKey: binding.deviceKey, capabilityKey: binding.capabilityKey, state: next });
      }
    }
    return changes;
  }

  /** Applies one SSE event envelope (`update`, `add`, or `delete`) and returns the resulting deltas. */
  applySseEnvelope(envelope: HueSseEnvelope, nowMs: number): HueUpdateDelta {
    const items = Array.isArray(envelope.data) ? envelope.data : [];
    const eventTimeIso = normalizeIsoTimestamp(envelope.creationtime) ?? new Date(nowMs).toISOString();
    const eventTimeMs = parseIsoMs(envelope.creationtime) ?? nowMs;
    const liveButtonTouches: { id: string; event: string; at: number }[] = [];

    if (envelope.type === 'add') {
      for (const item of items) {
        if (!item || typeof item.id !== 'string' || typeof item.type !== 'string') continue;
        this.#upsertResource(item);
        if (item.type === 'button') {
          const sig = buttonReportSignature(item as HueButtonResource);
          if (sig) this.#seenButtons.set(item.id, sig);
        }
      }
      return this.#recompute(eventTimeIso, true);
    }

    if (envelope.type === 'delete') {
      for (const item of items) {
        if (!item || typeof item.id !== 'string' || typeof item.type !== 'string') continue;
        this.#deleteResource(item.type, item.id);
      }
      return this.#recompute(eventTimeIso, true);
    }

    if (envelope.type === 'update') {
      const touchedIds = new Set<string>();
      let needsResync = false;
      for (const item of items) {
        if (!item || typeof item.id !== 'string' || typeof item.type !== 'string') continue;
        const merged = this.#mergeByType(item);
        if (!merged) {
          if (TRACKED_RESOURCE_TYPES.has(item.type)) needsResync = true;
          continue;
        }
        touchedIds.add(`${item.type}:${item.id}`);

        if (item.type === 'button') {
          const patchBtn = item as HueButtonResource;
          const patchEvent = patchBtn.button?.button_report?.event ?? patchBtn.button?.last_event;
          if (patchEvent) {
            const updatedIso = patchBtn.button?.button_report?.updated;
            const at = parseIsoMs(updatedIso) ?? eventTimeMs;
            const sig = `${updatedIso ?? ''}|${patchEvent}`;
            const prevSig = this.#seenButtons.get(item.id);
            if (!updatedIso || sig !== prevSig) {
              this.#seenButtons.set(item.id, sig);
              liveButtonTouches.push({ id: item.id, event: patchEvent, at });
            }
          }
        }
      }

      const delta = this.#recompute(eventTimeIso, true, touchedIds);
      delta.needsResync = needsResync;
      for (const press of liveButtonTouches) {
        const capKey = `button:${press.id}`;
        for (const binding of this.#bindings.values()) {
          if (binding.capabilityKey === capKey) {
            delta.buttonEvents.push({
              deviceKey: binding.deviceKey,
              capabilityKey: binding.capabilityKey,
              kind: press.event,
              at: press.at,
            });
            break;
          }
        }
      }
      return delta;
    }

    return {
      devicesChanged: false,
      devices: this.#devicesSnapshot,
      stateChanges: [],
      buttonEvents: [],
      needsResync: false,
    };
  }

  #upsertResource(r: HueAnyResource): void {
    if (!r || typeof r.id !== 'string' || typeof r.type !== 'string') return;
    switch (r.type) {
      case 'device':
        this.#devices.set(r.id, r as HueDeviceResource);
        break;
      case 'light':
        this.#lights.set(r.id, r as HueLightResource);
        break;
      case 'grouped_light':
        this.#groupedLights.set(r.id, r as HueGroupedLightResource);
        break;
      case 'room':
        this.#rooms.set(r.id, r as HueGroupResource);
        break;
      case 'zone':
        this.#zones.set(r.id, r as HueGroupResource);
        break;
      case 'scene':
        this.#scenes.set(r.id, r as HueSceneResource);
        break;
      case 'motion':
        this.#motions.set(r.id, r as HueMotionResource);
        break;
      case 'temperature':
        this.#temperatures.set(r.id, r as HueTemperatureResource);
        break;
      case 'light_level':
        this.#lightLevels.set(r.id, r as HueLightLevelResource);
        break;
      case 'contact':
        this.#contacts.set(r.id, r as HueContactResource);
        break;
      case 'button':
        this.#buttons.set(r.id, r as HueButtonResource);
        break;
      case 'device_power':
        this.#devicePowers.set(r.id, r as HueDevicePowerResource);
        break;
      case 'zigbee_connectivity':
      case 'zgp_connectivity':
      case 'wifi_connectivity':
        this.#connectivities.set(r.id, r as HueConnectivityResource);
        break;
      case 'bridge':
        this.#bridges.set(r.id, r as HueBridgeResource);
        break;
      default:
        break;
    }
  }

  #mergeByType(patch: HueAnyResource): boolean {
    const mergeInto = <T extends HueAnyResource>(map: Map<string, T>): boolean => {
      const existing = map.get(patch.id);
      if (!existing) return false;
      map.set(patch.id, mergeResource(existing, patch as Record<string, unknown>));
      return true;
    };
    switch (patch.type) {
      case 'device':
        return mergeInto(this.#devices);
      case 'light':
        return mergeInto(this.#lights);
      case 'grouped_light':
        return mergeInto(this.#groupedLights);
      case 'room':
        return mergeInto(this.#rooms);
      case 'zone':
        return mergeInto(this.#zones);
      case 'scene':
        return mergeInto(this.#scenes);
      case 'motion':
        return mergeInto(this.#motions);
      case 'temperature':
        return mergeInto(this.#temperatures);
      case 'light_level':
        return mergeInto(this.#lightLevels);
      case 'contact':
        return mergeInto(this.#contacts);
      case 'button':
        return mergeInto(this.#buttons);
      case 'device_power':
        return mergeInto(this.#devicePowers);
      case 'zigbee_connectivity':
      case 'zgp_connectivity':
      case 'wifi_connectivity':
        return mergeInto(this.#connectivities);
      case 'bridge':
        return mergeInto(this.#bridges);
      default:
        return false;
    }
  }

  #deleteResource(type: string, id: string): void {
    switch (type) {
      case 'device':
        this.#devices.delete(id);
        break;
      case 'light':
        this.#lights.delete(id);
        break;
      case 'grouped_light':
        this.#groupedLights.delete(id);
        break;
      case 'room':
        this.#rooms.delete(id);
        break;
      case 'zone':
        this.#zones.delete(id);
        break;
      case 'scene':
        this.#scenes.delete(id);
        break;
      case 'motion':
        this.#motions.delete(id);
        break;
      case 'temperature':
        this.#temperatures.delete(id);
        break;
      case 'light_level':
        this.#lightLevels.delete(id);
        break;
      case 'contact':
        this.#contacts.delete(id);
        break;
      case 'button':
        this.#buttons.delete(id);
        this.#seenButtons.delete(id);
        break;
      case 'device_power':
        this.#devicePowers.delete(id);
        break;
      case 'zigbee_connectivity':
      case 'zgp_connectivity':
      case 'wifi_connectivity':
        this.#connectivities.delete(id);
        break;
      case 'bridge':
        this.#bridges.delete(id);
        break;
      default:
        break;
    }
  }

  #recompute(
    eventTimeIso: string | null,
    isLiveUpdate: boolean,
    touchedResourceKeys?: ReadonlySet<string>,
  ): HueUpdateDelta {
    const bridgeDeviceIds = new Set<string>();
    for (const b of this.#bridges.values()) {
      if (b.owner?.rid) bridgeDeviceIds.add(b.owner.rid);
    }

    // Build room and zone lookup maps for `suggestedRoom`. Rooms always take precedence over zones.
    const roomByDeviceId = new Map<string, string>();
    const roomByServiceId = new Map<string, string>();
    const sortedRooms = [...this.#rooms.values()].sort(
      (a, b) =>
        trimName(a.metadata?.name, '').localeCompare(trimName(b.metadata?.name, '')) ||
        a.id.localeCompare(b.id),
    );
    for (const room of sortedRooms) {
      const roomName = room.metadata?.name?.trim();
      if (!roomName) continue;
      for (const child of room.children ?? []) {
        if (child.rtype === 'device' && !roomByDeviceId.has(child.rid)) {
          roomByDeviceId.set(child.rid, roomName);
        } else if (!roomByServiceId.has(child.rid)) {
          roomByServiceId.set(child.rid, roomName);
        }
      }
    }

    const zoneByDeviceId = new Map<string, string>();
    const zoneByServiceId = new Map<string, string>();
    const sortedZones = [...this.#zones.values()].sort(
      (a, b) =>
        trimName(a.metadata?.name, '').localeCompare(trimName(b.metadata?.name, '')) ||
        a.id.localeCompare(b.id),
    );
    for (const zone of sortedZones) {
      const zoneName = zone.metadata?.name?.trim();
      if (!zoneName) continue;
      for (const child of zone.children ?? []) {
        if (child.rtype === 'device' && !zoneByDeviceId.has(child.rid)) {
          zoneByDeviceId.set(child.rid, zoneName);
        } else if (!zoneByServiceId.has(child.rid)) {
          zoneByServiceId.set(child.rid, zoneName);
        }
      }
    }

    // Index services by owner device ID as well as by direct service reference.
    const servicesByOwner = <T extends { id: string; owner?: { rid: string } }>(
      map: Map<string, T>,
    ): Map<string, T[]> => {
      const out = new Map<string, T[]>();
      for (const item of map.values()) {
        const ownerId = item.owner?.rid;
        if (!ownerId) continue;
        const list = out.get(ownerId) ?? [];
        list.push(item);
        out.set(ownerId, list);
      }
      return out;
    };

    const lightsByOwner = servicesByOwner(this.#lights);
    const motionsByOwner = servicesByOwner(this.#motions);
    const tempsByOwner = servicesByOwner(this.#temperatures);
    const lightLevelsByOwner = servicesByOwner(this.#lightLevels);
    const contactsByOwner = servicesByOwner(this.#contacts);
    const buttonsByOwner = servicesByOwner(this.#buttons);
    const powersByOwner = servicesByOwner(this.#devicePowers);
    const connsByOwner = servicesByOwner(this.#connectivities);

    const collectForDevice = <T extends { id: string }>(
      device: HueDeviceResource,
      rtype: string | readonly string[],
      allMap: Map<string, T>,
      byOwner: Map<string, T[]>,
    ): T[] => {
      const types = Array.isArray(rtype) ? rtype : [rtype];
      const found = new Map<string, T>();
      for (const ref of device.services ?? []) {
        if (types.includes(ref.rtype)) {
          const hit = allMap.get(ref.rid);
          if (hit) found.set(hit.id, hit);
        }
      }
      for (const hit of byOwner.get(device.id) ?? []) {
        found.set(hit.id, hit);
      }
      return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
    };

    const nextDevices: NativeDevice[] = [];
    const nextStates = new Map<string, HouseCapabilityState>();
    const nextBindings = new Map<string, HueCapabilityBinding>();

    const registerState = (
      binding: HueCapabilityBinding,
      rawState: Omit<HouseCapabilityState, 'lastChanged'>,
      reportedChanged: string | null,
    ) => {
      const key = capMapKey(binding.deviceKey, binding.capabilityKey);
      const prevState = this.#states.get(key);
      let lastChanged: string | null = reportedChanged ?? this.#lastChanged.get(key) ?? null;

      const candidate: HouseCapabilityState = { ...rawState, lastChanged };
      if (!reportedChanged && isLiveUpdate && eventTimeIso) {
        const touched =
          !touchedResourceKeys || touchedResourceKeys.has(`${binding.resourceType}:${binding.resourceId}`);
        const prevComparable = prevState ? { ...prevState, lastChanged: null } : undefined;
        const nextComparable: HouseCapabilityState = { ...rawState, lastChanged: null };
        if (touched && (!prevComparable || !statesEqual(prevComparable, nextComparable))) {
          lastChanged = eventTimeIso;
        }
      }

      const finalState: HouseCapabilityState = { ...candidate, lastChanged };
      this.#lastChanged.set(key, lastChanged);
      nextStates.set(key, finalState);
      nextBindings.set(key, binding);
    };

    // 1. Physical devices from `/clip/v2/resource/device`.
    const sortedDevices = [...this.#devices.values()].sort(
      (a, b) =>
        trimName(a.metadata?.name, '').localeCompare(trimName(b.metadata?.name, '')) ||
        a.id.localeCompare(b.id),
    );

    for (const device of sortedDevices) {
      if (
        bridgeDeviceIds.has(device.id) ||
        device.product_data?.product_archetype === 'bridge_v2' ||
        (device.services ?? []).some((s) => s.rtype === 'bridge')
      ) {
        continue;
      }

      const deviceName = trimName(device.metadata?.name, device.product_data?.product_name ?? device.id);

      const conns = collectForDevice(
        device,
        ['zigbee_connectivity', 'zgp_connectivity', 'wifi_connectivity'],
        this.#connectivities,
        connsByOwner,
      );
      const deviceAvailable =
        conns.length === 0 ||
        conns.some((c) => c.status !== 'disconnected' && c.status !== 'connectivity_issue');

      let suggestedRoom = roomByDeviceId.get(device.id) ?? null;
      if (!suggestedRoom) {
        for (const ref of device.services ?? []) {
          const hit = roomByServiceId.get(ref.rid);
          if (hit) {
            suggestedRoom = hit;
            break;
          }
        }
      }
      if (!suggestedRoom) {
        suggestedRoom = zoneByDeviceId.get(device.id) ?? null;
      }
      if (!suggestedRoom) {
        for (const ref of device.services ?? []) {
          const hit = zoneByServiceId.get(ref.rid);
          if (hit) {
            suggestedRoom = hit;
            break;
          }
        }
      }

      const capabilities: NativeCapability[] = [];

      // Lights and Hue Smart Plugs.
      // Home Assistant 2026.12.0 (`homeassistant/components/hue/v2/entity.py`, `HueBaseEntity`) sets
      // `_attr_unique_id = resource.id` (the CLIP v2 resource UUID) on every entity.
      const deviceLights = collectForDevice(device, 'light', this.#lights, lightsByOwner);
      for (const light of deviceLights) {
        const capKey = `light:${light.id}`;
        const capName = trimName(light.metadata?.name, deviceName);
        if (isPlugLight(light, device)) {
          const cap: NativeCapability = {
            key: capKey,
            kind: 'switch',
            name: capName,
            readOnly: false,
            meta: { deviceClass: 'outlet', matter: true },
            haUniqueIds: [light.id],
          };
          capabilities.push(cap);
          registerState(
            {
              deviceKey: device.id,
              capabilityKey: capKey,
              resourceType: 'light',
              resourceId: light.id,
              capability: cap,
              minMirek: DEFAULT_MIREK_MIN,
              maxMirek: DEFAULT_MIREK_MAX,
              gamut: null,
            },
            {
              available: deviceAvailable,
              stale: this.#stale,
              on: typeof light.on?.on === 'boolean' ? light.on.on : null,
            },
            null,
          );
          continue;
        }

        const supportsBrightness = Boolean(light.dimming);
        const supportsColorTemp = Boolean(light.color_temperature);
        const supportsColor = Boolean(light.color);
        const minMirek = light.color_temperature?.mirek_schema?.mirek_minimum ?? DEFAULT_MIREK_MIN;
        const maxMirek = light.color_temperature?.mirek_schema?.mirek_maximum ?? DEFAULT_MIREK_MAX;
        const gamut = resolveHueGamut(light.color?.gamut, light.color?.gamut_type);

        const cap: NativeCapability = {
          key: capKey,
          kind: 'light',
          name: capName,
          readOnly: false,
          meta: {
            deviceClass: null,
            supportsBrightness,
            supportsColorTemp,
            supportsColor,
            ...(supportsColorTemp
              ? {
                  minColorTempK: mirekToKelvin(maxMirek),
                  maxColorTempK: mirekToKelvin(minMirek),
                }
              : {}),
            matter: true,
          },
          haUniqueIds: [light.id],
        };
        capabilities.push(cap);

        const state: Omit<HouseCapabilityState, 'lastChanged'> = {
          available: deviceAvailable,
          stale: this.#stale,
          on: typeof light.on?.on === 'boolean' ? light.on.on : null,
        };
        if (supportsBrightness && typeof light.dimming?.brightness === 'number') {
          state.brightness = Math.round(clamp(light.dimming.brightness, 0, 100));
        }
        if (
          supportsColorTemp &&
          typeof light.color_temperature?.mirek === 'number' &&
          light.color_temperature.mirek > 0 &&
          light.color_temperature.mirek_valid !== false
        ) {
          state.colorTempK = mirekToKelvin(light.color_temperature.mirek);
        } else if (supportsColorTemp) {
          state.colorTempK = null;
        }
        if (supportsColor && light.color?.xy) {
          state.rgb = xyToRgb(light.color.xy, gamut);
        }

        registerState(
          {
            deviceKey: device.id,
            capabilityKey: capKey,
            resourceType: 'light',
            resourceId: light.id,
            capability: cap,
            minMirek,
            maxMirek,
            gamut,
          },
          state,
          null,
        );
      }

      // Contact sensors (door/window).
      const deviceContacts = collectForDevice(device, 'contact', this.#contacts, contactsByOwner);
      for (const contact of deviceContacts) {
        const capKey = `contact:${contact.id}`;
        const cap: NativeCapability = {
          key: capKey,
          kind: 'binary',
          name: deviceName,
          readOnly: true,
          meta: { deviceClass: 'opening', isContact: true, matter: true },
          haUniqueIds: [contact.id],
        };
        capabilities.push(cap);
        const reportState = contact.contact_report?.state;
        const open = reportState === 'no_contact' ? true : reportState === 'contact' ? false : null;
        const available = deviceAvailable && contact.enabled !== false && open !== null;
        registerState(
          {
            deviceKey: device.id,
            capabilityKey: capKey,
            resourceType: 'contact',
            resourceId: contact.id,
            capability: cap,
            minMirek: DEFAULT_MIREK_MIN,
            maxMirek: DEFAULT_MIREK_MAX,
            gamut: null,
          },
          {
            available,
            stale: this.#stale,
            on: open,
            contactOpen: open,
            value: open,
          },
          normalizeIsoTimestamp(contact.contact_report?.changed),
        );
      }

      // Motion sensors.
      const deviceMotions = collectForDevice(device, 'motion', this.#motions, motionsByOwner);
      for (const motion of deviceMotions) {
        const capKey = `motion:${motion.id}`;
        const cap: NativeCapability = {
          key: capKey,
          kind: 'binary',
          name: 'Motion',
          readOnly: true,
          meta: { deviceClass: 'motion', matter: true, nameKey: 'motion' },
          haUniqueIds: [motion.id],
        };
        capabilities.push(cap);
        const report = motion.motion?.motion_report;
        const detected =
          typeof report?.motion === 'boolean'
            ? report.motion
            : motion.motion?.motion_valid !== false && typeof motion.motion?.motion === 'boolean'
              ? motion.motion.motion
              : null;
        const available = deviceAvailable && motion.enabled !== false && detected !== null;
        registerState(
          {
            deviceKey: device.id,
            capabilityKey: capKey,
            resourceType: 'motion',
            resourceId: motion.id,
            capability: cap,
            minMirek: DEFAULT_MIREK_MIN,
            maxMirek: DEFAULT_MIREK_MAX,
            gamut: null,
          },
          {
            available,
            stale: this.#stale,
            on: detected,
            value: detected,
          },
          normalizeIsoTimestamp(report?.changed),
        );
      }

      // Temperature sensors.
      const deviceTemps = collectForDevice(device, 'temperature', this.#temperatures, tempsByOwner);
      for (const temp of deviceTemps) {
        const capKey = `temperature:${temp.id}`;
        const cap: NativeCapability = {
          key: capKey,
          kind: 'sensor',
          name: 'Temperature',
          readOnly: true,
          meta: { deviceClass: 'temperature', unit: '°C', matter: true, nameKey: 'temperature' },
          haUniqueIds: [temp.id],
        };
        capabilities.push(cap);
        const report = temp.temperature?.temperature_report;
        const rawTemp =
          typeof report?.temperature === 'number'
            ? report.temperature
            : temp.temperature?.temperature_valid !== false &&
                typeof temp.temperature?.temperature === 'number'
              ? temp.temperature.temperature
              : null;
        const celsius = rawTemp !== null && Number.isFinite(rawTemp) ? round1(rawTemp) : null;
        const available = deviceAvailable && temp.enabled !== false && celsius !== null;
        registerState(
          {
            deviceKey: device.id,
            capabilityKey: capKey,
            resourceType: 'temperature',
            resourceId: temp.id,
            capability: cap,
            minMirek: DEFAULT_MIREK_MIN,
            maxMirek: DEFAULT_MIREK_MAX,
            gamut: null,
          },
          {
            available,
            stale: this.#stale,
            temperature: celsius,
            value: celsius,
            unit: '°C',
          },
          normalizeIsoTimestamp(report?.changed),
        );
      }

      // Light level (illuminance) sensors.
      const deviceLightLevels = collectForDevice(
        device,
        'light_level',
        this.#lightLevels,
        lightLevelsByOwner,
      );
      for (const ll of deviceLightLevels) {
        const capKey = `light_level:${ll.id}`;
        const cap: NativeCapability = {
          key: capKey,
          kind: 'sensor',
          name: 'Light level',
          readOnly: true,
          meta: { deviceClass: 'illuminance', unit: 'lx', matter: true, nameKey: 'illuminance' },
          haUniqueIds: [ll.id],
        };
        capabilities.push(cap);
        const report = ll.light?.light_level_report;
        const rawLevel =
          typeof report?.light_level === 'number'
            ? report.light_level
            : ll.light?.light_level_valid !== false && typeof ll.light?.light_level === 'number'
              ? ll.light.light_level
              : null;
        const lux = rawLevel !== null && Number.isFinite(rawLevel) ? hueLightLevelToLux(rawLevel) : null;
        const available = deviceAvailable && ll.enabled !== false && lux !== null;
        registerState(
          {
            deviceKey: device.id,
            capabilityKey: capKey,
            resourceType: 'light_level',
            resourceId: ll.id,
            capability: cap,
            minMirek: DEFAULT_MIREK_MIN,
            maxMirek: DEFAULT_MIREK_MAX,
            gamut: null,
          },
          {
            available,
            stale: this.#stale,
            value: lux,
            unit: 'lx',
          },
          normalizeIsoTimestamp(report?.changed),
        );
      }

      // Physical switch buttons (sorted by control_id).
      const deviceButtons = collectForDevice(device, 'button', this.#buttons, buttonsByOwner).sort(
        (a, b) =>
          (a.metadata?.control_id ?? Number.MAX_SAFE_INTEGER) -
            (b.metadata?.control_id ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id),
      );
      deviceButtons.forEach((btn, idx) => {
        const capKey = `button:${btn.id}`;
        const isMulti = deviceButtons.length > 1;
        const btnNumber = btn.metadata?.control_id ?? idx + 1;
        const btnName = isMulti ? `Button ${btnNumber}` : deviceName;
        const cap: NativeCapability = {
          key: capKey,
          kind: 'button',
          name: btnName,
          readOnly: true,
          meta: {
            deviceClass: null,
            matter: true,
            ...(isMulti ? { nameKey: 'button' as const, nameNumber: btnNumber } : {}),
          },
          haUniqueIds: [btn.id],
        };
        capabilities.push(cap);
        const lastPressedAt = normalizeIsoTimestamp(btn.button?.button_report?.updated);
        registerState(
          {
            deviceKey: device.id,
            capabilityKey: capKey,
            resourceType: 'button',
            resourceId: btn.id,
            capability: cap,
            minMirek: DEFAULT_MIREK_MIN,
            maxMirek: DEFAULT_MIREK_MAX,
            gamut: null,
          },
          {
            available: deviceAvailable,
            stale: this.#stale,
            lastPressedAt,
          },
          lastPressedAt,
        );
      });

      // Device battery power (secondary reading under More detail).
      const devicePowers = collectForDevice(device, 'device_power', this.#devicePowers, powersByOwner);
      for (const dp of devicePowers) {
        const level = dp.power_state?.battery_level;
        if (typeof level !== 'number' || !Number.isFinite(level)) continue;
        const capKey = `device_power:${dp.id}`;
        const cap: NativeCapability = {
          key: capKey,
          kind: 'sensor',
          name: 'Battery',
          readOnly: true,
          meta: {
            deviceClass: 'battery',
            unit: '%',
            min: 0,
            max: 100,
            matter: false,
            nameKey: 'battery',
          },
          haUniqueIds: [dp.id],
        };
        capabilities.push(cap);
        registerState(
          {
            deviceKey: device.id,
            capabilityKey: capKey,
            resourceType: 'device_power',
            resourceId: dp.id,
            capability: cap,
            minMirek: DEFAULT_MIREK_MIN,
            maxMirek: DEFAULT_MIREK_MAX,
            gamut: null,
          },
          {
            available: deviceAvailable,
            stale: this.#stale,
            value: Math.round(clamp(level, 0, 100)),
            unit: '%',
          },
          null,
        );
      }

      if (capabilities.length === 0) continue;

      nextDevices.push({
        key: device.id,
        name: deviceName,
        manufacturer: device.product_data?.manufacturer_name?.trim() || null,
        model: device.product_data?.product_name?.trim() || device.product_data?.model_id?.trim() || null,
        suggestedRoom,
        capabilities,
      });
    }

    // 2. Room & Zone group devices (`grouped_light` + Hue `scene` capabilities).
    const scenesByGroup = new Map<string, HueSceneResource[]>();
    for (const scene of this.#scenes.values()) {
      const groupId = scene.group?.rid;
      if (!groupId) continue;
      const list = scenesByGroup.get(groupId) ?? [];
      list.push(scene);
      scenesByGroup.set(groupId, list);
    }

    const groupedLightByOwner = new Map<string, HueGroupedLightResource>();
    for (const gl of this.#groupedLights.values()) {
      if (gl.owner?.rid) groupedLightByOwner.set(gl.owner.rid, gl);
    }

    const allGroups: HueGroupResource[] = [...sortedRooms, ...sortedZones];
    for (const group of allGroups) {
      const groupDeviceKey = `group:${group.id}`;
      const groupName = trimName(group.metadata?.name, group.type === 'room' ? 'Hue room' : 'Hue zone');
      const glRef = (group.services ?? []).find((s) => s.rtype === 'grouped_light');
      const gl =
        (glRef ? this.#groupedLights.get(glRef.rid) : undefined) ?? groupedLightByOwner.get(group.id);
      const groupScenes = (scenesByGroup.get(group.id) ?? []).sort(
        (a, b) =>
          trimName(a.metadata?.name, '').localeCompare(trimName(b.metadata?.name, '')) ||
          a.id.localeCompare(b.id),
      );

      // Expose `grouped_light` ONLY when every switchable member of the room or zone is an actual light
      // (a Hue room light also switches smart plugs in that room, which would bypass per-plug rules).
      const memberLights: HueLightResource[] = [];
      let allSwitchableMembersAreLights = true;
      for (const child of group.children ?? []) {
        if (child.rtype === 'light') {
          const light = this.#lights.get(child.rid);
          if (!light) {
            allSwitchableMembersAreLights = false;
            continue;
          }
          const dev = light.owner?.rid ? this.#devices.get(light.owner.rid) : undefined;
          if (isPlugResource(light, dev)) {
            allSwitchableMembersAreLights = false;
          } else {
            memberLights.push(light);
          }
        } else if (child.rtype === 'device') {
          const dev = this.#devices.get(child.rid);
          if (!dev) {
            allSwitchableMembersAreLights = false;
            continue;
          }
          for (const ref of dev.services ?? []) {
            if (ref.rtype === 'light' && !this.#lights.has(ref.rid)) {
              allSwitchableMembersAreLights = false;
            }
          }
          for (const light of collectForDevice(dev, 'light', this.#lights, lightsByOwner)) {
            if (isPlugResource(light, dev)) {
              allSwitchableMembersAreLights = false;
            } else {
              memberLights.push(light);
            }
          }
        }
      }

      const exposeGroupedLight = Boolean(gl && allSwitchableMembersAreLights && memberLights.length > 0);
      if (!exposeGroupedLight && groupScenes.length === 0) continue;

      const capabilities: NativeCapability[] = [];

      if (gl && exposeGroupedLight) {
        const capKey = `grouped_light:${gl.id}`;
        const supportsBrightness = Boolean(gl.dimming) || memberLights.some((l) => Boolean(l.dimming));
        const ctLights = memberLights.filter((l) => Boolean(l.color_temperature));
        const supportsColorTemp = ctLights.length > 0;
        const supportsColor = memberLights.some((l) => Boolean(l.color));
        const minMirek = supportsColorTemp
          ? Math.min(
              ...ctLights.map((l) => l.color_temperature?.mirek_schema?.mirek_minimum ?? DEFAULT_MIREK_MIN),
            )
          : DEFAULT_MIREK_MIN;
        const maxMirek = supportsColorTemp
          ? Math.max(
              ...ctLights.map((l) => l.color_temperature?.mirek_schema?.mirek_maximum ?? DEFAULT_MIREK_MAX),
            )
          : DEFAULT_MIREK_MAX;

        const cap: NativeCapability = {
          key: capKey,
          kind: 'light',
          name: groupName,
          readOnly: false,
          meta: {
            deviceClass: 'group',
            supportsBrightness,
            supportsColorTemp,
            supportsColor,
            ...(supportsColorTemp
              ? {
                  minColorTempK: mirekToKelvin(maxMirek),
                  maxColorTempK: mirekToKelvin(minMirek),
                }
              : {}),
            matter: true,
          },
          haUniqueIds: [gl.id],
        };
        capabilities.push(cap);

        const glState: Omit<HouseCapabilityState, 'lastChanged'> = {
          available: true,
          stale: this.#stale,
          on: typeof gl.on?.on === 'boolean' ? gl.on.on : null,
        };
        if (supportsBrightness && typeof gl.dimming?.brightness === 'number') {
          glState.brightness = Math.round(clamp(gl.dimming.brightness, 0, 100));
        }

        registerState(
          {
            deviceKey: groupDeviceKey,
            capabilityKey: capKey,
            resourceType: 'grouped_light',
            resourceId: gl.id,
            capability: cap,
            minMirek,
            maxMirek,
            gamut: supportsColor ? HUE_GAMUT_C : null,
          },
          glState,
          null,
        );
      }

      for (const scene of groupScenes) {
        const capKey = `scene:${scene.id}`;
        const cap: NativeCapability = {
          key: capKey,
          kind: 'scene',
          name: trimName(scene.metadata?.name, 'Scene'),
          readOnly: false,
          meta: { deviceClass: null, matter: true },
          haUniqueIds: [scene.id],
        };
        capabilities.push(cap);
        const active = scene.status?.active;
        const recalledAt = normalizeIsoTimestamp(scene.status?.last_recall);
        registerState(
          {
            deviceKey: groupDeviceKey,
            capabilityKey: capKey,
            resourceType: 'scene',
            resourceId: scene.id,
            capability: cap,
            minMirek: DEFAULT_MIREK_MIN,
            maxMirek: DEFAULT_MIREK_MAX,
            gamut: null,
          },
          {
            available: true,
            stale: this.#stale,
            on: active === 'static' || active === 'dynamic_palette',
          },
          recalledAt,
        );
      }

      nextDevices.push({
        key: groupDeviceKey,
        name: groupName,
        manufacturer: null,
        model: group.type === 'room' ? 'Hue room' : 'Hue zone',
        suggestedRoom: group.metadata?.name?.trim() || null,
        capabilities,
      });
    }

    const nextSig = JSON.stringify(nextDevices);
    const devicesChanged = nextSig !== this.#devicesSignature;

    const stateChanges: { deviceKey: string; capabilityKey: string; state: HouseCapabilityState }[] = [];
    for (const [k, state] of nextStates.entries()) {
      const prev = this.#states.get(k);
      if (!statesEqual(prev, state)) {
        const binding = nextBindings.get(k);
        if (binding) {
          stateChanges.push({
            deviceKey: binding.deviceKey,
            capabilityKey: binding.capabilityKey,
            state,
          });
        }
      }
    }

    // Prune lastChanged entries for removed capabilities.
    for (const key of [...this.#lastChanged.keys()]) {
      if (!nextStates.has(key)) this.#lastChanged.delete(key);
    }

    this.#devicesSnapshot = nextDevices;
    this.#devicesSignature = nextSig;
    this.#states = nextStates;
    this.#bindings = nextBindings;

    return {
      devicesChanged,
      devices: nextDevices,
      stateChanges,
      buttonEvents: [],
      needsResync: false,
    };
  }
}

/** Plans the CLIP API v2 HTTP PUT request for a Whombat House action, or returns a structured refusal code. */
export function planHueAction(
  req: NativeActionRequest,
  binding: HueCapabilityBinding | undefined,
  state: HouseCapabilityState | null,
  bridgeAnswering: boolean,
): HueActionPlan {
  if (!bridgeAnswering) return { ok: false, errorCode: 'not_answering' };
  if (!binding) return { ok: false, errorCode: 'no_entity' };
  if (binding.capability.readOnly) return { ok: false, errorCode: 'read_only' };
  if (state && !state.available) return { ok: false, errorCode: 'unavailable' };

  const { action } = req;

  if (binding.resourceType === 'scene') {
    if (action.kind !== 'activate_scene') return { ok: false, errorCode: 'unsupported' };
    return {
      ok: true,
      lane: 'group',
      path: `/clip/v2/resource/scene/${binding.resourceId}`,
      body: { recall: { action: 'active' } },
    };
  }

  if (binding.resourceType !== 'light' && binding.resourceType !== 'grouped_light') {
    return { ok: false, errorCode: 'read_only' };
  }

  const lane: HueCommandLane = binding.resourceType === 'grouped_light' ? 'group' : 'light';
  const path = `/clip/v2/resource/${binding.resourceType}/${binding.resourceId}`;

  // Hue Smart Plugs mapped as `switch`.
  if (binding.capability.kind === 'switch') {
    if (action.kind === 'turn_on') return { ok: true, lane, path, body: { on: { on: true } } };
    if (action.kind === 'turn_off') return { ok: true, lane, path, body: { on: { on: false } } };
    if (action.kind === 'toggle') {
      if (typeof state?.on !== 'boolean') return { ok: false, errorCode: 'unknown_state' };
      return { ok: true, lane, path, body: { on: { on: !state.on } } };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  const meta = binding.capability.meta;

  switch (action.kind) {
    case 'toggle': {
      if (typeof state?.on !== 'boolean') return { ok: false, errorCode: 'unknown_state' };
      return { ok: true, lane, path, body: { on: { on: !state.on } } };
    }

    case 'turn_off':
      return { ok: true, lane, path, body: { on: { on: false } } };

    case 'turn_on': {
      const body: Record<string, unknown> = { on: { on: true } };
      if (action.brightness !== undefined) {
        if (!meta.supportsBrightness) return { ok: false, errorCode: 'unsupported' };
        if (!Number.isFinite(action.brightness) || action.brightness < 0 || action.brightness > 100) {
          return { ok: false, errorCode: 'out_of_range' };
        }
        if (action.brightness === 0) {
          return { ok: true, lane, path, body: { on: { on: false } } };
        }
        body.dimming = { brightness: round2(action.brightness) };
      }
      if (action.rgb !== undefined) {
        if (!meta.supportsColor) return { ok: false, errorCode: 'unsupported' };
        // Hue CLIP API v2 has no separate white channel alongside color.xy; mix white into RGB.
        const rgb = action.white !== undefined ? mixRgbWhite(action.rgb, action.white) : action.rgb;
        body.color = { xy: rgbToXy(rgb, binding.gamut) };
      } else if (action.colorTempK !== undefined) {
        if (!meta.supportsColorTemp) return { ok: false, errorCode: 'unsupported' };
        const mirek = kelvinToMirek(action.colorTempK, binding.minMirek, binding.maxMirek);
        if (mirek === null) return { ok: false, errorCode: 'out_of_range' };
        body.color_temperature = { mirek };
      }
      return { ok: true, lane, path, body };
    }

    case 'set_brightness': {
      if (!meta.supportsBrightness) return { ok: false, errorCode: 'unsupported' };
      if (!Number.isFinite(action.brightness) || action.brightness < 0 || action.brightness > 100) {
        return { ok: false, errorCode: 'out_of_range' };
      }
      if (action.brightness === 0) {
        return { ok: true, lane, path, body: { on: { on: false } } };
      }
      return {
        ok: true,
        lane,
        path,
        body: { on: { on: true }, dimming: { brightness: round2(action.brightness) } },
      };
    }

    case 'set_color_temp': {
      if (!meta.supportsColorTemp) return { ok: false, errorCode: 'unsupported' };
      const mirek = kelvinToMirek(action.colorTempK, binding.minMirek, binding.maxMirek);
      if (mirek === null) return { ok: false, errorCode: 'out_of_range' };
      return {
        ok: true,
        lane,
        path,
        body: { on: { on: true }, color_temperature: { mirek } },
      };
    }

    case 'set_color': {
      if (!meta.supportsColor) return { ok: false, errorCode: 'unsupported' };
      const rgb = action.white !== undefined ? mixRgbWhite(action.rgb, action.white) : action.rgb;
      return {
        ok: true,
        lane,
        path,
        body: { on: { on: true }, color: { xy: rgbToXy(rgb, binding.gamut) } },
      };
    }

    default:
      return { ok: false, errorCode: 'unsupported' };
  }
}
