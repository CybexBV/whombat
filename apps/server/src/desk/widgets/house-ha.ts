/**
 * Bridges Home Assistant desk widgets and control actions to Whombat House when the Home Assistant
 * connection is an enabled House source:
 * - Desk widgets (`controls`, `home-now`, `rooms`, `cameras`, and weather's current reading) read from
 *   House's live snapshot, room names, device names, hidden-device filters, and outage state so a light
 *   or room on a desk screen matches House.
 * - Home Assistant control buttons (`ha-switch`, `ha-cover`, `ha-temp`, `ha-lock`, `ha-alarm`, `ha-press`)
 *   execute through House's `house.act` / `house.door` commands so a light acts the same way as in House
 *   and records `house_actions` with its Home Assistant context id.
 * - Home Assistant connections that are NOT an enabled House source keep their direct Home Assistant path.
 */
import {
  classifyCapability,
  convertTemp,
  type DeskWidgetRef,
  type HouseCapability,
  type HouseDevice,
  type HouseDoorActionKind,
  type HouseEverydayAction,
  type HouseSnapshot,
  type HouseTempUnit,
  type HouseViewer,
  parseTempUnit,
  type ThingControl,
  type ThingControlIcon,
  type ThingGalleryItem,
  type ThingImage,
  type ThingPage,
  type ThingPageButton,
  type ThingPageItem,
  type ThingPagePanel,
  type ThingTone,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { ConnectionViewer } from '../../connections/store';
import type { CatalogConnectionRow } from '../../connections/types';
import type { Db } from '../../db/client';
import {
  catalogConnections,
  houseCapabilities,
  houseDevices,
  houseRooms,
  houseSources,
  houses,
} from '../../db/schema/index';
import { houseViewerFor } from '../../house/access';
import { houseAct, houseDoor } from '../../house/commands-actions';
import { loadHouseSnapshot } from '../../house/snapshot';
import { badRequest, conflict } from '../../lib/errors';
import { loadPrincipalRow } from '../../read/principals';
import type { Services } from '../../services';
import { imageRef, thingImage } from '../../things/images';
import { buttonRefusal } from '../../things/kinds/buttons';
import { conditionWords, sinceWords } from '../../things/kinds/home/ha-house';
import type { KindActionResult } from '../../things/kinds/registry';
import { clip, plural } from '../../things/words';
import type { WidgetCtx } from './types';

export interface EnabledHouseHaSource {
  houseId: string;
  sourceId: string;
  name: string;
  readOnly: boolean;
  temperatureUnit: HouseTempUnit;
}

const OUTDOORS = /\b(outside|outdoors?|garden|yard|patio|terrace|balcony|tuin|buiten|balkon|terras)\b/i;
const COMFORT = { min: 16, max: 26 };
const LOCKED_STATES = new Set(['locked', 'locking']);
const CONTROLS_MAX = 48;

const ALARM_WORDS: Record<string, string> = {
  disarmed: 'Off',
  armed_home: 'On, at home',
  armed_away: 'On, away',
  armed_night: 'On for the night',
  armed_vacation: 'On, on holiday',
  armed_custom_bypass: 'On',
  arming: 'Switching on',
  disarming: 'Switching off',
  pending: 'About to go off',
  triggered: 'Going off',
};

const LOCK_WORDS: Record<string, string> = {
  locked: 'Locked',
  locking: 'Locking',
  unlocked: 'Unlocked',
  unlocking: 'Unlocking',
  jammed: 'Stuck',
  unknown: 'Unknown',
};

const COVER_WORDS: Record<string, string> = {
  open: 'Open',
  opening: 'Opening',
  closed: 'Closed',
  closing: 'Closing',
  stopped: 'Stopped',
  unknown: 'Unknown',
};

const CONTROLLABLE_KINDS = new Set<HouseCapability['kind']>([
  'light',
  'switch',
  'fan',
  'cover',
  'climate',
  'lock',
  'alarm',
  'button',
  'scene',
  'camera',
  'media',
]);

/** Looks up whether `connectionId` in `burrowId` is currently an enabled Home Assistant House source. */
export async function findEnabledHouseHaSource(
  db: Db,
  burrowId: string,
  connectionId: string,
): Promise<EnabledHouseHaSource | null> {
  const [row] = await db
    .select({
      houseId: houseSources.houseId,
      sourceId: houseSources.id,
      name: houseSources.name,
      readOnly: houseSources.readOnly,
      temperatureUnit: houseSources.temperatureUnit,
    })
    .from(houseSources)
    .where(
      and(
        eq(houseSources.burrowId, burrowId),
        eq(houseSources.connectionId, connectionId),
        eq(houseSources.engine, 'homeassistant'),
        eq(houseSources.enabled, true),
      ),
    );
  return row ?? null;
}

const degrees = (v: number) => `${Math.round(v)}`.replace('-', '−');
const reading1 = (v: number) => v.toFixed(1).replace('-', '−');
const unitLabel = (u: HouseTempUnit) => (u === 'F' ? '°F' : '°C');

function controlBtn(
  row: Pick<CatalogConnectionRow, 'catalogId' | 'access' | 'label' | 'fields'> | null,
  readOnly: boolean,
  spec: Omit<ThingPageButton, 'allowed' | 'reason'>,
): ThingPageButton {
  if (readOnly) {
    return { ...spec, allowed: false, reason: 'This device is read only through House.' };
  }
  const refusal = row ? buttonRefusal({ row }) : null;
  if (refusal) return { ...spec, allowed: false, reason: refusal };
  return { ...spec, allowed: true };
}

function controlIconFor(cap: HouseCapability): ThingControlIcon {
  if (cap.kind === 'light') return 'light';
  if (cap.kind === 'fan') return 'fan';
  if (cap.kind === 'switch') return cap.meta.deviceClass === 'outlet' ? 'plug' : 'switch';
  if (cap.kind === 'cover') return cap.meta.doorKind ? 'door' : 'blind';
  if (cap.kind === 'climate') return 'thermostat';
  if (cap.kind === 'lock') return 'lock';
  if (cap.kind === 'alarm') return 'alarm';
  if (cap.kind === 'camera') return 'camera';
  if (cap.kind === 'media') return 'media';
  if (cap.kind === 'scene') return 'scene';
  if (cap.kind === 'button') return 'button';
  return 'sensor';
}

function capDisplayName(dev: HouseDevice, cap: HouseCapability): string {
  const controllableCount = dev.capabilities.filter((c) => CONTROLLABLE_KINDS.has(c.kind)).length;
  if (controllableCount <= 1 || cap.name.toLowerCase() === dev.name.toLowerCase()) {
    return clip(dev.name, 60);
  }
  return clip(`${dev.name} · ${cap.name}`, 60);
}

const PRIVATE_BINARY_SENSOR_CLASSES = new Set([
  'presence',
  'occupancy',
  'motion',
  'moving',
  'lock',
  'door',
  'window',
  'garage_door',
  'opening',
  'smoke',
  'safety',
  'tamper',
]);

function isPrivateCapabilityControl(cap: HouseCapability): boolean {
  if (cap.kind === 'lock' || cap.kind === 'alarm' || cap.kind === 'camera') return true;
  if (cap.kind === 'cover' && cap.meta.doorKind !== null && cap.meta.doorKind !== undefined) return true;
  if (cap.meta.isContact) return true;
  const dc = cap.meta.deviceClass?.toLowerCase() ?? '';
  if (cap.kind === 'sensor' && PRIVATE_BINARY_SENSOR_CLASSES.has(dc)) return true;
  return false;
}

export interface HouseHaPanelContext {
  now: Date;
  timeZone: string;
  connectionRow: Pick<CatalogConnectionRow, 'id' | 'catalogId' | 'access' | 'label' | 'fields'> | null;
  cameraImage?: (entityId: string, alt: string) => ThingImage | undefined;
}

function buildControlFromCapability(
  dev: HouseDevice,
  cap: HouseCapability,
  houseUnit: HouseTempUnit,
  sourceDown: boolean,
  ctx: HouseHaPanelContext,
): ThingControl | null {
  const entityId = cap.source.entityId;
  if (!entityId || !CONTROLLABLE_KINDS.has(cap.kind)) return null;
  const label = capDisplayName(dev, cap);
  const icon = controlIconFor(cap);
  const isPrivate = isPrivateCapabilityControl(cap);
  const base: ThingControl = {
    id: clip(entityId, 200),
    label,
    icon,
    ...(isPrivate ? { private: true } : {}),
  };
  const unavailable = sourceDown || !dev.available || !cap.available;
  const readOnly = cap.readOnly || cap.actedWith === 'none' || cap.meta.needsClass === true;

  if (unavailable) {
    return {
      ...base,
      state: 'Not answering',
      tone: 'warn',
    };
  }

  if (cap.kind === 'light' || cap.kind === 'switch' || cap.kind === 'fan') {
    const isOn = cap.state.on === true;
    const pct =
      cap.kind === 'light' && isOn && typeof cap.state.brightness === 'number' && cap.state.brightness > 0
        ? Math.round(cap.state.brightness)
        : null;
    const stateText = isOn ? (pct !== null ? `On · ${pct} %` : 'On') : 'Off';
    return {
      ...base,
      on: isOn,
      state: clip(stateText, 60),
      toggle: controlBtn(ctx.connectionRow, readOnly, {
        label: isOn ? 'Turn off' : 'Turn on',
        action: 'ha-switch',
        target: entityId,
      }),
    };
  }

  if (cap.kind === 'cover') {
    const cs = cap.state.coverState ?? 'unknown';
    const pos = typeof cap.state.position === 'number' ? Math.round(cap.state.position) : null;
    const stateText =
      cs === 'open' && pos !== null && pos > 0 && pos < 100 ? `Open · ${pos} %` : (COVER_WORDS[cs] ?? cs);
    const isDoor = cap.meta.doorKind !== null && cap.meta.doorKind !== undefined;
    const tone: ThingTone | undefined = isDoor && (cs === 'open' || cs === 'opening') ? 'warn' : undefined;
    const confirmFor = (verb: string) => ({
      title: clip(`${verb} ${label}?`, 80),
      body: `Whombat ${verb.toLowerCase()}s it right away, wherever anyone is.`,
      button: verb,
    });
    const buttons: ThingPageButton[] = [];
    if (cs !== 'open') {
      buttons.push(
        controlBtn(ctx.connectionRow, readOnly, {
          label: 'Open',
          icon: 'up',
          action: 'ha-cover',
          target: entityId,
          value: 'open',
          ...(isDoor ? { confirm: confirmFor('Open') } : {}),
        }),
      );
    }
    if (cs !== 'closed') {
      buttons.push(
        controlBtn(ctx.connectionRow, readOnly, {
          label: 'Close',
          icon: 'down',
          action: 'ha-cover',
          target: entityId,
          value: 'close',
          ...(isDoor ? { confirm: confirmFor('Close') } : {}),
        }),
      );
    }
    return {
      ...base,
      on: cs !== 'closed',
      state: clip(stateText, 60),
      ...(tone ? { tone } : {}),
      ...(buttons.length ? { buttons } : {}),
    };
  }

  if (cap.kind === 'lock') {
    const ls = cap.state.lockState ?? 'unknown';
    const locked = LOCKED_STATES.has(ls);
    const tone: ThingTone | undefined = ls === 'jammed' ? 'bad' : !locked ? 'warn' : 'ok';
    const lockBtn = controlBtn(ctx.connectionRow, readOnly, {
      label: 'Lock',
      icon: 'lock',
      action: 'ha-lock',
      target: entityId,
      value: 'lock',
      confirm: {
        title: clip(`Lock ${label}?`, 80),
        body: 'Whombat locks it right away.',
        button: 'Lock',
      },
    });
    const unlockBtn = controlBtn(ctx.connectionRow, readOnly, {
      label: 'Unlock',
      icon: 'unlock',
      tone: 'danger',
      action: 'ha-lock',
      target: entityId,
      value: 'unlock',
      confirm: {
        title: clip(`Unlock ${label}?`, 80),
        body: 'Whombat unlocks it right away, so anyone there can open it.',
        button: 'Unlock',
      },
    });
    return {
      ...base,
      on: !locked,
      state: clip(LOCK_WORDS[ls] ?? ls, 60),
      tone,
      buttons: locked ? [unlockBtn] : [lockBtn],
    };
  }

  if (cap.kind === 'alarm') {
    const as = cap.state.alarmState ?? 'unknown';
    const armed = as.startsWith('armed_') || as === 'arming' || as === 'pending' || as === 'triggered';
    const tone: ThingTone | undefined =
      as === 'triggered' ? 'bad' : as === 'pending' ? 'warn' : armed ? 'ok' : undefined;
    const buttons =
      cap.meta.needsCode || readOnly
        ? undefined
        : armed
          ? [
              controlBtn(ctx.connectionRow, false, {
                label: 'Disarm',
                icon: 'shield',
                tone: 'danger',
                action: 'ha-alarm',
                target: entityId,
                value: 'disarm',
                confirm: {
                  title: clip(`Disarm ${label}?`, 80),
                  body: 'Whombat disarms it right away.',
                  button: 'Disarm',
                },
              }),
            ]
          : [
              controlBtn(ctx.connectionRow, false, {
                label: 'Arm home',
                icon: 'shield',
                action: 'ha-alarm',
                target: entityId,
                value: 'arm_home',
                confirm: {
                  title: clip(`Arm home?`, 80),
                  body: `Whombat arms ${label} right away.`,
                  button: 'Arm home',
                },
              }),
              controlBtn(ctx.connectionRow, false, {
                label: 'Arm away',
                icon: 'shield',
                action: 'ha-alarm',
                target: entityId,
                value: 'arm_away',
                confirm: {
                  title: clip(`Arm away?`, 80),
                  body: `Whombat arms ${label} right away.`,
                  button: 'Arm away',
                },
              }),
            ];
    return {
      ...base,
      on: armed,
      state: clip(
        cap.meta.needsCode
          ? `${ALARM_WORDS[as] ?? as} · needs its code in Home Assistant`
          : (ALARM_WORDS[as] ?? as),
        60,
      ),
      ...(tone ? { tone } : {}),
      ...(buttons ? { buttons } : {}),
    };
  }

  if (cap.kind === 'climate') {
    const srcUnit = parseTempUnit(cap.meta.unit) ?? cap.source.temperatureUnit ?? houseUnit;
    const cur =
      typeof cap.state.temperature === 'number'
        ? convertTemp(cap.state.temperature, srcUnit, houseUnit)
        : null;
    const target =
      typeof cap.state.targetTemp === 'number' ? convertTemp(cap.state.targetTemp, srcUnit, houseUnit) : null;
    const u = unitLabel(houseUnit);
    const parts = [
      cur !== null ? `Now ${reading1(cur)} ${u}` : null,
      cap.state.hvacMode === 'off'
        ? 'Off'
        : cap.state.hvacMode
          ? cap.state.hvacMode.charAt(0).toUpperCase() + cap.state.hvacMode.slice(1)
          : null,
    ].filter(Boolean);
    const minRaw =
      cap.meta.min !== null ? convertTemp(cap.meta.min, srcUnit, houseUnit) : houseUnit === 'F' ? 45 : 7;
    const maxRaw =
      cap.meta.max !== null ? convertTemp(cap.meta.max, srcUnit, houseUnit) : houseUnit === 'F' ? 95 : 35;
    const min = Math.round(minRaw * 10) / 10;
    const max = Math.max(min, Math.round(maxRaw * 10) / 10);
    const step = cap.meta.step && cap.meta.step > 0 ? cap.meta.step : houseUnit === 'F' ? 1 : 0.5;
    const clamped = target !== null ? Math.min(max, Math.max(min, Math.round(target * 10) / 10)) : null;
    return {
      ...base,
      on: cap.state.hvacMode !== 'off' && cap.state.hvacMode !== null && cap.state.hvacMode !== undefined,
      state: clip(parts.join(' · ') || 'Thermostat', 60),
      ...(clamped !== null && cap.state.hvacMode !== 'off' && !readOnly
        ? {
            stepper: {
              value: clamped,
              min,
              max,
              step,
              unit: u.slice(0, 8),
              button: controlBtn(ctx.connectionRow, false, {
                label: 'Set temperature',
                action: 'ha-temp',
                target: entityId,
              }),
            },
          }
        : {}),
    };
  }

  if (cap.kind === 'button' || cap.kind === 'scene') {
    return {
      ...base,
      buttons: [
        controlBtn(ctx.connectionRow, readOnly, {
          label: cap.kind === 'scene' ? 'Activate' : 'Press',
          icon: 'play',
          action: 'ha-press',
          target: entityId,
        }),
      ],
    };
  }

  if (cap.kind === 'camera') {
    const img = ctx.cameraImage?.(entityId, label);
    return {
      ...base,
      state: 'Live',
      ...(img ? { image: img } : {}),
    };
  }

  if (cap.kind === 'media') {
    const ms = cap.state.mediaState ?? 'idle';
    const title = cap.state.mediaTitle;
    const stateLabel = ms.charAt(0).toUpperCase() + ms.slice(1);
    return {
      ...base,
      on: ms === 'playing',
      state: clip(ms === 'playing' && title ? `${stateLabel} · ${title}` : stateLabel, 60),
    };
  }

  return null;
}

function buildSensorControlFromHouse(
  dev: HouseDevice,
  cap: HouseCapability,
  houseUnit: HouseTempUnit,
  sourceDown: boolean,
): ThingControl | null {
  const entityId = cap.source.entityId;
  if (!entityId || cap.kind !== 'sensor') return null;
  const isPrivate = isPrivateCapabilityControl(cap);
  const base: ThingControl = {
    id: clip(entityId, 200),
    label: clip(dev.name, 60),
    icon: 'sensor',
    ...(isPrivate ? { private: true } : {}),
  };
  if (sourceDown || !dev.available || !cap.available) {
    return { ...base, state: 'Not answering', tone: 'warn' };
  }
  const dc = cap.meta.deviceClass?.toLowerCase() ?? '';
  if (dc === 'temperature') {
    const raw = typeof cap.state.value === 'number' ? cap.state.value : cap.state.temperature;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      const srcUnit = parseTempUnit(cap.meta.unit) ?? cap.source.temperatureUnit ?? houseUnit;
      const converted = convertTemp(raw, srcUnit, houseUnit);
      return { ...base, state: clip(`${reading1(converted)} ${unitLabel(houseUnit)}`, 60) };
    }
  }
  if (typeof cap.state.value === 'number' && Number.isFinite(cap.state.value)) {
    const unit = cap.meta.unit ? ` ${cap.meta.unit}` : '';
    return { ...base, state: clip(`${reading1(cap.state.value)}${unit}`, 60) };
  }
  if (cap.meta.isContact && typeof cap.state.contactOpen === 'boolean') {
    return { ...base, state: cap.state.contactOpen ? 'Open' : 'Closed' };
  }
  if (typeof cap.state.value === 'string' && cap.state.value.length > 0) {
    return { ...base, state: clip(cap.state.value, 60) };
  }
  return null;
}

/** Builds the Home Assistant `controls` panel directly from House's live snapshot for `sourceId`. */
export function buildHouseHaControlsPanel(
  snapshot: HouseSnapshot,
  sourceId: string,
  ctx: HouseHaPanelContext,
  existingPanel?: Extract<ThingPagePanel, { kind: 'controls' }> | null,
): Extract<ThingPagePanel, { kind: 'controls' }> | null {
  const sourceDown = snapshot.sourcesNotAnswering.some((s) => s.sourceId === sourceId);
  const houseUnit: HouseTempUnit = snapshot.temperatureUnit ?? 'C';
  const roomOrder = new Map(snapshot.rooms.map((r, i) => [r.id, { room: r, idx: i }]));

  const groups = new Map<string, { id: string; title: string; order: number; items: ThingControl[] }>();
  const addedIds = new Set<string>();
  const hiddenOrTechnicalEntityIds = new Set<string>();
  const sensorCapsByEntity = new Map<string, { dev: HouseDevice; cap: HouseCapability }>();
  let totalItems = 0;

  for (const dev of snapshot.devices) {
    if (dev.source.sourceId !== sourceId) continue;
    if (dev.hidden || dev.gone || dev.placement === 'technical') {
      for (const cap of dev.capabilities) {
        if (cap.source.entityId) hiddenOrTechnicalEntityIds.add(cap.source.entityId);
      }
      continue;
    }
    for (const cap of dev.capabilities) {
      if (cap.kind === 'sensor' && cap.source.entityId) {
        sensorCapsByEntity.set(cap.source.entityId, { dev, cap });
      }
    }
  }

  const eligibleDevices = snapshot.devices
    .filter((d) => d.source.sourceId === sourceId && !d.hidden && !d.gone && d.placement !== 'technical')
    .sort((a, b) => {
      const ra = a.roomId ? (roomOrder.get(a.roomId)?.idx ?? 9999) : 10_000;
      const rb = b.roomId ? (roomOrder.get(b.roomId)?.idx ?? 9999) : 10_000;
      return ra - rb || (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name);
    });

  const pushToGroup = (groupKey: string, groupTitle: string, groupOrder: number, ctrl: ThingControl) => {
    let group = groups.get(groupKey);
    if (!group) {
      group = { id: groupKey.slice(0, 40), title: groupTitle, order: groupOrder, items: [] };
      groups.set(groupKey, group);
    }
    group.items.push(ctrl);
    addedIds.add(ctrl.id);
    totalItems += 1;
  };

  for (const dev of eligibleDevices) {
    if (totalItems >= CONTROLS_MAX) break;
    const roomInfo = dev.roomId ? roomOrder.get(dev.roomId) : undefined;
    const groupKey = roomInfo ? roomInfo.room.id : 'other';
    const groupTitle = roomInfo ? clip(roomInfo.room.name, 60) : 'Other';
    const groupOrder = roomInfo ? roomInfo.idx : 10_000;

    for (const cap of dev.capabilities) {
      if (totalItems >= CONTROLS_MAX) break;
      const ctrl = buildControlFromCapability(dev, cap, houseUnit, sourceDown, ctx);
      if (!ctrl) continue;
      pushToGroup(groupKey, groupTitle, groupOrder, ctrl);
    }
  }

  // Keep non-controllable sensors that were pinned on Home Assistant's Controls panel (refreshed from House if present),
  // while still respecting House's hidden/technical exclusions.
  if (existingPanel && totalItems < CONTROLS_MAX) {
    for (const existingGroup of existingPanel.groups) {
      for (const item of existingGroup.items) {
        if (totalItems >= CONTROLS_MAX) break;
        if (addedIds.has(item.id) || hiddenOrTechnicalEntityIds.has(item.id)) continue;
        const houseSensor = sensorCapsByEntity.get(item.id);
        if (houseSensor) {
          const rebuilt = buildSensorControlFromHouse(
            houseSensor.dev,
            houseSensor.cap,
            houseUnit,
            sourceDown,
          );
          if (!rebuilt) continue;
          const roomInfo = houseSensor.dev.roomId ? roomOrder.get(houseSensor.dev.roomId) : undefined;
          pushToGroup(
            roomInfo ? roomInfo.room.id : 'other',
            roomInfo ? clip(roomInfo.room.name, 60) : 'Other',
            roomInfo ? roomInfo.idx : 10_000,
            rebuilt,
          );
        } else if (item.icon === 'sensor' && !item.toggle && !item.buttons?.length) {
          pushToGroup(existingGroup.id || 'other', existingGroup.title || 'Other', 10_001, item);
        }
      }
    }
  }

  const ordered = [...groups.values()]
    .sort((a, b) => a.order - b.order)
    .slice(0, 16)
    .map(({ id, title, items }) => ({ id, title, items }));

  if (ordered.length === 0) return null;
  return {
    kind: 'controls',
    id: 'controls',
    place: 'top',
    title: 'Controls',
    meta: `From ${clip(snapshot.name, 60)}`,
    groups: ordered,
    empty: 'No controls answering just now.',
  };
}

/** Builds the Home Assistant `home-now` panel from House's live lights, doors, locks and alarms. */
export function buildHouseHaHomeNowPanel(
  snapshot: HouseSnapshot,
  sourceId: string,
  now: Date,
  timeZone: string,
  basePeopleItems: readonly ThingPageItem[] = [],
): ThingPagePanel | null {
  let lightsTotal = 0;
  let lightsOn = 0;
  let doorsCount = 0;
  const openDoors: Array<{ id: string; name: string; since: Date | null }> = [];
  const locks: Array<{ id: string; name: string; state: string; since: Date | null }> = [];
  const alarms: Array<{ id: string; name: string; state: string }> = [];

  for (const dev of snapshot.devices) {
    if (dev.source.sourceId !== sourceId || dev.hidden || dev.gone || dev.placement === 'technical') continue;
    for (const cap of dev.capabilities) {
      if (!cap.available) continue;
      const since = cap.state.lastChanged ? new Date(cap.state.lastChanged) : null;
      const validSince = since && Number.isFinite(since.getTime()) ? since : null;
      if (cap.kind === 'light') {
        lightsTotal += 1;
        if (cap.state.on === true) lightsOn += 1;
      } else if (cap.kind === 'lock') {
        locks.push({
          id: cap.source.entityId ?? cap.id,
          name: dev.name,
          state: cap.state.lockState ?? 'unknown',
          since: validSince,
        });
      } else if (cap.kind === 'alarm') {
        alarms.push({
          id: cap.source.entityId ?? cap.id,
          name: dev.name,
          state: cap.state.alarmState ?? 'unknown',
        });
      } else if (cap.meta.isContact || (cap.kind === 'cover' && cap.meta.doorKind === 'cover')) {
        doorsCount += 1;
        const isOpen = cap.meta.isContact
          ? cap.state.contactOpen === true
          : cap.state.coverState === 'open' || cap.state.coverState === 'opening';
        if (isOpen) {
          openDoors.push({
            id: cap.source.entityId ?? cap.id,
            name: dev.name,
            since: validSince,
          });
        }
      }
    }
  }

  if (!basePeopleItems.length && !lightsTotal && !doorsCount && !locks.length && !alarms.length) {
    return null;
  }

  const items: ThingPageItem[] = [];
  const push = (id: string, title: string, right: string, tone?: ThingPageItem['tone']) =>
    items.push({
      id: clip(id, 200),
      title: clip(title, 160),
      right: clip(right, 40),
      ...(tone ? { tone } : {}),
    });

  for (const a of alarms.filter((x) => x.state === 'triggered' || x.state === 'pending')) {
    push(a.id, a.name, ALARM_WORDS[a.state] ?? 'Going off', a.state === 'triggered' ? 'bad' : 'warn');
  }
  for (const o of openDoors.sort((a, b) => (a.since?.getTime() ?? 0) - (b.since?.getTime() ?? 0))) {
    const t = sinceWords(o.since, now, timeZone);
    push(o.id, o.name, t ? `Open since ${t}` : 'Open', 'warn');
  }
  const unlockedLocks = locks.filter((l) => !LOCKED_STATES.has(l.state));
  for (const l of unlockedLocks) {
    const t = sinceWords(l.since, now, timeZone);
    const label = LOCK_WORDS[l.state] ?? 'Unlocked';
    push(l.id, l.name, t ? `${label} since ${t}` : label, l.state === 'jammed' ? 'bad' : 'warn');
  }
  for (const p of basePeopleItems) items.push(p);
  for (const a of alarms.filter((x) => x.state !== 'triggered' && x.state !== 'pending')) {
    push(a.id, a.name, ALARM_WORDS[a.state] ?? clip(a.state, 30));
  }
  if (lightsTotal) push('lights', 'Lights', lightsOn ? `${lightsOn} on` : 'All off');
  if (doorsCount && openDoors.length === 0) push('doors', 'Doors and windows', 'All closed', 'ok');
  if (locks.length && unlockedLocks.length === 0) {
    push('locks', 'Locks', locks.length === 1 ? 'Locked' : 'All locked', 'ok');
  }

  // Headline line (same phrasing as Home Assistant's `homeNowLine`).
  const warn: string[] = [];
  if (alarms.some((a) => a.state === 'triggered')) warn.push('The alarm is going off');
  if (openDoors.length === 1 && openDoors[0]) {
    const t = sinceWords(openDoors[0].since, now, timeZone);
    warn.push(`${openDoors[0].name} open${t ? ` since ${t}` : ''}`);
  } else if (openDoors.length > 1) {
    warn.push(`${openDoors.length} doors and windows open`);
  }
  if (unlockedLocks.length === 1 && unlockedLocks[0]) {
    warn.push(`${unlockedLocks[0].name} ${unlockedLocks[0].state === 'jammed' ? 'stuck' : 'unlocked'}`);
  } else if (unlockedLocks.length > 1) {
    warn.push(`${unlockedLocks.length} locks unlocked`);
  }

  let meta: string | null = null;
  if (warn.length) {
    meta = clip(warn.slice(0, 2).join(' · '), 120);
  } else {
    const calm: string[] = [];
    if (basePeopleItems.length) {
      const home = basePeopleItems.filter((p) => p.right === 'Home').length;
      calm.push(home ? `${home} home` : 'Nobody home');
    }
    if (lightsTotal) calm.push(lightsOn ? `${plural(lightsOn, 'light')} on` : 'lights off');
    if (locks.length) calm.push(locks.length === 1 ? 'door locked' : 'all doors locked');
    else if (doorsCount) calm.push('all closed');
    const joined = calm.join(' · ');
    if (joined) meta = clip(joined.charAt(0).toUpperCase() + joined.slice(1), 120);
  }

  return {
    kind: 'list',
    id: 'home-now',
    place: 'main',
    title: 'Home now',
    ...(meta ? { meta } : {}),
    items: items.slice(0, 100),
  };
}

/** Builds the Home Assistant `rooms` panel from House's rooms, names, temperature unit and sensors. */
export function buildHouseHaRoomsPanel(snapshot: HouseSnapshot, sourceId: string): ThingPagePanel | null {
  const houseUnit: HouseTempUnit = snapshot.temperatureUnit ?? 'C';
  const u = unitLabel(houseUnit);
  const byRoom = new Map<string, { temps: number[]; hums: number[] }>();

  for (const dev of snapshot.devices) {
    if (
      dev.source.sourceId !== sourceId ||
      dev.placement !== 'room' ||
      !dev.roomId ||
      dev.hidden ||
      dev.gone
    ) {
      continue;
    }
    for (const cap of dev.capabilities) {
      if (!cap.available) continue;
      const dc = cap.meta.deviceClass?.toLowerCase();
      if (cap.kind === 'sensor' && dc === 'temperature') {
        const val = typeof cap.state.value === 'number' ? cap.state.value : cap.state.temperature;
        if (typeof val === 'number' && Number.isFinite(val)) {
          const capUnit = parseTempUnit(cap.meta.unit) ?? cap.source.temperatureUnit ?? houseUnit;
          const bucket = byRoom.get(dev.roomId) ?? { temps: [], hums: [] };
          bucket.temps.push(convertTemp(val, capUnit, houseUnit));
          byRoom.set(dev.roomId, bucket);
        }
      } else if (cap.kind === 'climate' && typeof cap.state.temperature === 'number') {
        const capUnit = parseTempUnit(cap.meta.unit) ?? cap.source.temperatureUnit ?? houseUnit;
        const bucket = byRoom.get(dev.roomId) ?? { temps: [], hums: [] };
        bucket.temps.push(convertTemp(cap.state.temperature, capUnit, houseUnit));
        byRoom.set(dev.roomId, bucket);
      } else if (cap.kind === 'sensor' && dc === 'humidity') {
        const val = typeof cap.state.value === 'number' ? cap.state.value : null;
        if (typeof val === 'number' && Number.isFinite(val)) {
          const bucket = byRoom.get(dev.roomId) ?? { temps: [], hums: [] };
          bucket.hums.push(val);
          byRoom.set(dev.roomId, bucket);
        }
      }
    }
  }

  const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const items: ThingPageItem[] = [];
  const insideTemps: number[] = [];

  for (const room of [...snapshot.rooms].sort((a, b) => a.position - b.position)) {
    const bucket = byRoom.get(room.id);
    if (!bucket) continue;
    const t = mean(bucket.temps);
    const h = mean(bucket.hums);
    if (t === null && h === null) continue;
    if (t !== null && !OUTDOORS.test(room.name)) insideTemps.push(t);
    const c = t !== null ? convertTemp(t, houseUnit, 'C') : null;
    const right = [t !== null ? `${reading1(t)} ${u}` : null, h !== null ? `${Math.round(h)} %` : null]
      .filter(Boolean)
      .join(' · ');
    items.push({
      id: clip(room.id, 200),
      title: clip(room.name, 160),
      right: clip(right, 40),
      ...(c !== null && !OUTDOORS.test(room.name) && (c < COMFORT.min || c > COMFORT.max)
        ? { tone: 'warn' as const }
        : {}),
    });
  }

  if (items.length === 0) return null;
  const avg = mean(insideTemps);
  const out = snapshot.outsideWeather;
  const metaParts = [
    avg !== null ? `Inside ${degrees(avg)} ${u}` : null,
    out ? `outside ${degrees(convertTemp(out.temp, out.unit, houseUnit))} ${u}` : null,
  ].filter(Boolean);
  const meta = metaParts.join(' · ');
  return {
    kind: 'list',
    id: 'rooms',
    place: 'main',
    title: 'Rooms',
    ...(meta ? { meta: meta.charAt(0).toUpperCase() + meta.slice(1) } : {}),
    items: items.slice(0, 100),
  };
}

/** Builds the Home Assistant `cameras` gallery panel from House's visible camera devices on `sourceId`. */
export function buildHouseHaCamerasPanel(
  snapshot: HouseSnapshot,
  sourceId: string,
  cameraImage?: (entityId: string, alt: string) => ThingImage | undefined,
): ThingPagePanel | null {
  if (!cameraImage) return null;
  const items: ThingGalleryItem[] = [];
  for (const dev of snapshot.devices) {
    if (dev.source.sourceId !== sourceId || dev.hidden || dev.gone) continue;
    const cap = dev.capabilities.find((c) => c.kind === 'camera' && Boolean(c.source.entityId));
    if (!cap?.source.entityId) continue;
    const image = cameraImage(cap.source.entityId, dev.name);
    if (!image) continue;
    items.push({
      id: clip(cap.source.entityId, 200),
      title: clip(dev.name, 160),
      image,
      ...(!dev.available || !cap.available ? { muted: true, note: 'Not answering' } : {}),
    });
  }
  if (items.length === 0) return null;
  return {
    kind: 'gallery',
    id: 'cameras',
    place: 'main',
    title: 'Cameras',
    shape: 'wide',
    items: items.slice(0, 24),
  };
}

/** Pure overlay: replaces Home Assistant panels on `page` with House-backed versions for `sourceId`. */
export function applyHouseToHaPage(
  page: ThingPage,
  snapshot: HouseSnapshot,
  sourceId: string,
  ctx: HouseHaPanelContext,
): ThingPage {
  // Preserve `person.*` entries from an existing `home-now` panel (House doesn't model person trackers).
  const existingPanels = page.tabs.flatMap((t) => t.panels);
  const existingControls = existingPanels.find(
    (p): p is Extract<ThingPagePanel, { kind: 'controls' }> => p.id === 'controls' && p.kind === 'controls',
  );
  const existingHomeNow = existingPanels.find((p) => p.id === 'home-now' && p.kind === 'list');
  const existingPeopleItems =
    existingHomeNow && existingHomeNow.kind === 'list'
      ? existingHomeNow.items.filter((i) => i.id.startsWith('person.'))
      : [];

  const controls = buildHouseHaControlsPanel(snapshot, sourceId, ctx, existingControls);
  const homeNow = buildHouseHaHomeNowPanel(snapshot, sourceId, ctx.now, ctx.timeZone, existingPeopleItems);
  const rooms = buildHouseHaRoomsPanel(snapshot, sourceId);
  const cameras = buildHouseHaCamerasPanel(snapshot, sourceId, ctx.cameraImage);

  const replacements = new Map<string, ThingPagePanel | null>([
    ['controls', controls],
    ['home-now', homeNow],
    ['rooms', rooms],
    ['cameras', cameras],
  ]);

  const placed = new Set<string>();
  const houseUnit: HouseTempUnit = snapshot.temperatureUnit ?? 'C';

  const tabs = page.tabs.map((tab, tabIdx) => {
    const nextPanels: ThingPagePanel[] = [];
    for (const panel of tab.panels) {
      if (replacements.has(panel.id)) {
        placed.add(panel.id);
        const rep = replacements.get(panel.id);
        if (rep) nextPanels.push(rep);
        continue;
      }
      if (panel.id === 'forecast' && panel.kind === 'list' && snapshot.outsideWeather) {
        const ow = snapshot.outsideWeather;
        const temp = convertTemp(ow.temp, ow.unit, houseUnit);
        const cond = conditionWords(ow.condition) ?? ow.condition;
        const nowItem: ThingPageItem = {
          id: 'now',
          title: clip(cond || 'Now', 160),
          right: clip(`${degrees(temp)} ${unitLabel(houseUnit)}`, 40),
        };
        const rest = panel.items.filter((i) => i.id !== 'now');
        nextPanels.push({ ...panel, items: [nowItem, ...rest] });
        continue;
      }
      nextPanels.push(panel);
    }

    // Inject House-backed panels missing from the summary tab (e.g. controls hidden from HA page when House is on).
    if (tabIdx === 0) {
      const injectOrder = ['controls', 'home-now', 'rooms', 'cameras'] as const;
      const toPrepend: ThingPagePanel[] = [];
      const toAppend: ThingPagePanel[] = [];
      for (const id of injectOrder) {
        if (placed.has(id)) continue;
        const rep = replacements.get(id);
        if (!rep) continue;
        placed.add(id);
        if (id === 'controls') toPrepend.push(rep);
        else toAppend.push(rep);
      }
      if (toPrepend.length || toAppend.length) {
        return { ...tab, panels: [...toPrepend, ...nextPanels, ...toAppend] };
      }
    }
    return { ...tab, panels: nextPanels };
  });

  const sourceDown = snapshot.sourcesNotAnswering.some((s) => s.sourceId === sourceId);
  return {
    ...page,
    ...(sourceDown && page.status === 'ok' ? { status: 'warn' as const } : {}),
    refreshS: page.refreshS !== undefined ? Math.min(page.refreshS, 10) : 10,
    tabs,
  };
}

/**
 * Decorates a Home Assistant `ThingPage` for desk widgets from Whombat House when its connection is an
 * enabled House source. Leaves non-House connections and non-HA things untouched.
 */
export async function decorateHaThingPageFromHouse(
  services: Services,
  ctx: WidgetCtx,
  thing: DeskWidgetRef,
  page: ThingPage,
): Promise<ThingPage> {
  if (!thing.startsWith('connection:') || page.catalogId !== 'homeassistant') return page;
  const connectionId = thing.slice('connection:'.length);
  const source = await findEnabledHouseHaSource(services.db, ctx.viewer.burrowId, connectionId);
  if (!source) return page;

  const principalRow = await loadPrincipalRow(services.db, ctx.viewer.principal.id);
  if (!principalRow) return page;

  const viewer: HouseViewer | null = await houseViewerFor(services.db, {
    burrow: { id: ctx.viewer.burrowId },
    principal: principalRow,
  });
  if (!viewer) return page;

  const snapshot = await loadHouseSnapshot(services, ctx.viewer.burrowId);
  if (!snapshot) return page;

  const [connRow] = await services.db
    .select({
      id: catalogConnections.id,
      catalogId: catalogConnections.catalogId,
      access: catalogConnections.access,
      label: catalogConnections.label,
      fields: catalogConnections.fields,
    })
    .from(catalogConnections)
    .where(eq(catalogConnections.id, connectionId));

  const cameraImage = connRow
    ? (entityId: string, alt: string) =>
        thingImage(
          imageRef(
            { services, row: connRow, now: ctx.now },
            { path: `/api/camera_proxy/${entityId}`, snapshot: true },
          ),
          alt,
          'wide',
        )
    : undefined;

  return applyHouseToHaPage(page, snapshot, source.sourceId, {
    now: ctx.now,
    timeZone: ctx.timeZone,
    connectionRow: connRow ?? null,
    cameraImage,
  });
}

/* Routing Home Assistant control actions through House ----------------------------------------------------------- */

/** Maps a Home Assistant control button action + value to a House action (`house.act` or `house.door`). */
export function mapHaControlButtonToHouseAction(params: {
  action: string;
  capKind: HouseCapability['kind'];
  doorKind: string | null;
  value?: string | number | boolean;
}):
  | { op: 'house.act'; command: HouseEverydayAction; everyday: true }
  | { op: 'house.door'; command: { kind: 'door'; command: HouseDoorActionKind }; everyday: false }
  | null {
  const { action, capKind, doorKind, value } = params;
  if (action === 'ha-switch') {
    if (doorKind !== null) return null;
    if (capKind !== 'light' && capKind !== 'switch' && capKind !== 'fan') return null;
    if (value === true) return { op: 'house.act', command: { kind: 'turn_on' }, everyday: true };
    if (value === false) return { op: 'house.act', command: { kind: 'turn_off' }, everyday: true };
    return { op: 'house.act', command: { kind: 'toggle' }, everyday: true };
  }
  if (action === 'ha-press') {
    if (doorKind !== null) return null;
    if (capKind === 'scene') return { op: 'house.act', command: { kind: 'activate_scene' }, everyday: true };
    if (capKind === 'button') return { op: 'house.act', command: { kind: 'press' }, everyday: true };
    return null;
  }
  if (action === 'ha-temp') {
    if (capKind !== 'climate' || typeof value !== 'number' || !Number.isFinite(value)) return null;
    return { op: 'house.act', command: { kind: 'set_temperature', temperature: value }, everyday: true };
  }
  if (action === 'ha-cover') {
    if (capKind !== 'cover') return null;
    if (value !== 'open' && value !== 'close' && value !== 'stop') return null;
    if (doorKind !== null) {
      return { op: 'house.door', command: { kind: 'door', command: value }, everyday: false };
    }
    return { op: 'house.act', command: { kind: 'set_cover', command: value }, everyday: true };
  }
  if (action === 'ha-lock') {
    if (capKind !== 'lock' || (value !== 'lock' && value !== 'unlock')) return null;
    return { op: 'house.door', command: { kind: 'door', command: value }, everyday: false };
  }
  if (action === 'ha-alarm') {
    if (capKind !== 'alarm') return null;
    if (value !== 'arm_home' && value !== 'arm_away' && value !== 'disarm') return null;
    return { op: 'house.door', command: { kind: 'door', command: value }, everyday: false };
  }
  return null;
}

/**
 * If `row` is an enabled Home Assistant House source and `target` matches a visible House capability on it,
 * runs the control through House (`houseAct` or `houseDoor`) so it behaves identically to House and records
 * `house_actions`. Returns `null` when `row` is not a House source or `target` is not in House.
 */
export async function tryHaControlViaHouse(
  services: Services,
  viewer: ConnectionViewer | undefined,
  row: CatalogConnectionRow,
  action: string,
  target: string | undefined,
  value: string | number | boolean | undefined,
): Promise<KindActionResult | null> {
  if (!viewer || row.catalogId !== 'homeassistant' || typeof target !== 'string' || !target) return null;
  const source = await findEnabledHouseHaSource(services.db, viewer.burrowId, row.id);
  if (!source) return null;

  const [cap] = await services.db
    .select()
    .from(houseCapabilities)
    .where(and(eq(houseCapabilities.sourceId, source.sourceId), eq(houseCapabilities.entityId, target)));
  if (!cap) return null;

  const [dev] = await services.db
    .select()
    .from(houseDevices)
    .where(and(eq(houseDevices.id, cap.deviceId), eq(houseDevices.houseId, source.houseId)));
  if (!dev || dev.hidden || dev.goneAt !== null) {
    throw badRequest('That isn’t one of the controls here any more. Read the page again.');
  }

  const roomName = dev.roomId
    ? ((
        await services.db
          .select({ name: houseRooms.name })
          .from(houseRooms)
          .where(eq(houseRooms.id, dev.roomId))
      )[0]?.name ?? null)
    : null;
  const classification = classifyCapability({
    kind: cap.kind,
    engine: dev.engine,
    placement: dev.placement,
    deviceClass: dev.deviceClass,
    ownerSetClass: dev.ownerSetClass,
    entityDeviceClass: cap.meta.deviceClass,
    haDomain: cap.meta.haDomain,
    name: cap.name,
    entityId: cap.entityId,
    roomName,
    readOnly: cap.readOnly || source.readOnly,
    needsCode: cap.meta.needsCode,
  });

  const mapped = mapHaControlButtonToHouseAction({
    action,
    capKind: cap.kind,
    doorKind: classification.doorKind,
    value,
  });
  if (!mapped) {
    throw badRequest('That control does not support this action.');
  }

  const [house] = await services.db.select().from(houses).where(eq(houses.id, source.houseId));
  if (!house) return null;

  const commitOut =
    mapped.op === 'house.act'
      ? await services.pipeline.commit(
          houseAct,
          { deviceId: dev.id, capabilityId: cap.id, action: mapped.command },
          { burrowId: viewer.burrowId, actorId: viewer.principal.id },
        )
      : await services.pipeline.commit(
          houseDoor,
          { deviceId: dev.id, capabilityId: cap.id, action: mapped.command },
          { burrowId: viewer.burrowId, actorId: viewer.principal.id },
        );

  if (commitOut.status !== 'ok') {
    throw conflict('Could not run that control through House.');
  }

  const res = commitOut.result;
  if (res.outcome === 'failed') {
    throw conflict(res.detail || `Home Assistant couldn’t run ${dev.name}.`);
  }

  const label = clip(dev.name, 120);
  const title =
    mapped.command.kind === 'turn_on'
      ? `Turned on ${label}`
      : mapped.command.kind === 'turn_off'
        ? `Turned off ${label}`
        : mapped.command.kind === 'toggle'
          ? `Toggled ${label}`
          : mapped.command.kind === 'set_temperature'
            ? `Set ${label} to ${mapped.command.temperature} ${unitLabel(house.temperatureUnit)}`
            : `Updated ${label}`;

  return {
    message: res.outcome === 'not_confirmed' ? `${title}, waiting for confirmation.` : `${title}.`,
    title: title.slice(0, 200),
    everyday: mapped.everyday,
    ...(res.outcome === 'not_confirmed' ? { uncertain: true } : {}),
  };
}
