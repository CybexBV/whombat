// Pure mapping from Z-Wave JS nodes and Command Classes to Whombat's house model (NativeDevice,
// NativeCapability, HouseCapabilityState), aligned with `ha-mapper.ts` so a device moved from Home
// Assistant presents the same capabilities, classes, units and scales.
import type {
  HouseCapabilityKind,
  HouseCapabilityMeta,
  HouseCapabilityState,
  HouseNameKey,
} from '@whombat/core';
import type { NativeCapability, NativeDevice } from '../integration.js';
import {
  classifyBinarySensor,
  classifyMeter,
  classifyMultilevelSensor,
  classifyNotification,
  GENERIC_BINARY_SWITCH,
  GENERIC_MULTILEVEL_SWITCH,
  inferCoverDeviceClass,
  isMultilevelCover,
  isPlugDevice,
  SPECIFIC_BIN_IRRIGATION,
  SPECIFIC_BIN_TUNABLE_COLOR,
  SPECIFIC_BIN_VALVE,
  SPECIFIC_ML_FAN,
} from './classify-values.js';
import { nodeDeviceKey, valueCapabilityKey, valueLookupKey, type ZwaveValueKeyParts } from './keys.js';
import {
  buildValueIndex,
  computeCapabilityState,
  endpointClass,
  getVal,
  type MappedNodeResult,
  readColorBinding,
  THERMOSTAT_MODE_TO_HA,
  ZWAVE_CC,
  type ZwaveCapabilityBinding,
  type ZwaveNodeSnapshot,
} from './state.js';

export {
  activeSetpointType,
  buildControllerDevice,
  type ColorBinding,
  computeCapabilityState,
  haModeToZwaveThermostatMode,
  type MappedNodeResult,
  mapCentralSceneKey,
  normalizeNodeStatus,
  percentToZwaveLevel,
  snapshotFromZwaveNode,
  ZWAVE_BARRIER_STATE,
  ZWAVE_CC,
  ZWAVE_COLOR_COMPONENT,
  ZWAVE_DOOR_LOCK_MODE,
  type ZwaveCapabilityBinding,
  type ZwaveDeviceClassInfo,
  type ZwaveNodeSnapshot,
  type ZwaveNodeStatusName,
  type ZwaveValueEntry,
  type ZwaveValueMetadataSnapshot,
  zwaveLevelToPercent,
} from './state.js';

const MAX_MATTER_READINGS_PER_DEVICE = 4;

// Window Covering CC parameter ids (odd = position-aware, even = no position).
const WC_POSITION_PARAMS = [13, 15, 17, 19, 21, 1, 3, 5, 7, 9];
const WC_NO_POSITION_PARAMS = [12, 14, 16, 18, 20, 0, 2, 4, 6, 8];
const WC_TILT_POSITION_PARAMS = [23, 11];
const WC_TILT_NO_POSITION_PARAMS = [22, 10];

// ---------------------------------------------------------------------------------------------------------------
// Node -> NativeDevice + bindings mapper
// ---------------------------------------------------------------------------------------------------------------

function registerDependency(
  valueToCaps: Map<string, string[]>,
  vid: ZwaveValueKeyParts,
  capKey: string,
): void {
  const lk = valueLookupKey(vid);
  const existing = valueToCaps.get(lk);
  if (existing) {
    if (!existing.includes(capKey)) existing.push(capKey);
  } else {
    valueToCaps.set(lk, [capKey]);
  }
}

function registerColorDependencies(
  valueToCaps: Map<string, string[]>,
  endpoint: number,
  capKey: string,
): void {
  registerDependency(
    valueToCaps,
    { commandClass: ZWAVE_CC.ColorSwitch, endpoint, property: 'currentColor' },
    capKey,
  );
  registerDependency(
    valueToCaps,
    { commandClass: ZWAVE_CC.ColorSwitch, endpoint, property: 'hexColor' },
    capKey,
  );
  for (let ch = 0; ch <= 4; ch++) {
    registerDependency(
      valueToCaps,
      { commandClass: ZWAVE_CC.ColorSwitch, endpoint, property: 'currentColor', propertyKey: ch },
      capKey,
    );
  }
}

function labelWithEndpoint(base: string, endpoint: number, multiEndpointCount: number): string {
  if (endpoint === 0 || multiEndpointCount <= 1) return base.slice(0, 120);
  return `${base} ${endpoint}`.slice(0, 120);
}

function coverNameForClass(coverClass: string): { label: string; nameKey: HouseNameKey } {
  if (coverClass === 'garage') return { label: 'Garage door', nameKey: 'garage_door' };
  if (coverClass === 'gate') return { label: 'Gate', nameKey: 'gate' };
  if (coverClass === 'door') return { label: 'Door', nameKey: 'door' };
  return { label: 'Cover', nameKey: 'cover' };
}

function isDoorCoverClass(coverClass: string): boolean {
  return coverClass === 'door' || coverClass === 'gate' || coverClass === 'garage';
}

function endpointNameMeta(
  nameKey: HouseNameKey | undefined,
  endpoint: number,
  multiEndpointCount: number,
): { nameKey?: HouseNameKey; nameNumber?: number } {
  if (!nameKey) return {};
  return {
    nameKey,
    ...(endpoint >= 1 && multiEndpointCount > 1 ? { nameNumber: endpoint } : {}),
  };
}

// Home Assistant 2026.12.0 (`homeassistant/components/zwave_js/helpers.py:get_unique_id`, `entity.py`,
// `binary_sensor.py` + `zwave-js-server-python==0.75.0` `zwave_js_server/model/value.py:get_value_id_str`):
// `_attr_unique_id` is `{homeId}.{nodeId}-{cc}-{endpoint}-{property}[-{propertyKey}]`, with `.{stateKey}` appended
// for Notification CC (113) binary sensors.
function zwaveHaUniqueId(
  homeId: number | null | undefined,
  nodeId: number,
  vid: ZwaveValueKeyParts,
): string | null {
  if (typeof homeId !== 'number' || !Number.isFinite(homeId) || homeId <= 0) return null;
  const uintHomeId = Math.trunc(homeId) >>> 0;
  const ep = vid.endpoint ?? 0;
  let valueId = `${nodeId}-${vid.commandClass}-${ep}-${vid.property}`;
  if (vid.propertyKey !== undefined) {
    valueId += `-${vid.propertyKey}`;
  }
  const uid = `${uintHomeId}.${valueId}`;
  return uid.length >= 1 && uid.length <= 255 ? uid : null;
}

function zwaveNotificationHaUniqueIds(
  homeId: number | null | undefined,
  nodeId: number,
  vid: ZwaveValueKeyParts,
  mode: 'notification_nonzero' | 'notification_door_state' | 'notification_opening' | 'notification_mains',
  states: Readonly<Record<string, string>> | undefined,
): string[] | undefined {
  const base = zwaveHaUniqueId(homeId, nodeId, vid);
  if (!base) return undefined;
  let raw: string[];
  if (mode === 'notification_door_state') {
    raw = [`${base}.22`, `${base}.5632`];
  } else if (mode === 'notification_opening') {
    raw =
      String(vid.propertyKey ?? '').toLowerCase() === 'door tilt state'
        ? [`${base}.1`, `${base}.2`]
        : [`${base}.1`];
  } else if (mode === 'notification_mains') {
    raw = [`${base}.3`];
  } else {
    const keys = Object.keys(states ?? {})
      .filter((k) => /^\d+$/.test(k) && Number(k) > 0)
      .sort((a, b) => Number(a) - Number(b))
      .slice(0, 8);
    if (keys.length === 0) return undefined;
    raw = keys.map((k) => `${base}.${k}`);
  }
  const valid = raw.filter((id) => id.length >= 1 && id.length <= 255);
  return valid.length > 0 ? valid : undefined;
}

/**
 * Maps a single Z-Wave node snapshot into Whombat's `NativeDevice`, capability bindings, value-to-capability
 * reverse lookup map, and initial capability states.
 */
export function mapZwaveNode(snapshot: ZwaveNodeSnapshot, stale = false): MappedNodeResult {
  const index = buildValueIndex(snapshot.values);
  const endpoints = [...new Set(snapshot.values.map((v) => v.endpoint))].sort((a, b) => a - b);
  const hasNonZeroEndpoints = endpoints.some((e) => e > 0);

  // Deduplicate root endpoint 0 control CCs that Z-Wave Plus mirrors from endpoint 1.
  const ccPresentOnNonZero = new Set<number>();
  if (hasNonZeroEndpoints) {
    for (const v of snapshot.values) {
      if (v.endpoint > 0) ccPresentOnNonZero.add(v.commandClass);
    }
  }
  const skipRootControlCC = (ep: number, cc: number): boolean => ep === 0 && ccPresentOnNonZero.has(cc);

  const capabilities: NativeCapability[] = [];
  const bindings = new Map<string, ZwaveCapabilityBinding>();
  const valueToCaps = new Map<string, string[]>();
  const readingPriorities = new Map<string, number>();
  const haUid = (vid: ZwaveValueKeyParts): { haUniqueIds?: string[] } => {
    const uid = zwaveHaUniqueId(snapshot.homeId, snapshot.id, vid);
    return uid ? { haUniqueIds: [uid] } : {};
  };

  const addCap = (
    cap: NativeCapability,
    binding: ZwaveCapabilityBinding,
    deps: ZwaveValueKeyParts[],
    readingPriority?: number,
  ) => {
    capabilities.push(cap);
    bindings.set(cap.key, binding);
    for (const d of deps) registerDependency(valueToCaps, d, cap.key);
    if (readingPriority !== undefined) readingPriorities.set(cap.key, readingPriority);
  };

  // Count how many endpoints expose each primary control CC so multi-channel switches get numbered labels.
  const activeEndpointsForCC = (cc: number): number[] =>
    endpoints.filter(
      (ep) =>
        !skipRootControlCC(ep, cc) && snapshot.values.some((v) => v.endpoint === ep && v.commandClass === cc),
    );

  const multiCounts = {
    wc: activeEndpointsForCC(ZWAVE_CC.WindowCovering).length,
    ml: activeEndpointsForCC(ZWAVE_CC.MultilevelSwitch).length,
    bin: activeEndpointsForCC(ZWAVE_CC.BinarySwitch).length,
    color: activeEndpointsForCC(ZWAVE_CC.ColorSwitch).length,
    lock: activeEndpointsForCC(ZWAVE_CC.DoorLock).length,
    barrier: activeEndpointsForCC(ZWAVE_CC.BarrierOperator).length,
    thermo:
      activeEndpointsForCC(ZWAVE_CC.ThermostatMode).length ||
      activeEndpointsForCC(ZWAVE_CC.ThermostatSetpoint).length,
  };

  for (const ep of endpoints) {
    const epValues = snapshot.values.filter((v) => v.endpoint === ep);
    const dc = endpointClass(snapshot, ep);
    const colorBinding = skipRootControlCC(ep, ZWAVE_CC.ColorSwitch) ? null : readColorBinding(index, ep);
    let colorConsumed = false;

    // 1. Window Covering (CC 106)
    let hasWindowCoveringOnEp = false;
    if (!skipRootControlCC(ep, ZWAVE_CC.WindowCovering)) {
      const wcParams = new Set<number>();
      const supported = getVal(index, {
        commandClass: ZWAVE_CC.WindowCovering,
        endpoint: ep,
        property: 'supportedParameters',
      });
      if (Array.isArray(supported?.value)) {
        for (const p of supported.value) {
          if (typeof p === 'number') wcParams.add(p);
        }
      }
      for (const v of epValues) {
        if (v.commandClass === ZWAVE_CC.WindowCovering && typeof v.propertyKey === 'number') {
          wcParams.add(v.propertyKey);
        }
      }
      const posParam =
        WC_POSITION_PARAMS.find((p) => wcParams.has(p)) ?? WC_NO_POSITION_PARAMS.find((p) => wcParams.has(p));
      const tiltParam =
        WC_TILT_POSITION_PARAMS.find((p) => wcParams.has(p)) ??
        WC_TILT_NO_POSITION_PARAMS.find((p) => wcParams.has(p)) ??
        null;

      if (posParam !== undefined) {
        hasWindowCoveringOnEp = true;
        const hasPosition = posParam % 2 === 1;
        const hasTiltPosition = tiltParam !== null && tiltParam % 2 === 1;
        const curId: ZwaveValueKeyParts = {
          commandClass: ZWAVE_CC.WindowCovering,
          endpoint: ep,
          property: 'currentValue',
          propertyKey: posParam,
        };
        const tgtId: ZwaveValueKeyParts = {
          commandClass: ZWAVE_CC.WindowCovering,
          endpoint: ep,
          property: 'targetValue',
          propertyKey: posParam,
        };
        const deps: ZwaveValueKeyParts[] = [curId, tgtId];
        if (tiltParam !== null) {
          deps.push({
            commandClass: ZWAVE_CC.WindowCovering,
            endpoint: ep,
            property: 'currentValue',
            propertyKey: tiltParam,
          });
        }
        const coverClass = inferCoverDeviceClass(dc);
        const isDoor = isDoorCoverClass(coverClass);
        const coverName = coverNameForClass(coverClass);
        const capKey = valueCapabilityKey(snapshot.id, curId);
        addCap(
          {
            key: capKey,
            kind: 'cover',
            name: labelWithEndpoint(coverName.label, ep, multiCounts.wc),
            readOnly: false,
            meta: {
              ...endpointNameMeta(coverName.nameKey, ep, multiCounts.wc),
              deviceClass: coverClass,
              ...(isDoor ? { doorKind: 'cover' as const } : {}),
              supportsPosition: hasPosition,
              supportsTilt: tiltParam !== null,
              supportsStop: true,
              min: 0,
              max: 100,
              step: 1,
            },
            ...haUid(curId),
          },
          {
            type: 'window_covering',
            nodeId: snapshot.id,
            endpoint: ep,
            positionParam: posParam,
            hasPosition,
            tiltParam,
            hasTiltPosition,
            isDoor,
          },
          deps,
        );
      }
    }

    // 2. Multilevel Switch (CC 38): cover, fan, or dimmer light
    let hasMultilevelOnEp = false;
    if (!skipRootControlCC(ep, ZWAVE_CC.MultilevelSwitch)) {
      const hasMl = epValues.some(
        (v) =>
          v.commandClass === ZWAVE_CC.MultilevelSwitch &&
          (v.property === 'currentValue' || v.property === 'targetValue'),
      );
      if (hasMl && !(hasWindowCoveringOnEp && isMultilevelCover(dc))) {
        hasMultilevelOnEp = true;
        const curId: ZwaveValueKeyParts = {
          commandClass: ZWAVE_CC.MultilevelSwitch,
          endpoint: ep,
          property: 'currentValue',
        };
        const tgtId: ZwaveValueKeyParts = {
          commandClass: ZWAVE_CC.MultilevelSwitch,
          endpoint: ep,
          property: 'targetValue',
        };
        const capKey = valueCapabilityKey(snapshot.id, curId);

        if (isMultilevelCover(dc)) {
          const coverClass = inferCoverDeviceClass(dc);
          const isDoor = isDoorCoverClass(coverClass);
          const coverName = coverNameForClass(coverClass);
          addCap(
            {
              key: capKey,
              kind: 'cover',
              name: labelWithEndpoint(coverName.label, ep, multiCounts.ml),
              readOnly: false,
              meta: {
                ...endpointNameMeta(coverName.nameKey, ep, multiCounts.ml),
                deviceClass: coverClass,
                ...(isDoor ? { doorKind: 'cover' as const } : {}),
                supportsPosition: true,
                supportsTilt: false,
                supportsStop: true,
                min: 0,
                max: 100,
                step: 1,
              },
              ...haUid(curId),
            },
            {
              type: 'multilevel_cover',
              nodeId: snapshot.id,
              endpoint: ep,
              currentValueId: curId,
              targetValueId: tgtId,
              isDoor,
            },
            [curId, tgtId],
          );
        } else if (dc?.genericKey === GENERIC_MULTILEVEL_SWITCH && dc.specificKey === SPECIFIC_ML_FAN) {
          addCap(
            {
              key: capKey,
              kind: 'fan',
              name: labelWithEndpoint('Fan', ep, multiCounts.ml),
              readOnly: false,
              meta: { ...endpointNameMeta('fan', ep, multiCounts.ml), min: 0, max: 100, step: 1 },
              ...haUid(curId),
            },
            {
              type: 'multilevel_fan',
              nodeId: snapshot.id,
              endpoint: ep,
              currentValueId: curId,
              targetValueId: tgtId,
            },
            [curId, tgtId],
          );
        } else {
          colorConsumed = colorBinding !== null;
          addCap(
            {
              key: capKey,
              kind: 'light',
              name: labelWithEndpoint('Light', ep, multiCounts.ml),
              readOnly: false,
              meta: {
                ...endpointNameMeta('light', ep, multiCounts.ml),
                supportsBrightness: true,
                supportsColor: colorBinding?.supportsColor ?? false,
                ...(colorBinding?.supportsWhite ? { supportsWhite: true } : {}),
                supportsColorTemp: colorBinding?.supportsColorTemp ?? false,
                ...(colorBinding?.supportsColorTemp
                  ? {
                      minColorTempK: colorBinding.minColorTempK,
                      maxColorTempK: colorBinding.maxColorTempK,
                    }
                  : {}),
              },
              ...haUid(curId),
            },
            {
              type: 'multilevel_light',
              nodeId: snapshot.id,
              endpoint: ep,
              currentValueId: curId,
              targetValueId: tgtId,
              color: colorBinding,
            },
            [curId, tgtId],
          );
          if (colorBinding) registerColorDependencies(valueToCaps, ep, capKey);
        }
      }
    }

    // 3. Binary Switch (CC 37): skipped if Multilevel Switch already owns this endpoint
    if (!hasMultilevelOnEp && !skipRootControlCC(ep, ZWAVE_CC.BinarySwitch)) {
      const hasBin = epValues.some(
        (v) =>
          v.commandClass === ZWAVE_CC.BinarySwitch &&
          (v.property === 'currentValue' || v.property === 'targetValue'),
      );
      if (hasBin) {
        const curId: ZwaveValueKeyParts = {
          commandClass: ZWAVE_CC.BinarySwitch,
          endpoint: ep,
          property: 'currentValue',
        };
        const tgtId: ZwaveValueKeyParts = {
          commandClass: ZWAVE_CC.BinarySwitch,
          endpoint: ep,
          property: 'targetValue',
        };
        const capKey = valueCapabilityKey(snapshot.id, curId);

        let kind: HouseCapabilityKind = 'switch';
        const meta: Partial<HouseCapabilityMeta> = {};
        let baseName = 'Relay';
        let baseNameKey: HouseNameKey = 'relay';

        if (
          colorBinding !== null ||
          (dc?.genericKey === GENERIC_BINARY_SWITCH && dc.specificKey === SPECIFIC_BIN_TUNABLE_COLOR)
        ) {
          kind = 'light';
          baseName = 'Light';
          baseNameKey = 'light';
          colorConsumed = colorBinding !== null;
          meta.supportsBrightness = false;
          meta.supportsColor = colorBinding?.supportsColor ?? false;
          if (colorBinding?.supportsWhite) meta.supportsWhite = true;
          meta.supportsColorTemp = colorBinding?.supportsColorTemp ?? false;
          if (colorBinding?.supportsColorTemp) {
            meta.minColorTempK = colorBinding.minColorTempK;
            meta.maxColorTempK = colorBinding.maxColorTempK;
          }
        } else if (
          dc?.genericKey === GENERIC_BINARY_SWITCH &&
          (dc.specificKey === SPECIFIC_BIN_VALVE || dc.specificKey === SPECIFIC_BIN_IRRIGATION)
        ) {
          kind = 'valve';
          baseName = 'Valve';
          baseNameKey = 'valve';
        } else if (isPlugDevice(snapshot, dc)) {
          kind = 'switch';
          baseName = 'Plug';
          baseNameKey = 'outlet';
          meta.deviceClass = 'outlet';
        } else {
          kind = 'switch';
          baseName = 'Switch';
          baseNameKey = 'relay';
          meta.deviceClass = null;
        }
        Object.assign(meta, endpointNameMeta(baseNameKey, ep, multiCounts.bin));

        addCap(
          {
            key: capKey,
            kind,
            name: labelWithEndpoint(baseName, ep, multiCounts.bin),
            readOnly: false,
            meta,
            ...haUid(curId),
          },
          {
            type: 'binary_switch',
            nodeId: snapshot.id,
            endpoint: ep,
            currentValueId: curId,
            targetValueId: tgtId,
            color: kind === 'light' ? colorBinding : null,
          },
          [curId, tgtId],
        );
        if (kind === 'light' && colorBinding) registerColorDependencies(valueToCaps, ep, capKey);
      }
    }

    // 4. Standalone Color Switch (CC 51) when no Binary/Multilevel Switch exists on this endpoint
    if (colorBinding && !colorConsumed) {
      const capKey = valueCapabilityKey(snapshot.id, colorBinding.currentColorId);
      addCap(
        {
          key: capKey,
          kind: 'light',
          name: labelWithEndpoint('Light', ep, multiCounts.color),
          readOnly: false,
          meta: {
            ...endpointNameMeta('light', ep, multiCounts.color),
            supportsBrightness: false,
            supportsColor: colorBinding.supportsColor,
            ...(colorBinding.supportsWhite ? { supportsWhite: true } : {}),
            supportsColorTemp: colorBinding.supportsColorTemp,
            ...(colorBinding.supportsColorTemp
              ? {
                  minColorTempK: colorBinding.minColorTempK,
                  maxColorTempK: colorBinding.maxColorTempK,
                }
              : {}),
          },
          ...haUid(colorBinding.currentColorId),
        },
        {
          type: 'color_only_light',
          nodeId: snapshot.id,
          endpoint: ep,
          color: colorBinding,
        },
        [colorBinding.currentColorId],
      );
      registerColorDependencies(valueToCaps, ep, capKey);
    }

    // 5. Thermostat Mode (CC 64) + Operating State (CC 66) + Setpoint (CC 67)
    if (
      !skipRootControlCC(ep, ZWAVE_CC.ThermostatMode) ||
      !skipRootControlCC(ep, ZWAVE_CC.ThermostatSetpoint)
    ) {
      const modeEntry = getVal(index, {
        commandClass: ZWAVE_CC.ThermostatMode,
        endpoint: ep,
        property: 'mode',
      });
      const setpointEntries = epValues.filter(
        (v) =>
          v.commandClass === ZWAVE_CC.ThermostatSetpoint &&
          v.property === 'setpoint' &&
          typeof v.propertyKey === 'number',
      );
      if (modeEntry || setpointEntries.length > 0) {
        const opEntry = getVal(index, {
          commandClass: ZWAVE_CC.ThermostatOperatingState,
          endpoint: ep,
          property: 'state',
        });
        const epTemp = getVal(index, {
          commandClass: ZWAVE_CC.MultilevelSensor,
          endpoint: ep,
          property: 'Air temperature',
        });
        const rootTemp =
          ep !== 0
            ? getVal(index, {
                commandClass: ZWAVE_CC.MultilevelSensor,
                endpoint: 0,
                property: 'Air temperature',
              })
            : undefined;
        const tempEntry = epTemp ?? rootTemp;

        const setpointTypes = setpointEntries.map((e) => e.propertyKey as number).sort((a, b) => a - b);
        const primarySetpoint =
          setpointEntries.find((e) => e.propertyKey === 1) ??
          setpointEntries.find((e) => e.propertyKey === 2) ??
          setpointEntries[0];

        const supportedModesEntry = getVal(index, {
          commandClass: ZWAVE_CC.ThermostatMode,
          endpoint: ep,
          property: 'supportedModes',
        });
        let supportedZwaveModes: number[] = [];
        if (Array.isArray(supportedModesEntry?.value)) {
          supportedZwaveModes = supportedModesEntry.value.filter((x): x is number => typeof x === 'number');
        } else if (modeEntry?.metadata?.states) {
          supportedZwaveModes = Object.keys(modeEntry.metadata.states).map(Number).filter(Number.isFinite);
        }
        const hvacModes = [
          ...new Set(
            supportedZwaveModes.map((m) => THERMOSTAT_MODE_TO_HA[m]).filter((m): m is string => Boolean(m)),
          ),
        ];

        const modeId: ZwaveValueKeyParts | null = modeEntry
          ? { commandClass: ZWAVE_CC.ThermostatMode, endpoint: ep, property: 'mode' }
          : null;
        const anchorId: ZwaveValueKeyParts =
          modeId ??
          ({
            commandClass: ZWAVE_CC.ThermostatSetpoint,
            endpoint: ep,
            property: 'setpoint',
            propertyKey: setpointTypes[0] ?? 1,
          } satisfies ZwaveValueKeyParts);

        const unit = primarySetpoint?.metadata?.unit ?? tempEntry?.metadata?.unit ?? '°C';
        const isFahrenheit = unit === '°F' || unit === 'F';
        const deps: ZwaveValueKeyParts[] = [];
        if (modeId) deps.push(modeId);
        if (opEntry) {
          deps.push({ commandClass: ZWAVE_CC.ThermostatOperatingState, endpoint: ep, property: 'state' });
        }
        if (tempEntry) {
          deps.push({
            commandClass: ZWAVE_CC.MultilevelSensor,
            endpoint: tempEntry.endpoint,
            property: 'Air temperature',
          });
        }
        for (const spType of setpointTypes) {
          deps.push({
            commandClass: ZWAVE_CC.ThermostatSetpoint,
            endpoint: ep,
            property: 'setpoint',
            propertyKey: spType,
          });
        }

        const climateHaUniqueIds: string[] = [];
        if (modeId) {
          const uid = zwaveHaUniqueId(snapshot.homeId, snapshot.id, modeId);
          if (uid) climateHaUniqueIds.push(uid);
        } else {
          for (const spType of setpointTypes.slice(0, 8)) {
            const uid = zwaveHaUniqueId(snapshot.homeId, snapshot.id, {
              commandClass: ZWAVE_CC.ThermostatSetpoint,
              endpoint: ep,
              property: 'setpoint',
              propertyKey: spType,
            });
            if (uid) climateHaUniqueIds.push(uid);
          }
        }

        addCap(
          {
            key: valueCapabilityKey(snapshot.id, anchorId),
            kind: 'climate',
            name: labelWithEndpoint('Thermostat', ep, multiCounts.thermo),
            readOnly: false,
            meta: {
              ...endpointNameMeta('thermostat', ep, multiCounts.thermo),
              unit,
              min: primarySetpoint?.metadata?.min ?? (isFahrenheit ? 41 : 5),
              max: primarySetpoint?.metadata?.max ?? (isFahrenheit ? 95 : 35),
              step: 0.5,
              ...(hvacModes.length > 0 ? { hvacModes } : {}),
            },
            ...(climateHaUniqueIds.length > 0 ? { haUniqueIds: climateHaUniqueIds } : {}),
          },
          {
            type: 'climate',
            nodeId: snapshot.id,
            endpoint: ep,
            modeValueId: modeId,
            operatingStateValueId: opEntry
              ? { commandClass: ZWAVE_CC.ThermostatOperatingState, endpoint: ep, property: 'state' }
              : null,
            temperatureValueId: tempEntry
              ? {
                  commandClass: ZWAVE_CC.MultilevelSensor,
                  endpoint: tempEntry.endpoint,
                  property: 'Air temperature',
                }
              : null,
            setpointTypes,
            supportedZwaveModes,
          },
          deps,
        );
      }
    }

    // 6. Door Lock (CC 98) — classified by server as a door
    if (!skipRootControlCC(ep, ZWAVE_CC.DoorLock)) {
      const hasLock = epValues.some(
        (v) =>
          v.commandClass === ZWAVE_CC.DoorLock &&
          (v.property === 'currentMode' || v.property === 'targetMode'),
      );
      if (hasLock) {
        const curId: ZwaveValueKeyParts = {
          commandClass: ZWAVE_CC.DoorLock,
          endpoint: ep,
          property: 'currentMode',
        };
        const tgtId: ZwaveValueKeyParts = {
          commandClass: ZWAVE_CC.DoorLock,
          endpoint: ep,
          property: 'targetMode',
        };
        const durId: ZwaveValueKeyParts = {
          commandClass: ZWAVE_CC.DoorLock,
          endpoint: ep,
          property: 'duration',
        };
        const jammedEntry = getVal(index, {
          commandClass: ZWAVE_CC.Notification,
          endpoint: ep,
          property: 'Access Control',
          propertyKey: 'Lock state',
        });
        const jammedId: ZwaveValueKeyParts | null = jammedEntry
          ? {
              commandClass: ZWAVE_CC.Notification,
              endpoint: ep,
              property: 'Access Control',
              propertyKey: 'Lock state',
            }
          : null;
        const deps: ZwaveValueKeyParts[] = [curId, tgtId, durId];
        if (jammedId) deps.push(jammedId);

        addCap(
          {
            key: valueCapabilityKey(snapshot.id, curId),
            kind: 'lock',
            name: labelWithEndpoint('Lock', ep, multiCounts.lock),
            readOnly: false,
            meta: {
              ...endpointNameMeta('lock', ep, multiCounts.lock),
              doorKind: 'lock',
              needsCode: false,
            },
            ...haUid(curId),
          },
          {
            type: 'door_lock',
            nodeId: snapshot.id,
            endpoint: ep,
            currentModeId: curId,
            targetModeId: tgtId,
            durationId: durId,
            jammedId,
          },
          deps,
        );

        // Expose built-in door status sensor if the lock reports open/closed.
        const doorStatusEntry = getVal(index, {
          commandClass: ZWAVE_CC.DoorLock,
          endpoint: ep,
          property: 'doorStatus',
        });
        if (doorStatusEntry) {
          const dsId: ZwaveValueKeyParts = {
            commandClass: ZWAVE_CC.DoorLock,
            endpoint: ep,
            property: 'doorStatus',
          };
          addCap(
            {
              key: valueCapabilityKey(snapshot.id, dsId),
              kind: 'binary',
              name: labelWithEndpoint('Door', ep, multiCounts.lock),
              readOnly: true,
              meta: {
                ...endpointNameMeta('door', ep, multiCounts.lock),
                deviceClass: 'door',
                isContact: true,
                matter: true,
              },
              ...haUid(dsId),
            },
            {
              type: 'binary',
              nodeId: snapshot.id,
              endpoint: ep,
              valueId: dsId,
              mode: 'door_status',
              isContact: true,
            },
            [dsId],
            1,
          );
        }
      }
    }

    // 7. Barrier Operator (CC 102) — garage door (classified by server as a door)
    if (!skipRootControlCC(ep, ZWAVE_CC.BarrierOperator)) {
      const hasBarrier = epValues.some(
        (v) =>
          v.commandClass === ZWAVE_CC.BarrierOperator &&
          (v.property === 'currentState' || v.property === 'targetState'),
      );
      if (hasBarrier) {
        const curId: ZwaveValueKeyParts = {
          commandClass: ZWAVE_CC.BarrierOperator,
          endpoint: ep,
          property: 'currentState',
        };
        const tgtId: ZwaveValueKeyParts = {
          commandClass: ZWAVE_CC.BarrierOperator,
          endpoint: ep,
          property: 'targetState',
        };
        const posEntry = getVal(index, {
          commandClass: ZWAVE_CC.BarrierOperator,
          endpoint: ep,
          property: 'position',
        });
        const posId: ZwaveValueKeyParts | null = posEntry
          ? { commandClass: ZWAVE_CC.BarrierOperator, endpoint: ep, property: 'position' }
          : null;
        const deps: ZwaveValueKeyParts[] = [curId, tgtId];
        if (posId) deps.push(posId);

        addCap(
          {
            key: valueCapabilityKey(snapshot.id, curId),
            kind: 'cover',
            name: labelWithEndpoint('Garage door', ep, multiCounts.barrier),
            readOnly: false,
            meta: {
              ...endpointNameMeta('garage_door', ep, multiCounts.barrier),
              deviceClass: 'garage',
              doorKind: 'cover',
              supportsPosition: posId !== null,
              supportsTilt: false,
              supportsStop: false,
            },
            ...haUid(curId),
          },
          {
            type: 'barrier_operator',
            nodeId: snapshot.id,
            endpoint: ep,
            currentStateId: curId,
            targetStateId: tgtId,
            positionId: posId,
          },
          deps,
        );
      }
    }

    // 8. Meter (CC 50)
    for (const v of epValues) {
      if (v.commandClass !== ZWAVE_CC.Meter) continue;
      if (skipRootControlCC(ep, ZWAVE_CC.Meter)) continue;
      const cls = classifyMeter(v);
      if (!cls) continue;
      const vid: ZwaveValueKeyParts = {
        commandClass: ZWAVE_CC.Meter,
        endpoint: ep,
        property: v.property,
        ...(v.propertyKey !== undefined ? { propertyKey: v.propertyKey } : {}),
      };
      const baseLabel =
        v.metadata?.label ??
        (cls.deviceClass === 'power'
          ? 'Power'
          : cls.deviceClass === 'energy'
            ? 'Energy'
            : cls.deviceClass === 'voltage'
              ? 'Voltage'
              : cls.deviceClass === 'current'
                ? 'Current'
                : 'Meter');
      const meterEpCount = activeEndpointsForCC(ZWAVE_CC.Meter).length;
      if (cls.kind === 'energy' && cls.metric) {
        addCap(
          {
            key: valueCapabilityKey(snapshot.id, vid),
            kind: 'energy',
            name: labelWithEndpoint(baseLabel, ep, meterEpCount),
            readOnly: true,
            meta: {
              ...endpointNameMeta(cls.nameKey, ep, meterEpCount),
              deviceClass: cls.deviceClass,
              unit: v.metadata?.unit ?? (cls.metric === 'power' ? 'W' : 'kWh'),
              matter: cls.matter,
            },
            ...haUid(vid),
          },
          {
            type: 'energy',
            nodeId: snapshot.id,
            endpoint: ep,
            valueId: vid,
            metric: cls.metric,
            unit: v.metadata?.unit ?? (cls.metric === 'power' ? 'W' : 'kWh'),
          },
          [vid],
          cls.priority,
        );
      } else {
        addCap(
          {
            key: valueCapabilityKey(snapshot.id, vid),
            kind: 'sensor',
            name: labelWithEndpoint(baseLabel, ep, meterEpCount),
            readOnly: true,
            meta: {
              ...endpointNameMeta(cls.nameKey, ep, meterEpCount),
              deviceClass: cls.deviceClass,
              unit: v.metadata?.unit ?? null,
              matter: cls.matter,
            },
            ...haUid(vid),
          },
          {
            type: 'sensor',
            nodeId: snapshot.id,
            endpoint: ep,
            valueId: vid,
            deviceClass: cls.deviceClass,
            unit: v.metadata?.unit ?? null,
          },
          [vid],
          cls.priority,
        );
      }
    }

    // 9. Multilevel Sensor (CC 49)
    const mlSensorEpCount = activeEndpointsForCC(ZWAVE_CC.MultilevelSensor).length;
    for (const v of epValues) {
      if (v.commandClass !== ZWAVE_CC.MultilevelSensor) continue;
      if (v.property === 'supportedSensorTypes' || v.property === 'supportedScales') continue;
      const cls = classifyMultilevelSensor(v);
      const vid: ZwaveValueKeyParts = {
        commandClass: ZWAVE_CC.MultilevelSensor,
        endpoint: ep,
        property: v.property,
        ...(v.propertyKey !== undefined ? { propertyKey: v.propertyKey } : {}),
      };
      const label = v.metadata?.label ?? String(v.property);
      if (cls.kind === 'energy') {
        addCap(
          {
            key: valueCapabilityKey(snapshot.id, vid),
            kind: 'energy',
            name: labelWithEndpoint(label, ep, mlSensorEpCount),
            readOnly: true,
            meta: {
              ...endpointNameMeta(cls.nameKey, ep, mlSensorEpCount),
              deviceClass: 'power',
              unit: v.metadata?.unit ?? 'W',
              matter: cls.matter,
            },
            ...haUid(vid),
          },
          {
            type: 'energy',
            nodeId: snapshot.id,
            endpoint: ep,
            valueId: vid,
            metric: 'power',
            unit: v.metadata?.unit ?? 'W',
          },
          [vid],
          cls.priority,
        );
      } else {
        addCap(
          {
            key: valueCapabilityKey(snapshot.id, vid),
            kind: 'sensor',
            name: labelWithEndpoint(label, ep, mlSensorEpCount),
            readOnly: true,
            meta: {
              ...endpointNameMeta(cls.nameKey, ep, mlSensorEpCount),
              deviceClass: cls.deviceClass,
              unit: v.metadata?.unit ?? null,
              matter: cls.matter,
            },
            ...haUid(vid),
          },
          {
            type: 'sensor',
            nodeId: snapshot.id,
            endpoint: ep,
            valueId: vid,
            deviceClass: cls.deviceClass,
            unit: v.metadata?.unit ?? null,
          },
          [vid],
          cls.priority,
        );
      }
    }

    // 10. Binary Sensor (CC 48)
    const binSensorEpCount = activeEndpointsForCC(ZWAVE_CC.BinarySensor).length;
    for (const v of epValues) {
      if (v.commandClass !== ZWAVE_CC.BinarySensor) continue;
      if (v.property === 'supportedSensorTypes') continue;
      const cls = classifyBinarySensor(String(v.property));
      const vid: ZwaveValueKeyParts = {
        commandClass: ZWAVE_CC.BinarySensor,
        endpoint: ep,
        property: v.property,
      };
      const label = v.metadata?.label ?? String(v.property);
      addCap(
        {
          key: valueCapabilityKey(snapshot.id, vid),
          kind: 'binary',
          name: labelWithEndpoint(label, ep, binSensorEpCount),
          readOnly: true,
          meta: {
            ...endpointNameMeta(cls.nameKey, ep, binSensorEpCount),
            deviceClass: cls.deviceClass,
            ...(cls.isContact ? { isContact: true } : {}),
            matter: cls.matter,
          },
          ...haUid(vid),
        },
        {
          type: 'binary',
          nodeId: snapshot.id,
          endpoint: ep,
          valueId: vid,
          mode: 'boolean',
          isContact: cls.isContact,
        },
        [vid],
        cls.priority,
      );
    }

    // 11. Notification (CC 113)
    const notifEpCount = activeEndpointsForCC(ZWAVE_CC.Notification).length;
    for (const v of epValues) {
      if (v.commandClass !== ZWAVE_CC.Notification) continue;
      const cls = classifyNotification(v);
      if (!cls) continue;
      const vid: ZwaveValueKeyParts = {
        commandClass: ZWAVE_CC.Notification,
        endpoint: ep,
        property: v.property,
        propertyKey: v.propertyKey,
      };
      const label = v.metadata?.label ?? String(v.propertyKey ?? v.property);
      const notifUids = zwaveNotificationHaUniqueIds(
        snapshot.homeId,
        snapshot.id,
        vid,
        cls.mode,
        v.metadata?.states,
      );
      addCap(
        {
          key: valueCapabilityKey(snapshot.id, vid),
          kind: 'binary',
          name: labelWithEndpoint(label, ep, notifEpCount),
          readOnly: true,
          meta: {
            ...endpointNameMeta(cls.nameKey, ep, notifEpCount),
            deviceClass: cls.deviceClass,
            ...(cls.isContact ? { isContact: true } : {}),
            matter: cls.matter,
          },
          ...(notifUids ? { haUniqueIds: notifUids } : {}),
        },
        {
          type: 'binary',
          nodeId: snapshot.id,
          endpoint: ep,
          valueId: vid,
          mode: cls.mode,
          isContact: cls.isContact,
        },
        [vid],
        cls.priority,
      );
    }

    // 12. Central Scene (CC 91)
    for (const v of epValues) {
      if (v.commandClass !== ZWAVE_CC.CentralScene) continue;
      if (v.property !== 'scene' || v.propertyKey === undefined) continue;
      const vid: ZwaveValueKeyParts = {
        commandClass: ZWAVE_CC.CentralScene,
        endpoint: ep,
        property: v.property,
        propertyKey: v.propertyKey,
      };
      const sceneStr = String(v.propertyKey).replace(/^0+/, '') || '0';
      const sceneNum = Number.parseInt(sceneStr, 10);
      const customLabel = v.metadata?.label?.trim();
      const isGenericLabel = !customLabel || /^scene\s+\d+$/i.test(customLabel);
      addCap(
        {
          key: valueCapabilityKey(snapshot.id, vid),
          kind: 'button',
          name: (customLabel || `Button ${sceneStr}`).slice(0, 120),
          readOnly: true,
          meta: {
            ...(isGenericLabel
              ? {
                  nameKey: 'button' as const,
                  ...(Number.isInteger(sceneNum) && sceneNum >= 1 ? { nameNumber: sceneNum } : {}),
                }
              : {}),
            matter: false,
          },
          ...haUid(vid),
        },
        {
          type: 'central_scene',
          nodeId: snapshot.id,
          endpoint: ep,
          valueId: vid,
        },
        [vid],
      );
    }

    // 13. Battery (CC 128)
    for (const v of epValues) {
      if (v.commandClass !== ZWAVE_CC.Battery) continue;
      if (v.property === 'level') {
        const vid: ZwaveValueKeyParts = {
          commandClass: ZWAVE_CC.Battery,
          endpoint: ep,
          property: 'level',
        };
        addCap(
          {
            key: valueCapabilityKey(snapshot.id, vid),
            kind: 'sensor',
            name: 'Battery',
            readOnly: true,
            meta: {
              nameKey: 'battery',
              deviceClass: 'battery',
              unit: '%',
              min: 0,
              max: 100,
              matter: true,
            },
            ...haUid(vid),
          },
          {
            type: 'sensor',
            nodeId: snapshot.id,
            endpoint: ep,
            valueId: vid,
            deviceClass: 'battery',
            unit: '%',
          },
          [vid],
          3,
        );
      } else if (v.property === 'isLow' || v.property === 'rechargeOrReplace') {
        const vid: ZwaveValueKeyParts = {
          commandClass: ZWAVE_CC.Battery,
          endpoint: ep,
          property: v.property,
        };
        addCap(
          {
            key: valueCapabilityKey(snapshot.id, vid),
            kind: 'binary',
            name: 'Low battery',
            readOnly: true,
            meta: {
              nameKey: 'low_battery',
              deviceClass: 'battery',
              matter: false,
            },
            ...haUid(vid),
          },
          {
            type: 'binary',
            nodeId: snapshot.id,
            endpoint: ep,
            valueId: vid,
            mode: v.property === 'isLow' ? 'boolean' : 'battery_replace',
            isContact: false,
          },
          [vid],
          4,
        );
      }
    }

    // 14. Configuration parameters (CC 112) — owner-only device settings (`haDomain`: select / number / input_boolean)
    for (const v of epValues) {
      if (v.commandClass !== ZWAVE_CC.Configuration) continue;
      if (typeof v.property !== 'number') continue;
      if (v.metadata?.writeable === false) continue;
      const vid: ZwaveValueKeyParts = {
        commandClass: ZWAVE_CC.Configuration,
        endpoint: ep,
        property: v.property,
        ...(v.propertyKey !== undefined ? { propertyKey: v.propertyKey } : {}),
      };
      const label = (v.metadata?.label?.trim() || `Parameter ${v.property}`).slice(0, 120);
      const states = v.metadata?.states;
      const hasDiscreteStates =
        Boolean(states) && Object.keys(states ?? {}).length > 0 && v.metadata?.allowManualEntry !== true;

      if (v.metadata?.type === 'boolean') {
        addCap(
          {
            key: valueCapabilityKey(snapshot.id, vid),
            kind: 'switch',
            name: label,
            readOnly: false,
            meta: {
              haDomain: 'input_boolean',
              matter: false,
            },
            ...haUid(vid),
          },
          {
            type: 'setting_boolean',
            nodeId: snapshot.id,
            endpoint: ep,
            valueId: vid,
          },
          [vid],
        );
      } else if (hasDiscreteStates && states) {
        addCap(
          {
            key: valueCapabilityKey(snapshot.id, vid),
            kind: 'button',
            name: label,
            readOnly: false,
            meta: {
              haDomain: 'select',
              options: Object.values(states).map((s) => s.slice(0, 120)),
              matter: false,
            },
            ...haUid(vid),
          },
          {
            type: 'setting_select',
            nodeId: snapshot.id,
            endpoint: ep,
            valueId: vid,
            states,
          },
          [vid],
        );
      } else if (v.metadata?.type === 'number' || typeof v.value === 'number') {
        addCap(
          {
            key: valueCapabilityKey(snapshot.id, vid),
            kind: 'button',
            name: label,
            readOnly: false,
            meta: {
              haDomain: 'number',
              min: v.metadata?.min ?? null,
              max: v.metadata?.max ?? null,
              step: 1,
              unit: v.metadata?.unit ?? null,
              matter: false,
            },
            ...haUid(vid),
          },
          {
            type: 'setting_number',
            nodeId: snapshot.id,
            endpoint: ep,
            valueId: vid,
            min: v.metadata?.min ?? null,
            max: v.metadata?.max ?? null,
            unit: v.metadata?.unit ?? null,
          },
          [vid],
        );
      }
    }

    // 15. Indicator LEDs (CC 135) — owner-only device settings (`haDomain`: number / input_boolean)
    for (const v of epValues) {
      if (v.commandClass !== ZWAVE_CC.Indicator) continue;
      if (v.property === 'identify' || v.property === 'timeout') continue;
      if (v.metadata?.writeable === false) continue;
      const vid: ZwaveValueKeyParts = {
        commandClass: ZWAVE_CC.Indicator,
        endpoint: ep,
        property: v.property,
        ...(v.propertyKey !== undefined ? { propertyKey: v.propertyKey } : {}),
      };
      const label = (v.metadata?.label?.trim() || 'Indicator').slice(0, 120);
      if (v.metadata?.type === 'boolean' || typeof v.value === 'boolean') {
        addCap(
          {
            key: valueCapabilityKey(snapshot.id, vid),
            kind: 'switch',
            name: label,
            readOnly: false,
            meta: {
              haDomain: 'input_boolean',
              matter: false,
            },
            ...haUid(vid),
          },
          {
            type: 'setting_boolean',
            nodeId: snapshot.id,
            endpoint: ep,
            valueId: vid,
          },
          [vid],
        );
      } else if (v.metadata?.type === 'number' || typeof v.value === 'number') {
        addCap(
          {
            key: valueCapabilityKey(snapshot.id, vid),
            kind: 'button',
            name: label,
            readOnly: false,
            meta: {
              haDomain: 'number',
              min: v.metadata?.min ?? 0,
              max: v.metadata?.max ?? 99,
              step: 1,
              unit: v.metadata?.unit ?? null,
              matter: false,
            },
            ...haUid(vid),
          },
          {
            type: 'setting_number',
            nodeId: snapshot.id,
            endpoint: ep,
            valueId: vid,
            min: v.metadata?.min ?? 0,
            max: v.metadata?.max ?? 99,
            unit: v.metadata?.unit ?? null,
          },
          [vid],
        );
      }
    }
  }

  // Enforce at most 4 `matter: true` readings per device, preferring safety, primary sensors/meters, then battery.
  const matterReadings = capabilities
    .filter(
      (c) => (c.kind === 'sensor' || c.kind === 'binary' || c.kind === 'energy') && c.meta.matter === true,
    )
    .sort((a, b) => (readingPriorities.get(a.key) ?? 9) - (readingPriorities.get(b.key) ?? 9));

  for (let i = MAX_MATTER_READINGS_PER_DEVICE; i < matterReadings.length; i++) {
    const cap = matterReadings[i];
    if (cap) cap.meta.matter = false;
  }

  // Compute initial states for every mapped capability.
  const states = new Map<string, HouseCapabilityState>();
  for (const [capKey, binding] of bindings) {
    states.set(capKey, computeCapabilityState(binding, index, snapshot.status, stale));
  }

  const rawName =
    snapshot.name?.trim() ||
    (snapshot.manufacturer && snapshot.model
      ? `${snapshot.manufacturer} ${snapshot.model}`
      : snapshot.model?.trim()) ||
    `Z-Wave node ${snapshot.id}`;

  const device: NativeDevice = {
    key: nodeDeviceKey(snapshot.id),
    name: rawName.slice(0, 120),
    manufacturer: snapshot.manufacturer?.trim() || null,
    model: snapshot.model?.trim() || null,
    suggestedRoom: snapshot.location?.trim() || null,
    capabilities,
  };

  return { device, bindings, valueToCaps, states };
}
