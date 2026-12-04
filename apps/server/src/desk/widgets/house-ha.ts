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
  EMPTY_HOUSE_PERMISSIONS,
  effectiveClimateLimits,
  type HouseActionCommand,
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
  viewerCanActCapability,
  viewerCanSeeCapability,
  viewerHasHouse,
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
import { houseViewerForPrincipal } from '../../house/access';
import { houseAct, houseDoor } from '../../house/commands-actions';
import { haConnectionPaused } from '../../house/ha-paused';
import { loadHouseSnapshot } from '../../house/snapshot';
import { badRequest, conflict } from '../../lib/errors';
import type { Services } from '../../services';
import { imageRef, thingImage } from '../../things/images';
import { buttonRefusal } from '../../things/kinds/buttons';
import { conditionWords, sinceWords } from '../../things/kinds/home/ha-house';
import { HA_PAUSED_BADGE, HA_PAUSED_VERDICT } from '../../things/kinds/home/ha-paused';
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

function canSeeDeviceOnHaDesk(viewer: HouseViewer, dev: HouseDevice): boolean {
  if (dev.hidden || dev.gone || dev.placement === 'technical') return false;
  if (dev.placement === 'unplaced' && viewer.role !== 'owner') return false;
  return true;
}

function controlBtn(
  row: Pick<CatalogConnectionRow, 'catalogId' | 'access' | 'label' | 'fields'> | null,
  allowedByHouse: boolean,
  capReadOnly: boolean,
  spec: Omit<ThingPageButton, 'allowed' | 'reason'>,
): ThingPageButton {
  if (!allowedByHouse) {
    return {
      ...spec,
      allowed: false,
      reason: capReadOnly ? 'This device is read only through House.' : 'You can’t control this device here.',
    };
  }
  const refusal = row ? buttonRefusal({ row }) : null;
  if (refusal) return { ...spec, allowed: false, reason: refusal };
  return { ...spec, allowed: true };
}

function controlIconFor(cap: HouseCapability): ThingControlIcon {
  if (
    (cap.kind === 'switch' || cap.kind === 'button' || cap.kind === 'cover') &&
    cap.meta.doorKind !== null &&
    cap.meta.doorKind !== undefined
  ) {
    return 'door';
  }
  if (cap.kind === 'light') return 'light';
  if (cap.kind === 'fan') return 'fan';
  if (cap.kind === 'switch') return cap.meta.deviceClass === 'outlet' ? 'plug' : 'switch';
  if (cap.kind === 'cover') return 'blind';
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
  if (cap.meta.doorKind !== null && cap.meta.doorKind !== undefined) return true;
  if (cap.meta.isContact) return true;
  const dc = cap.meta.deviceClass?.toLowerCase() ?? '';
  if ((cap.kind === 'sensor' || cap.kind === 'binary') && PRIVATE_BINARY_SENSOR_CLASSES.has(dc)) return true;
  return false;
}

export interface HouseHaPanelContext {
  now: Date;
  timeZone: string;
  viewer: HouseViewer;
  connectionRow: Pick<CatalogConnectionRow, 'id' | 'catalogId' | 'access' | 'label' | 'fields'> | null;
  cameraImage?: (entityId: string, alt: string) => ThingImage | undefined;
  /** True when the House HA source is read-only: keep Home Assistant's own buttons for the owner since presses take the direct path. */
  sourceReadOnly?: boolean;
}

function buildControlFromCapability(
  dev: HouseDevice,
  cap: HouseCapability,
  snapshot: HouseSnapshot,
  sourceDown: boolean,
  ctx: HouseHaPanelContext,
): ThingControl | null {
  const entityId = cap.source.entityId;
  if (!entityId || !CONTROLLABLE_KINDS.has(cap.kind)) return null;
  if (!canSeeDeviceOnHaDesk(ctx.viewer, dev) || !viewerCanSeeCapability(ctx.viewer, cap)) return null;
  if (cap.kind === 'camera' && ctx.viewer.role !== 'owner' && !ctx.viewer.permissions.cameras) return null;

  const houseUnit: HouseTempUnit = snapshot.temperatureUnit ?? 'C';
  const capUnit = parseTempUnit(cap.meta.unit) ?? cap.source.temperatureUnit ?? houseUnit;
  const limits =
    cap.kind === 'climate'
      ? effectiveClimateLimits(dev.climateLimits, snapshot.climateLimits, cap.meta.min, cap.meta.max, {
          houseUnit,
          capabilityUnit: capUnit,
        })
      : undefined;
  const canAct = (action: HouseActionCommand) =>
    viewerCanActCapability(ctx.viewer, cap, action, limits, { houseUnit, capabilityUnit: capUnit });

  const label = capDisplayName(dev, cap);
  const icon = controlIconFor(cap);
  const isDoorCap = cap.meta.doorKind !== null && cap.meta.doorKind !== undefined;
  const isPrivate = isPrivateCapabilityControl(cap);
  const base: ThingControl = {
    id: clip(entityId, 200),
    label,
    icon,
    ...(isPrivate ? { private: true } : {}),
  };
  const unavailable = sourceDown || !dev.available || !cap.available;

  if (unavailable) {
    return {
      ...base,
      state: 'Not answering',
      tone: 'warn',
    };
  }

  // A switch or button marked as a door (pulse gate/buzzer/garage relay) is drawn as a door with one confirmed Open button.
  if ((cap.kind === 'switch' || cap.kind === 'button') && isDoorCap) {
    const pairedContact =
      (cap.meta.pairedContactId
        ? dev.capabilities.find((c) => c.id === cap.meta.pairedContactId)
        : dev.capabilities.find((c) => c.meta.isContact)) ?? null;
    const contactVisible = pairedContact !== null && viewerCanSeeCapability(ctx.viewer, pairedContact);
    const open =
      contactVisible && typeof pairedContact.state.contactOpen === 'boolean'
        ? pairedContact.state.contactOpen
        : null;
    return {
      ...base,
      icon: 'door',
      private: true,
      ...(open !== null ? { on: open, state: open ? 'Open' : 'Closed' } : { state: 'Door' }),
      ...(open === true ? { tone: 'warn' as const } : {}),
      buttons: [
        controlBtn(ctx.connectionRow, canAct({ kind: 'door', command: 'open' }), cap.readOnly, {
          label: 'Open',
          icon: 'open',
          action: cap.kind === 'button' ? 'ha-press' : 'ha-switch',
          target: entityId,
          value: true,
          confirm: {
            title: clip(`Open ${label}?`, 80),
            body: 'Whombat opens it right away, wherever anyone is.',
            button: 'Open',
          },
        }),
      ],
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
      toggle: controlBtn(ctx.connectionRow, canAct({ kind: isOn ? 'turn_off' : 'turn_on' }), cap.readOnly, {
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
    const tone: ThingTone | undefined = isDoorCap && (cs === 'open' || cs === 'opening') ? 'warn' : undefined;
    const confirmFor = (verb: string) => ({
      title: clip(`${verb} ${label}?`, 80),
      body: `Whombat ${verb.toLowerCase()}s it right away, wherever anyone is.`,
      button: verb,
    });
    const buttons: ThingPageButton[] = [];
    if (cs !== 'open') {
      const openAction: HouseActionCommand = isDoorCap
        ? { kind: 'door', command: 'open' }
        : { kind: 'set_cover', command: 'open' };
      buttons.push(
        controlBtn(ctx.connectionRow, canAct(openAction), cap.readOnly, {
          label: 'Open',
          icon: 'up',
          action: 'ha-cover',
          target: entityId,
          value: 'open',
          ...(isDoorCap ? { confirm: confirmFor('Open') } : {}),
        }),
      );
    }
    if (cs !== 'closed') {
      const closeAction: HouseActionCommand = isDoorCap
        ? { kind: 'door', command: 'close' }
        : { kind: 'set_cover', command: 'close' };
      buttons.push(
        controlBtn(ctx.connectionRow, canAct(closeAction), cap.readOnly, {
          label: 'Close',
          icon: 'down',
          action: 'ha-cover',
          target: entityId,
          value: 'close',
          ...(isDoorCap ? { confirm: confirmFor('Close') } : {}),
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
    const lockWord = LOCK_WORDS[ls] ?? ls;
    if (cap.meta.needsCode) {
      return {
        ...base,
        on: !locked,
        state: clip(`${lockWord} · needs its code in Home Assistant`, 60),
        tone,
      };
    }
    const lockBtn = controlBtn(ctx.connectionRow, canAct({ kind: 'door', command: 'lock' }), cap.readOnly, {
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
    const unlockBtn = controlBtn(
      ctx.connectionRow,
      canAct({ kind: 'door', command: 'unlock' }),
      cap.readOnly,
      {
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
      },
    );
    return {
      ...base,
      on: !locked,
      state: clip(lockWord, 60),
      tone,
      buttons: locked ? [unlockBtn] : [lockBtn],
    };
  }

  if (cap.kind === 'alarm') {
    const as = cap.state.alarmState ?? 'unknown';
    const armed = as.startsWith('armed_') || as === 'arming' || as === 'pending' || as === 'triggered';
    const tone: ThingTone | undefined =
      as === 'triggered' ? 'bad' : as === 'pending' ? 'warn' : armed ? 'ok' : undefined;
    const buttons = cap.meta.needsCode
      ? undefined
      : armed
        ? [
            controlBtn(ctx.connectionRow, canAct({ kind: 'door', command: 'disarm' }), cap.readOnly, {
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
            controlBtn(ctx.connectionRow, canAct({ kind: 'door', command: 'arm_home' }), cap.readOnly, {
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
            controlBtn(ctx.connectionRow, canAct({ kind: 'door', command: 'arm_away' }), cap.readOnly, {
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
    // Keep climate display and stepper in the capability's own unit so `ha-temp` matches `ha-controls.ts` without double conversion.
    const cur = typeof cap.state.temperature === 'number' ? cap.state.temperature : null;
    const target = typeof cap.state.targetTemp === 'number' ? cap.state.targetTemp : null;
    const u = unitLabel(capUnit);
    const parts = [
      cur !== null ? `Now ${reading1(cur)} ${u}` : null,
      cap.state.hvacMode === 'off'
        ? 'Off'
        : cap.state.hvacMode
          ? cap.state.hvacMode.charAt(0).toUpperCase() + cap.state.hvacMode.slice(1)
          : null,
    ].filter(Boolean);
    let minRaw = cap.meta.min !== null ? cap.meta.min : capUnit === 'F' ? 45 : 7;
    let maxRaw = cap.meta.max !== null ? cap.meta.max : capUnit === 'F' ? 95 : 35;
    if (ctx.viewer.role !== 'owner' && limits && limits !== 'none') {
      const limUnit = limits.unit ?? houseUnit;
      if (limits.minTemp !== null) minRaw = Math.max(minRaw, convertTemp(limits.minTemp, limUnit, capUnit));
      if (limits.maxTemp !== null) maxRaw = Math.min(maxRaw, convertTemp(limits.maxTemp, limUnit, capUnit));
    }
    const min = Math.round(minRaw * 10) / 10;
    const max = Math.round(maxRaw * 10) / 10;
    const step = cap.meta.step && cap.meta.step > 0 ? cap.meta.step : capUnit === 'F' ? 1 : 0.5;
    const canAdjustTemp =
      max >= min &&
      target !== null &&
      cap.state.hvacMode !== 'off' &&
      viewerCanActCapability(ctx.viewer, cap, undefined, limits);
    const clamped = canAdjustTemp ? Math.min(max, Math.max(min, Math.round(target * 10) / 10)) : null;
    return {
      ...base,
      on: cap.state.hvacMode !== 'off' && cap.state.hvacMode !== null && cap.state.hvacMode !== undefined,
      state: clip(parts.join(' · ') || 'Thermostat', 60),
      ...(clamped !== null
        ? {
            stepper: {
              value: clamped,
              min,
              max,
              step,
              unit: u.slice(0, 8),
              button: controlBtn(
                ctx.connectionRow,
                canAct({ kind: 'set_temperature', temperature: clamped, unit: capUnit }),
                cap.readOnly,
                {
                  label: 'Set temperature',
                  action: 'ha-temp',
                  target: entityId,
                },
              ),
            },
          }
        : {}),
    };
  }

  if (cap.kind === 'button' || cap.kind === 'scene') {
    const pressAction: HouseActionCommand =
      cap.kind === 'scene' ? { kind: 'activate_scene' } : { kind: 'press' };
    return {
      ...base,
      buttons: [
        controlBtn(ctx.connectionRow, canAct(pressAction), cap.readOnly, {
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
  viewer: HouseViewer,
): ThingControl | null {
  const entityId = cap.source.entityId;
  if (!entityId || (cap.kind !== 'sensor' && cap.kind !== 'binary' && cap.kind !== 'energy')) return null;
  if (!canSeeDeviceOnHaDesk(viewer, dev) || !viewerCanSeeCapability(viewer, cap)) return null;
  const isPrivate = isPrivateCapabilityControl(cap);
  const base: ThingControl = {
    id: clip(entityId, 200),
    label: clip(dev.name, 60),
    icon: cap.meta.isContact ? 'door' : 'sensor',
    ...(isPrivate ? { private: true } : {}),
  };
  if (sourceDown || !dev.available || !cap.available) {
    return { ...base, state: 'Not answering', tone: 'warn' };
  }
  const dc = cap.meta.deviceClass?.toLowerCase() ?? '';
  if (cap.kind === 'sensor' && dc === 'temperature') {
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
    return {
      ...base,
      on: cap.state.contactOpen,
      state: cap.state.contactOpen ? 'Open' : 'Closed',
      ...(cap.state.contactOpen ? { tone: 'warn' as const } : {}),
    };
  }
  if (typeof cap.state.on === 'boolean') {
    return { ...base, on: cap.state.on, state: cap.state.on ? 'On' : 'Off' };
  }
  if (typeof cap.state.value === 'string' && cap.state.value.length > 0) {
    return { ...base, state: clip(cap.state.value, 60) };
  }
  return null;
}

/**
 * Refreshes the pinned items of Home Assistant's `controls` panel from House's live snapshot for `sourceId`.
 * Keeps the person's pinned favourites list rather than replacing it with every device in the house, dropping
 * items that are hidden, gone, Technical, or not visible to `ctx.viewer`.
 */
export function buildHouseHaControlsPanel(
  snapshot: HouseSnapshot,
  sourceId: string,
  ctx: HouseHaPanelContext,
  existingPanel?: Extract<ThingPagePanel, { kind: 'controls' }> | null,
): Extract<ThingPagePanel, { kind: 'controls' }> | null {
  if (!existingPanel) return null;
  const sourceDown = snapshot.sourcesNotAnswering.some((s) => s.sourceId === sourceId);
  const houseUnit: HouseTempUnit = snapshot.temperatureUnit ?? 'C';
  const roomOrder = new Map(snapshot.rooms.map((r, i) => [r.id, { room: r, idx: i }]));

  const entityIndex = new Map<string, { dev: HouseDevice; cap: HouseCapability }>();
  for (const dev of snapshot.devices) {
    if (dev.source.sourceId !== sourceId) continue;
    for (const cap of dev.capabilities) {
      if (cap.source.entityId) {
        entityIndex.set(cap.source.entityId, { dev, cap });
      }
    }
  }

  const groups = new Map<string, { id: string; title: string; order: number; items: ThingControl[] }>();
  const addedIds = new Set<string>();
  let totalItems = 0;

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

  for (let groupIdx = 0; groupIdx < existingPanel.groups.length; groupIdx++) {
    const existingGroup = existingPanel.groups[groupIdx];
    if (!existingGroup) continue;
    for (const item of existingGroup.items) {
      if (totalItems >= CONTROLS_MAX) break;
      if (addedIds.has(item.id)) continue;
      const hit = entityIndex.get(item.id);
      if (hit) {
        if (!canSeeDeviceOnHaDesk(ctx.viewer, hit.dev) || !viewerCanSeeCapability(ctx.viewer, hit.cap)) {
          continue;
        }
        let rebuilt =
          buildControlFromCapability(hit.dev, hit.cap, snapshot, sourceDown, ctx) ??
          buildSensorControlFromHouse(hit.dev, hit.cap, houseUnit, sourceDown, ctx.viewer);
        if (!rebuilt) continue;
        // On a read-only House source, presses take Home Assistant's direct path: keep HA's own working buttons for the owner.
        if (
          ctx.sourceReadOnly &&
          ctx.viewer.role === 'owner' &&
          !sourceDown &&
          hit.dev.available &&
          hit.cap.available
        ) {
          const { toggle: _t, buttons: _b, stepper: _s, ...rest } = rebuilt;
          rebuilt = {
            ...rest,
            ...(item.toggle
              ? {
                  toggle:
                    rebuilt.on !== undefined
                      ? { ...item.toggle, label: rebuilt.on ? 'Turn off' : 'Turn on' }
                      : item.toggle,
                }
              : {}),
            ...(item.buttons?.length ? { buttons: item.buttons } : {}),
            ...(item.stepper ? { stepper: item.stepper } : {}),
          };
        }
        const roomInfo = hit.dev.roomId ? roomOrder.get(hit.dev.roomId) : undefined;
        pushToGroup(
          roomInfo ? roomInfo.room.id : 'other',
          roomInfo ? clip(roomInfo.room.name, 60) : 'Other',
          roomInfo ? roomInfo.idx : 10_000,
          rebuilt,
        );
      } else if (ctx.viewer.role === 'owner') {
        // Keep pinned HA entities not modeled by House (e.g. scripts/helpers) for the owner only.
        pushToGroup(existingGroup.id || 'other', existingGroup.title || 'Other', 10_001 + groupIdx, item);
      }
    }
  }

  const ordered = [...groups.values()]
    .sort((a, b) => a.order - b.order)
    .slice(0, 16)
    .map(({ id, title, items }) => ({ id, title, items }));

  if (ordered.length === 0) return null;
  return {
    ...existingPanel,
    groups: ordered,
  };
}

/**
 * Builds the `home-now` panel from House's live lights, doors, locks and alarms visible to `viewer`: of one source (a
 * Home Assistant connection's page), or of every source when `sourceId` is null (House's own widgets).
 */
export function buildHouseHaHomeNowPanel(
  snapshot: HouseSnapshot,
  sourceId: string | null,
  now: Date,
  timeZone: string,
  viewer: HouseViewer,
  basePeopleItems: readonly ThingPageItem[] = [],
): ThingPagePanel | null {
  const peopleItems = viewerHasHouse(viewer) ? basePeopleItems : [];
  let lightsTotal = 0;
  let lightsOn = 0;
  let doorsCount = 0;
  const openDoors: Array<{ id: string; name: string; since: Date | null }> = [];
  const locks: Array<{ id: string; name: string; state: string; since: Date | null }> = [];
  const alarms: Array<{ id: string; name: string; state: string }> = [];

  for (const dev of snapshot.devices) {
    if ((sourceId !== null && dev.source.sourceId !== sourceId) || !canSeeDeviceOnHaDesk(viewer, dev))
      continue;
    for (const cap of dev.capabilities) {
      if (!cap.available || !viewerCanSeeCapability(viewer, cap)) continue;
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

  if (!peopleItems.length && !lightsTotal && !doorsCount && !locks.length && !alarms.length) {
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
  for (const p of peopleItems) items.push(p);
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
    if (peopleItems.length) {
      const home = peopleItems.filter((p) => p.right === 'Home').length;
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

/** Builds the `rooms` panel from House's rooms, names, temperature unit and sensors visible to `viewer` (null: every source). */
export function buildHouseHaRoomsPanel(
  snapshot: HouseSnapshot,
  sourceId: string | null,
  viewer: HouseViewer,
): ThingPagePanel | null {
  if (!viewerHasHouse(viewer)) return null;
  const houseUnit: HouseTempUnit = snapshot.temperatureUnit ?? 'C';
  const u = unitLabel(houseUnit);
  const byRoom = new Map<string, { temps: number[]; hums: number[] }>();

  for (const dev of snapshot.devices) {
    if (
      (sourceId !== null && dev.source.sourceId !== sourceId) ||
      dev.placement !== 'room' ||
      !dev.roomId ||
      !canSeeDeviceOnHaDesk(viewer, dev)
    ) {
      continue;
    }
    for (const cap of dev.capabilities) {
      if (!cap.available || !viewerCanSeeCapability(viewer, cap)) continue;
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

/**
 * Builds the `cameras` gallery panel from House's visible non-Technical camera devices on `sourceId` (null: every
 * source); `cameraImage` signs each camera's picture the way its page serves it.
 */
export function buildHouseHaCamerasPanel(
  snapshot: HouseSnapshot,
  sourceId: string | null,
  viewer: HouseViewer,
  cameraImage?: (cap: HouseCapability, alt: string) => ThingImage | undefined,
): ThingPagePanel | null {
  if (!cameraImage) return null;
  if (viewer.role !== 'owner' && !viewer.permissions.cameras) return null;
  const items: ThingGalleryItem[] = [];
  for (const dev of snapshot.devices) {
    if ((sourceId !== null && dev.source.sourceId !== sourceId) || !canSeeDeviceOnHaDesk(viewer, dev))
      continue;
    const cap = dev.capabilities.find((c) => c.kind === 'camera' && viewerCanSeeCapability(viewer, c));
    if (!cap) continue;
    const image = cameraImage(cap, dev.name);
    if (!image) continue;
    items.push({
      id: clip(cap.source.entityId ?? cap.id, 200),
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

/** Pure overlay: replaces Home Assistant panels on `page` with viewer-filtered House-backed versions for `sourceId`. */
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
  const homeNow = buildHouseHaHomeNowPanel(
    snapshot,
    sourceId,
    ctx.now,
    ctx.timeZone,
    ctx.viewer,
    existingPeopleItems,
  );
  const rooms = buildHouseHaRoomsPanel(snapshot, sourceId, ctx.viewer);
  const haCameraImage = ctx.cameraImage;
  const cameras = buildHouseHaCamerasPanel(
    snapshot,
    sourceId,
    ctx.viewer,
    haCameraImage
      ? (cap, alt) => (cap.source.entityId ? haCameraImage(cap.source.entityId, alt) : undefined)
      : undefined,
  );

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
      if (
        panel.id === 'forecast' &&
        panel.kind === 'list' &&
        snapshot.outsideWeather &&
        viewerHasHouse(ctx.viewer)
      ) {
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

    // Inject missing House-backed summary panels (`controls` stays pinned-only and is never synthesized from scratch).
    if (tabIdx === 0) {
      const injectOrder = ['home-now', 'rooms', 'cameras'] as const;
      const toAppend: ThingPagePanel[] = [];
      for (const id of injectOrder) {
        if (placed.has(id)) continue;
        const rep = replacements.get(id);
        if (!rep) continue;
        placed.add(id);
        toAppend.push(rep);
      }
      if (toAppend.length) {
        return { ...tab, panels: [...nextPanels, ...toAppend] };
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
 * enabled House source. Follows the viewer's House permissions (owner or active member).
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
  if (!source) {
    // Paused in House: the widget says so and shows nothing of Home Assistant, rather than reading it directly.
    if (await haConnectionPaused(services.db, connectionId)) {
      const summary = page.tabs.find((t) => t.key === 'overview') ?? page.tabs[0];
      return {
        ...page,
        status: 'unknown',
        badge: HA_PAUSED_BADGE,
        verdict: HA_PAUSED_VERDICT,
        buttons: [],
        tabs: summary ? [summary] : page.tabs,
      };
    }
    return page;
  }

  const viewer: HouseViewer = (await houseViewerForPrincipal(
    services.db,
    ctx.viewer.burrowId,
    ctx.viewer.principal.id,
  )) ?? { role: 'member', permissions: EMPTY_HOUSE_PERMISSIONS };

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
    viewer,
    connectionRow: connRow ?? null,
    cameraImage,
    sourceReadOnly: source.readOnly,
  });
}

/* Routing Home Assistant control actions through House ----------------------------------------------------------- */

/** Maps a Home Assistant control button action + value to a House action (`house.act` or `house.door`). */
export function mapHaControlButtonToHouseAction(params: {
  action: string;
  capKind: HouseCapability['kind'];
  doorKind: string | null;
  value?: string | number | boolean;
  /** Unit of `value` for `ha-temp` (the capability/source unit matching `ha-controls.ts`). */
  tempUnit?: HouseTempUnit;
}):
  | { op: 'house.act'; command: HouseEverydayAction; everyday: true }
  | { op: 'house.door'; command: { kind: 'door'; command: HouseDoorActionKind }; everyday: false }
  | null {
  const { action, capKind, doorKind, value, tempUnit } = params;
  if (action === 'ha-switch') {
    if (doorKind === 'pulse' && (capKind === 'switch' || capKind === 'button')) {
      if (value === false) return null;
      return { op: 'house.door', command: { kind: 'door', command: 'open' }, everyday: false };
    }
    if (doorKind !== null) return null;
    if (capKind !== 'light' && capKind !== 'switch' && capKind !== 'fan') return null;
    if (value === true) return { op: 'house.act', command: { kind: 'turn_on' }, everyday: true };
    if (value === false) return { op: 'house.act', command: { kind: 'turn_off' }, everyday: true };
    return { op: 'house.act', command: { kind: 'toggle' }, everyday: true };
  }
  if (action === 'ha-press') {
    if (doorKind === 'pulse' && (capKind === 'button' || capKind === 'switch')) {
      return { op: 'house.door', command: { kind: 'door', command: 'open' }, everyday: false };
    }
    if (doorKind !== null) return null;
    if (capKind === 'scene') return { op: 'house.act', command: { kind: 'activate_scene' }, everyday: true };
    if (capKind === 'button') return { op: 'house.act', command: { kind: 'press' }, everyday: true };
    return null;
  }
  if (action === 'ha-temp') {
    if (capKind !== 'climate' || typeof value !== 'number' || !Number.isFinite(value)) return null;
    return {
      op: 'house.act',
      command: { kind: 'set_temperature', temperature: value, ...(tempUnit ? { unit: tempUnit } : {}) },
      everyday: true,
    };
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

function formatHouseHaActionTitle(
  label: string,
  command: HouseActionCommand,
  defaultUnit: HouseTempUnit,
): string {
  switch (command.kind) {
    case 'turn_on':
      return `Turned on ${label}`;
    case 'turn_off':
      return `Turned off ${label}`;
    case 'toggle':
      return `Toggled ${label}`;
    case 'set_temperature':
      return `Set ${label} to ${command.temperature} ${unitLabel(command.unit ?? defaultUnit)}`;
    case 'set_cover':
      if (command.command === 'open') return `Opened ${label}`;
      if (command.command === 'close') return `Closed ${label}`;
      if (command.command === 'stop') return `Stopped ${label}`;
      return `Set ${label}`;
    case 'press':
      return `Pressed ${label}`;
    case 'activate_scene':
      return `Activated ${label}`;
    case 'door': {
      switch (command.command) {
        case 'lock':
          return `Locked ${label}`;
        case 'unlock':
          return `Unlocked ${label}`;
        case 'open':
          return `Opened ${label}`;
        case 'close':
          return `Closed ${label}`;
        case 'stop':
          return `Stopped ${label}`;
        case 'arm_home':
          return `Armed ${label} at home`;
        case 'arm_away':
          return `Armed ${label} (away)`;
        case 'disarm':
          return `Disarmed ${label}`;
      }
      return `Updated ${label}`;
    }
    default:
      return `Updated ${label}`;
  }
}

/**
 * If `row` is an enabled, writable Home Assistant House source and `target` matches a visible House capability
 * on it, runs the control through House (`houseAct` or `houseDoor`) so it behaves identically to House and
 * records `house_actions`. Returns `null` when `row` is not a House source, when the House source is read-only
 * (so the HA connection page's own controls keep working under the connection's access), or when `target` is
 * not in House.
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
  // Paused in House: refused here too, never sent to Home Assistant directly instead.
  if (!source && (await haConnectionPaused(services.db, row.id))) {
    throw conflict('Home Assistant is paused in House. Resume it there to use it again.');
  }
  if (!source || source.readOnly) return null;

  const [cap] = await services.db
    .select()
    .from(houseCapabilities)
    .where(and(eq(houseCapabilities.sourceId, source.sourceId), eq(houseCapabilities.entityId, target)));
  if (!cap) return null;

  const [dev] = await services.db
    .select()
    .from(houseDevices)
    .where(and(eq(houseDevices.id, cap.deviceId), eq(houseDevices.houseId, source.houseId)));
  if (!dev || dev.goneAt !== null) {
    throw badRequest('That isn’t one of the controls here any more. Read the page again.');
  }
  // Hidden devices stay visible on Home Assistant's own connection page: let presses take HA's direct path.
  if (dev.hidden) return null;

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
    doorKind: cap.meta.doorKind,
    haDomain: cap.meta.haDomain,
    name: cap.name,
    entityId: cap.entityId,
    roomName,
    readOnly: cap.readOnly || source.readOnly,
    needsCode: cap.meta.needsCode,
    entityCategory: cap.meta.entityCategory,
  });

  const capUnit = parseTempUnit(cap.meta.unit) ?? source.temperatureUnit;
  const mapped = mapHaControlButtonToHouseAction({
    action,
    capKind: cap.kind,
    doorKind: classification.doorKind,
    value,
    tempUnit: capUnit,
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
  const title = formatHouseHaActionTitle(label, mapped.command, house.temperatureUnit);

  return {
    message: res.outcome === 'not_confirmed' ? `${title}, waiting for confirmation.` : `${title}.`,
    title: title.slice(0, 200),
    everyday: mapped.everyday,
    ...(mapped.op === 'house.door' ? { alreadyLogged: true } : {}),
    ...(res.outcome === 'not_confirmed' ? { uncertain: true } : {}),
  };
}
