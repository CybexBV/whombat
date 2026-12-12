/**
 * `@whombat/core/devices/shelly` — pure, dependency-free Shelly Gen 1 / Gen 2 / Gen 3 / Gen 4
 * and CoIoT hardware definitions shared between Whombat and Whombat Home
 * (docs/platform/plan.md, docs/decisions/shared-platform.md).
 *
 * Uses zero external imports and no Node-only APIs (`Buffer`, `dgram`, `http`). Carries only
 * read-only hardware facts, capability extraction, model validation, conversions, and payload
 * decoders. HTTP/UDP/WebSocket transports, credentials, polling schedules, device IDs, and write
 * guards stay in each product.
 */
import {
  asFiniteNumber,
  asNonEmptyString,
  asRecord,
  clampPercent,
  type DeviceCapabilityDescriptor,
  type DeviceModelDescriptor,
  type DeviceObservation,
  type DeviceObservationValue,
  decodeUtf8Bytes,
  invertPercent,
  isValidStateWord,
  kelvinToPercent,
  percentToKelvin,
  rgbToHs,
  rgbwToHs,
  roundTo,
  wattMinutesToKwh,
  whToKwh,
} from './framework.js';

/* Protocol constants and read-only path allowlist ------------------------------------------------ */

export const SHELLY_DEFAULT_HTTP_PORT = 80;
export const SHELLY_COIOT_MULTICAST_ADDR = '224.0.1.187';
export const SHELLY_COIOT_PORT = 5683;

/** Strict allowlist of read-only Shelly HTTP GET status paths. */
export const SHELLY_READ_ONLY_PATHS = ['/status', '/rpc/Shelly.GetStatus'] as const;
export type ShellyReadOnlyPath = (typeof SHELLY_READ_ONLY_PATHS)[number];

const READ_ONLY_PATH_SET: ReadonlySet<string> = new Set(SHELLY_READ_ONLY_PATHS);

export function isShellyReadOnlyPath(path: string): path is ShellyReadOnlyPath {
  return READ_ONLY_PATH_SET.has(path);
}

export const SHELLY_GENERATIONS = [1, 2, 3, 4] as const;
export type ShellyGeneration = (typeof SHELLY_GENERATIONS)[number];

/** Standard Shelly tunable-white colour temperature bounds in Kelvin (mapped internally to 0..100 %). */
export const SHELLY_COLOR_TEMP_MIN_K = 2700;
export const SHELLY_COLOR_TEMP_MAX_K = 6500;

/** Maximum relay channels exposed on Home's Shelly switch summary. */
export const SHELLY_MAX_RELAY_CHANNELS = 4;

/* Pure conversions ------------------------------------------------------------------------------- */

/** Maps Shelly Kelvin (`2700..6500 K`) onto a `0..100` tunable-white percentage. */
export function shellyKelvinToColorTempPercent(kelvin: number): number {
  return kelvinToPercent(kelvin, SHELLY_COLOR_TEMP_MIN_K, SHELLY_COLOR_TEMP_MAX_K) ?? 0;
}

/** Maps a `0..100` tunable-white percentage onto Shelly Kelvin (`2700..6500 K`). */
export function shellyColorTempPercentToKelvin(percent: number): number {
  return (
    percentToKelvin(percent, SHELLY_COLOR_TEMP_MIN_K, SHELLY_COLOR_TEMP_MAX_K) ?? SHELLY_COLOR_TEMP_MIN_K
  );
}

/** Converts Shelly native cover position (`0` = closed, `100` = open) to closed % (`0` = open, `100` = closed). */
export function shellyCoverPosToClosedPercent(shellyPos: number): number {
  return invertPercent(shellyPos, 0) ?? 0;
}

/** Converts closed % (`0` = open, `100` = closed) to Shelly native cover position (`0` = closed, `100` = open). */
export function closedPercentToShellyCoverPos(closedPercent: number): number {
  return invertPercent(closedPercent, 0) ?? 0;
}

/** Normalizes a Shelly Gen 1 roller state string (`open`/`close`/`stop`) into canonical cover states. */
export function normalizeShellyGen1RollerState(
  rawState: unknown,
  currentPos: number | null,
  calibrating: unknown,
): string | null {
  if (calibrating === true) return 'calibrating';
  if (typeof rawState !== 'string') return null;
  const lower = rawState.trim().toLowerCase();
  if (lower === 'open') return 'opening';
  if (lower === 'close') return 'closing';
  if (lower === 'stop') {
    if (currentPos === 100) return 'open';
    if (currentPos === 0) return 'closed';
    return 'stopped';
  }
  return isValidStateWord(lower) ? lower : null;
}

/* Model validation and typed hardware capabilities ----------------------------------------------- */

export type ShellyComponentKind = 'switch' | 'light' | 'cct' | 'rgb' | 'rgbw' | 'cover';

export interface ShellyObservedComponent {
  readonly kind: ShellyComponentKind;
  readonly channel: number;
  /** Gen 1 colour mode (`mode: 'color'` without white `brightness`), using gain-based brightness. */
  readonly colorMode?: boolean;
  /** Whether this light/CCT component reports colour temperature (`temp` on Gen 1, `ct` on Gen 2+). */
  readonly hasColorTemp?: boolean;
  /** Whether this light/RGB/RGBW component reports RGB(W) colour values. */
  readonly hasColor?: boolean;
  /** Whether this cover/roller reports calibrated absolute position support. */
  readonly hasPositionControl?: boolean;
}

export interface ShellyDeviceInfo {
  readonly gen: ShellyGeneration;
  readonly model: string;
  readonly id: string | null;
  readonly mac: string | null;
  readonly firmware: string | null;
  readonly app: string | null;
  readonly authRequired: boolean;
  readonly sleepMode: boolean;
}

/**
 * Validates and parses a Shelly `GET /shelly` identity payload (Gen 1 or Gen 2/3/4).
 * Returns `null` when the payload does not match either Shelly identity shape.
 */
export function parseShellyDeviceInfo(raw: unknown): ShellyDeviceInfo | null {
  const obj = asRecord(raw);
  if (!obj) return null;

  const rawGen = asFiniteNumber(obj.gen);
  if (rawGen !== null) {
    if (rawGen !== 2 && rawGen !== 3 && rawGen !== 4) return null;
    const model = asNonEmptyString(obj.model) ?? asNonEmptyString(obj.app);
    const mac = asNonEmptyString(obj.mac)?.toUpperCase() ?? null;
    if (!model && !mac) return null;
    return {
      gen: rawGen,
      model: model ?? `Shelly Gen ${rawGen}`,
      id: asNonEmptyString(obj.id),
      mac,
      firmware: asNonEmptyString(obj.ver) ?? asNonEmptyString(obj.fw_id),
      app: asNonEmptyString(obj.app),
      authRequired: obj.auth_en === true,
      sleepMode: obj.sleep_mode === true,
    };
  }

  // Gen 1 `/shelly` reports `type` + `mac` (without a `gen` field).
  const type = asNonEmptyString(obj.type);
  const mac = asNonEmptyString(obj.mac)?.toUpperCase() ?? null;
  if (!type || !mac) return null;
  return {
    gen: 1,
    model: type,
    id: asNonEmptyString(obj.id),
    mac,
    firmware: asNonEmptyString(obj.fw),
    app: null,
    authRequired: obj.auth === true,
    sleepMode: obj.sleep_mode === true,
  };
}

/** Whether a Shelly status payload belongs to a dedicated energy meter (EM / EM1 / PM1 / emeters). */
export function isShellyEnergyMeterPayload(gen: ShellyGeneration, obj: Record<string, unknown>): boolean {
  if (gen === 1) {
    return Array.isArray(obj.emeters) && obj.emeters.length > 0;
  }
  return Object.keys(obj).some((key) => /^(?:em|em1|pm1):\d+$/.test(key));
}

/**
 * Extracts observed controllable hardware components (`switch`, `light`, `cct`, `rgb`, `rgbw`, `cover`)
 * directly from a Shelly HTTP status or Gen 2+ notification payload. Pure sensors and dedicated energy
 * meters return `[]`. Read-only hardware fact only — never authorizes a command.
 */
export function extractShellyComponents(gen: ShellyGeneration, raw: unknown): ShellyObservedComponent[] {
  const obj = asRecord(raw);
  if (!obj) return [];
  if (isShellyEnergyMeterPayload(gen, obj)) return [];

  const out: ShellyObservedComponent[] = [];
  const seen = new Set<string>();
  const push = (comp: ShellyObservedComponent) => {
    if (!Number.isInteger(comp.channel) || comp.channel < 0 || comp.channel > 15) return;
    const key = `${comp.kind}:${comp.channel}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(comp);
  };

  if (gen === 1) {
    const hasRollers = Array.isArray(obj.rollers) && obj.rollers.length > 0;
    if (hasRollers) {
      (obj.rollers as unknown[]).forEach((entry, idx) => {
        const roller = asRecord(entry);
        if (roller && (typeof roller.state === 'string' || typeof roller.current_pos === 'number')) {
          push({
            kind: 'cover',
            channel: idx,
            hasPositionControl: roller.positioning !== false,
          });
        }
      });
    }
    if (Array.isArray(obj.lights)) {
      obj.lights.forEach((entry, idx) => {
        const light = asRecord(entry);
        if (light && typeof light.ison === 'boolean') {
          const colorMode = light.mode === 'color' && asFiniteNumber(light.brightness) === null;
          const rawTemp = asFiniteNumber(light.temp);
          const hasColorTemp = rawTemp !== null && rawTemp >= 1000 && rawTemp <= 10_000;
          const hasRgb =
            asFiniteNumber(light.red) !== null &&
            asFiniteNumber(light.green) !== null &&
            asFiniteNumber(light.blue) !== null;
          const hasWhite = asFiniteNumber(light.white) !== null;
          const compKind: ShellyComponentKind = hasRgb ? (hasWhite ? 'rgbw' : 'rgb') : 'light';
          push({
            kind: compKind,
            channel: idx,
            ...(colorMode ? { colorMode: true } : {}),
            ...(hasColorTemp ? { hasColorTemp: true } : {}),
            ...(hasRgb ? { hasColor: true } : {}),
          });
        }
      });
    }
    if (!hasRollers && obj.mode !== 'roller' && Array.isArray(obj.relays)) {
      obj.relays.forEach((entry, idx) => {
        const relay = asRecord(entry);
        if (relay && typeof relay.ison === 'boolean') {
          push({ kind: 'switch', channel: idx });
        }
      });
    }
  } else {
    for (const key of Object.keys(obj)) {
      const m = /^(switch|light|cct|rgb|rgbw|cover):(\d+)$/.exec(key);
      if (!m) continue;
      const kind = m[1] as ShellyComponentKind;
      const idx = Number(m[2]);
      const comp = asRecord(obj[key]);
      if (!comp) continue;
      if (kind === 'cover') {
        if (typeof comp.state === 'string' || typeof comp.current_pos === 'number') {
          push({
            kind: 'cover',
            channel: idx,
            hasPositionControl: comp.pos_control !== false,
          });
        }
      } else if (typeof comp.output === 'boolean') {
        push({
          kind,
          channel: idx,
          ...(kind === 'cct' ? { hasColorTemp: true } : {}),
          ...(kind === 'rgb' || kind === 'rgbw' ? { hasColor: true } : {}),
        });
      }
    }
  }

  return out.sort((a, b) => a.channel - b.channel || a.kind.localeCompare(b.kind));
}

/** Extracts confirmed relay/switch channel indices (capped to `SHELLY_MAX_RELAY_CHANNELS`). */
export function extractShellyRelayChannels(gen: ShellyGeneration, raw: unknown): number[] {
  return extractShellyComponents(gen, raw)
    .filter((c) => c.kind === 'switch')
    .map((c) => c.channel)
    .slice(0, SHELLY_MAX_RELAY_CHANNELS);
}

/** Builds a typed `DeviceModelDescriptor` from a Shelly status payload and optional `/shelly` identity. */
export function describeShellyCapabilities(
  gen: ShellyGeneration,
  raw: unknown,
  info?: ShellyDeviceInfo | null,
): DeviceModelDescriptor {
  const obj = asRecord(raw);
  const capabilities: DeviceCapabilityDescriptor[] = [];
  const seen = new Set<string>();
  const addCap = (cap: DeviceCapabilityDescriptor) => {
    const k = `${cap.kind}:${cap.channel ?? ''}`;
    if (seen.has(k)) return;
    seen.add(k);
    capabilities.push(cap);
  };

  for (const comp of extractShellyComponents(gen, raw)) {
    const features: string[] = [];
    if (comp.colorMode) features.push('color_mode');
    if (comp.hasColorTemp) features.push('color_temp');
    if (comp.hasColor) features.push('color');
    if (comp.hasPositionControl) features.push('position_control');
    addCap({
      kind: comp.kind,
      channel: comp.channel,
      ...(features.length > 0 ? { features } : {}),
      controllableHardware: true,
    });
  }

  if (obj && isShellyEnergyMeterPayload(gen, obj)) {
    const is3Phase =
      (gen === 1 && Array.isArray(obj.emeters) && obj.emeters.length >= 3) ||
      Object.keys(obj).some((k) => /^em:\d+$/.test(k));
    addCap({ kind: 'energy_meter', phases: is3Phase ? 3 : 1, controllableHardware: false });
  } else if (obj) {
    const hasPower =
      (gen === 1 && Array.isArray(obj.meters) && obj.meters.length > 0) ||
      (gen !== 1 &&
        Object.keys(obj).some((k) => {
          const rec = asRecord(obj[k]);
          return rec !== null && asFiniteNumber(rec.apower) !== null;
        }));
    if (hasPower) addCap({ kind: 'power_meter', controllableHardware: false });
  }

  if (obj) {
    const hasTemp =
      (gen === 1 &&
        (asFiniteNumber(asRecord(obj.tmp)?.tC) !== null || asFiniteNumber(obj.temperature) !== null)) ||
      (gen !== 1 && Object.keys(obj).some((k) => k.startsWith('temperature:')));
    const hasHum =
      (gen === 1 && asFiniteNumber(asRecord(obj.hum)?.value) !== null) ||
      (gen !== 1 && Object.keys(obj).some((k) => k.startsWith('humidity:')));
    const hasLux = gen === 1 && asFiniteNumber(asRecord(obj.lux)?.value) !== null;
    if (hasTemp || hasHum || hasLux) {
      addCap({ kind: 'sensor', controllableHardware: false });
    }
    const hasContact = gen === 1 && typeof asRecord(obj.sensor)?.state === 'string';
    if (hasContact) addCap({ kind: 'contact', controllableHardware: false });
    const hasFlood =
      (gen === 1 && typeof obj.flood === 'boolean') ||
      (gen !== 1 && Object.keys(obj).some((k) => k.startsWith('flood:')));
    if (hasFlood) addCap({ kind: 'flood', controllableHardware: false });
  }

  return {
    family: 'shelly',
    model: info?.model ?? `Shelly Gen ${gen}`,
    modelId: info?.id ?? null,
    generation: info?.gen ?? gen,
    firmware: info?.firmware ?? null,
    serial: info?.mac ?? null,
    capabilities,
  };
}

/* Pure Gen 1 / Gen 2+ / CoIoT payload decoders --------------------------------------------------- */

function createObservationCollector() {
  const out: DeviceObservation[] = [];
  const emitted = new Set<string>();
  const push = (key: string, reading: DeviceObservationValue) => {
    if (emitted.has(key)) return;
    emitted.add(key);
    out.push({ key, reading });
  };
  return { out, push };
}

/** Decodes a Shelly Gen 1 `GET /status` JSON payload into product-neutral `DeviceObservation`s. */
export function decodeShellyGen1Payload(raw: unknown): DeviceObservation[] {
  const obj = asRecord(raw);
  if (!obj) return [];
  const { out, push } = createObservationCollector();

  const hasRollers = Array.isArray(obj.rollers) && obj.rollers.length > 0;
  if (hasRollers) {
    (obj.rollers as unknown[]).forEach((entry, idx) => {
      const roller = asRecord(entry);
      if (!roller) return;
      const suffix = idx === 0 ? '' : `-${idx + 1}`;
      const pos = asFiniteNumber(roller.current_pos);
      if (pos !== null && pos >= 0 && pos <= 100) {
        push(`position${suffix}`, {
          kind: 'number',
          value: shellyCoverPosToClosedPercent(pos),
          unit: '%',
        });
      }
      const state = normalizeShellyGen1RollerState(roller.state, pos, roller.calibrating);
      if (state) {
        push(`state${suffix}`, { kind: 'state', state });
      }
      const power = asFiniteNumber(roller.power);
      if (power !== null) {
        push(`power${suffix}`, { kind: 'number', value: roundTo(power, 1), unit: 'W' });
      }
    });
  }

  if (Array.isArray(obj.lights)) {
    obj.lights.forEach((entry, idx) => {
      const light = asRecord(entry);
      if (!light) return;
      const suffix = idx === 0 ? '' : `-${idx + 1}`;
      const isOn = typeof light.ison === 'boolean' ? light.ison : null;
      if (isOn !== null) {
        push(`on${suffix}`, { kind: 'on', on: isOn });
      }
      const rawBrightness = asFiniteNumber(light.brightness) ?? asFiniteNumber(light.gain);
      if (rawBrightness !== null) {
        const effective = isOn === false ? 0 : roundTo(clampPercent(rawBrightness), 0);
        push(`level${suffix}`, { kind: 'number', value: effective, unit: '%' });
      }
      const rawTemp = asFiniteNumber(light.temp);
      if (rawTemp !== null && rawTemp >= 1000 && rawTemp <= 10_000) {
        push(`color-temp${suffix}`, {
          kind: 'number',
          value: Math.round(rawTemp),
          unit: 'K',
        });
      }
      const red = asFiniteNumber(light.red);
      const green = asFiniteNumber(light.green);
      const blue = asFiniteNumber(light.blue);
      if (red !== null && green !== null && blue !== null) {
        const white = asFiniteNumber(light.white);
        const hs = white !== null ? rgbwToHs(red, green, blue, white) : rgbToHs(red, green, blue);
        push(`color${suffix}`, { kind: 'colour', hue: hs.hue, saturation: hs.saturation });
      }
      const power = asFiniteNumber(light.power);
      if (power !== null) {
        push(`power${suffix}`, { kind: 'number', value: roundTo(power, 1), unit: 'W' });
      }
    });
  }

  if (!hasRollers && obj.mode !== 'roller' && Array.isArray(obj.relays)) {
    obj.relays.forEach((entry, idx) => {
      const relay = asRecord(entry);
      if (relay && typeof relay.ison === 'boolean') {
        const word = idx === 0 ? 'on' : `on-${idx + 1}`;
        push(word, { kind: 'on', on: relay.ison });
      }
    });
  }

  if (Array.isArray(obj.meters)) {
    obj.meters.forEach((entry, idx) => {
      const meter = asRecord(entry);
      if (!meter) return;
      const suffix = idx === 0 ? '' : `-${idx + 1}`;
      const power = asFiniteNumber(meter.power);
      if (power !== null) {
        push(`power${suffix}`, { kind: 'number', value: roundTo(power, 1), unit: 'W' });
      }
      // Shelly Gen 1 `meters[].total` is in Watt-minutes -> convert to kWh.
      const totalWm = asFiniteNumber(meter.total);
      if (totalWm !== null && totalWm >= 0) {
        const kwh = wattMinutesToKwh(totalWm, 3);
        if (kwh !== null) {
          push(`total${suffix}`, { kind: 'number', value: kwh, unit: 'kWh' });
        }
      }
    });
  }

  if (Array.isArray(obj.emeters)) {
    const validEmeters: { idx: number; em: Record<string, unknown> }[] = [];
    obj.emeters.forEach((entry, idx) => {
      const em = asRecord(entry);
      if (!em || em.is_valid === false) return;
      validEmeters.push({ idx, em });
    });

    if (validEmeters.length === 1) {
      const em = validEmeters[0]?.em;
      if (em) {
        const power = asFiniteNumber(em.power);
        if (power !== null) push('power', { kind: 'number', value: roundTo(power, 1), unit: 'W' });
        const voltage = asFiniteNumber(em.voltage);
        if (voltage !== null) push('voltage', { kind: 'number', value: roundTo(voltage, 1), unit: 'V' });
        const current = asFiniteNumber(em.current);
        if (current !== null) push('current', { kind: 'number', value: roundTo(current, 2), unit: 'A' });
        const totalWh = asFiniteNumber(em.total);
        if (totalWh !== null && totalWh >= 0) {
          const kwh = whToKwh(totalWh, 3);
          if (kwh !== null) {
            push('total', { kind: 'number', value: kwh, unit: 'kWh' });
            push('energy-import', { kind: 'number', value: kwh, unit: 'kWh' });
          }
        }
        const retWh = asFiniteNumber(em.total_returned);
        if (retWh !== null && retWh >= 0) {
          const kwh = whToKwh(retWh, 3);
          if (kwh !== null) push('energy-export', { kind: 'number', value: kwh, unit: 'kWh' });
        }
      }
    } else if (validEmeters.length > 1) {
      let sumPower = 0;
      let hasPower = false;
      let sumCurrent = 0;
      let currentCount = 0;
      let sumImportWh = 0;
      let hasImport = false;
      let sumExportWh = 0;
      let hasExport = false;

      for (const { idx, em } of validEmeters) {
        const phase = `l${idx + 1}`;
        const power = asFiniteNumber(em.power);
        if (power !== null) {
          sumPower += power;
          hasPower = true;
          push(`power-${phase}`, { kind: 'number', value: roundTo(power, 1), unit: 'W' });
        }
        const voltage = asFiniteNumber(em.voltage);
        if (voltage !== null) {
          push(`voltage-${phase}`, { kind: 'number', value: roundTo(voltage, 1), unit: 'V' });
        }
        const current = asFiniteNumber(em.current);
        if (current !== null) {
          sumCurrent += current;
          currentCount += 1;
          push(`current-${phase}`, { kind: 'number', value: roundTo(current, 2), unit: 'A' });
        }
        const totalWh = asFiniteNumber(em.total);
        if (totalWh !== null && totalWh >= 0) {
          sumImportWh += totalWh;
          hasImport = true;
          const kwh = whToKwh(totalWh, 3);
          if (kwh !== null) push(`energy-import-${phase}`, { kind: 'number', value: kwh, unit: 'kWh' });
        }
        const retWh = asFiniteNumber(em.total_returned);
        if (retWh !== null && retWh >= 0) {
          sumExportWh += retWh;
          hasExport = true;
          const kwh = whToKwh(retWh, 3);
          if (kwh !== null) push(`energy-export-${phase}`, { kind: 'number', value: kwh, unit: 'kWh' });
        }
      }

      const explicitTotalPower = asFiniteNumber(obj.total_power);
      if (explicitTotalPower !== null) {
        push('power', { kind: 'number', value: roundTo(explicitTotalPower, 1), unit: 'W' });
      } else if (hasPower) {
        push('power', { kind: 'number', value: roundTo(sumPower, 1), unit: 'W' });
      }
      if (currentCount === validEmeters.length) {
        push('current', { kind: 'number', value: roundTo(sumCurrent, 2), unit: 'A' });
      }
      if (hasImport) {
        const totalKwh = whToKwh(sumImportWh, 3);
        if (totalKwh !== null) {
          push('total', { kind: 'number', value: totalKwh, unit: 'kWh' });
          push('energy-import', { kind: 'number', value: totalKwh, unit: 'kWh' });
        }
      }
      if (hasExport) {
        const totalExp = whToKwh(sumExportWh, 3);
        if (totalExp !== null) push('energy-export', { kind: 'number', value: totalExp, unit: 'kWh' });
      }
    }
  }

  const tmpObj = asRecord(obj.tmp);
  const tempC = asFiniteNumber(tmpObj?.tC) ?? asFiniteNumber(obj.temperature);
  if (tempC !== null) {
    push('temperature', { kind: 'number', value: roundTo(tempC, 1), unit: '°C' });
  }

  const humObj = asRecord(obj.hum);
  const humVal = asFiniteNumber(humObj?.value);
  if (humVal !== null) {
    push('humidity', { kind: 'number', value: roundTo(humVal, 1), unit: '%' });
  }

  const batObj = asRecord(obj.bat);
  const batVal = asFiniteNumber(batObj?.value);
  if (batVal !== null) {
    push('battery', { kind: 'number', value: roundTo(batVal, 0), unit: '%' });
  }

  const luxObj = asRecord(obj.lux);
  const luxVal = asFiniteNumber(luxObj?.value);
  if (luxVal !== null) {
    push('light', { kind: 'number', value: roundTo(luxVal, 1), unit: 'lx' });
  }

  const sensorObj = asRecord(obj.sensor);
  if (sensorObj && typeof sensorObj.state === 'string') {
    const lower = sensorObj.state.toLowerCase();
    if (lower === 'open' || lower === 'close' || lower === 'closed') {
      push('open', { kind: 'open', open: lower === 'open' });
    }
  }

  if (typeof obj.flood === 'boolean') {
    push('wet', { kind: 'state', state: obj.flood ? 'wet' : 'dry' });
  }

  return out;
}

/** Decodes a Shelly Gen 2 / Gen 3 / Gen 4 `Shelly.GetStatus` or `NotifyStatus` component map. */
export function decodeShellyGen2Payload(raw: unknown): DeviceObservation[] {
  const obj = asRecord(raw);
  if (!obj) return [];
  const { out, push } = createObservationCollector();

  let hasDedicatedTemp = false;
  const em1Entries: { idx: number; comp: Record<string, unknown> }[] = [];
  const em1DataEntries: { idx: number; comp: Record<string, unknown> }[] = [];
  const pm1Entries: { idx: number; comp: Record<string, unknown> }[] = [];

  const decodeCommonMetrics = (
    comp: Record<string, unknown>,
    idx: number,
    suffix: string,
    includeEnergyExport = false,
  ) => {
    const apower = asFiniteNumber(comp.apower);
    if (apower !== null) {
      push(`power${suffix}`, { kind: 'number', value: roundTo(apower, 1), unit: 'W' });
    }
    const voltage = asFiniteNumber(comp.voltage);
    if (voltage !== null) {
      push(`voltage${suffix}`, { kind: 'number', value: roundTo(voltage, 1), unit: 'V' });
    }
    const current = asFiniteNumber(comp.current);
    if (current !== null) {
      push(`current${suffix}`, { kind: 'number', value: roundTo(current, 2), unit: 'A' });
    }
    const aenergy = asRecord(comp.aenergy);
    const totalWh = asFiniteNumber(aenergy?.total);
    if (totalWh !== null && totalWh >= 0) {
      const kwh = whToKwh(totalWh, 3);
      if (kwh !== null) {
        push(`total${suffix}`, { kind: 'number', value: kwh, unit: 'kWh' });
        if (includeEnergyExport) {
          push(`energy-import${suffix}`, { kind: 'number', value: kwh, unit: 'kWh' });
        }
      }
    }
    if (includeEnergyExport) {
      const retEnergy = asRecord(comp.ret_aenergy);
      const retWh = asFiniteNumber(retEnergy?.total);
      if (retWh !== null && retWh >= 0) {
        const kwh = whToKwh(retWh, 3);
        if (kwh !== null) push(`energy-export${suffix}`, { kind: 'number', value: kwh, unit: 'kWh' });
      }
    }
    if (!hasDedicatedTemp && idx === 0) {
      const tempObj = asRecord(comp.temperature);
      const tC = asFiniteNumber(tempObj?.tC);
      if (tC !== null) {
        push('temperature', { kind: 'number', value: roundTo(tC, 1), unit: '°C' });
      }
    }
  };

  for (const key of Object.keys(obj)) {
    if (key.startsWith('temperature:')) {
      const comp = asRecord(obj[key]);
      const tC = asFiniteNumber(comp?.tC);
      if (tC !== null) {
        hasDedicatedTemp = true;
        const idx = Number(key.split(':')[1] ?? 0);
        const word = idx === 0 ? 'temperature' : `temperature-${idx + 1}`;
        push(word, { kind: 'number', value: roundTo(tC, 1), unit: '°C' });
      }
    } else if (key.startsWith('humidity:')) {
      const comp = asRecord(obj[key]);
      const rh = asFiniteNumber(comp?.rh);
      if (rh !== null) {
        const idx = Number(key.split(':')[1] ?? 0);
        const word = idx === 0 ? 'humidity' : `humidity-${idx + 1}`;
        push(word, { kind: 'number', value: roundTo(rh, 1), unit: '%' });
      }
    } else if (key.startsWith('devicepower:')) {
      const comp = asRecord(obj[key]);
      const battery = asRecord(comp?.battery);
      const pct = asFiniteNumber(battery?.percent);
      if (pct !== null) {
        push('battery', { kind: 'number', value: roundTo(pct, 0), unit: '%' });
      }
    } else if (key.startsWith('flood:')) {
      const comp = asRecord(obj[key]);
      if (comp && typeof comp.alarm === 'boolean') {
        push('wet', { kind: 'state', state: comp.alarm ? 'wet' : 'dry' });
      }
    } else if (key.startsWith('em:')) {
      const comp = asRecord(obj[key]);
      if (!comp) continue;
      let phaseSum = 0;
      let phaseCount = 0;
      for (const [phase, powerField, voltField, currField] of [
        ['l1', 'a_act_power', 'a_voltage', 'a_current'],
        ['l2', 'b_act_power', 'b_voltage', 'b_current'],
        ['l3', 'c_act_power', 'c_voltage', 'c_current'],
      ] as const) {
        const p = asFiniteNumber(comp[powerField]);
        if (p !== null) {
          phaseSum += p;
          phaseCount += 1;
          push(`power-${phase}`, { kind: 'number', value: roundTo(p, 1), unit: 'W' });
        }
        const v = asFiniteNumber(comp[voltField]);
        if (v !== null) {
          push(`voltage-${phase}`, { kind: 'number', value: roundTo(v, 1), unit: 'V' });
        }
        const c = asFiniteNumber(comp[currField]);
        if (c !== null) {
          push(`current-${phase}`, { kind: 'number', value: roundTo(c, 2), unit: 'A' });
        }
      }
      const totalPower = asFiniteNumber(comp.total_act_power);
      if (totalPower !== null) {
        push('power', { kind: 'number', value: roundTo(totalPower, 1), unit: 'W' });
      } else if (phaseCount > 0) {
        push('power', { kind: 'number', value: roundTo(phaseSum, 1), unit: 'W' });
      }
      const totalCurrent = asFiniteNumber(comp.total_current);
      if (totalCurrent !== null) {
        push('current', { kind: 'number', value: roundTo(totalCurrent, 2), unit: 'A' });
      }
    } else if (key.startsWith('emdata:')) {
      const comp = asRecord(obj[key]);
      if (!comp) continue;
      const totalWh = asFiniteNumber(comp.total_act);
      if (totalWh !== null && totalWh >= 0) {
        const kwh = whToKwh(totalWh, 3);
        if (kwh !== null) {
          push('total', { kind: 'number', value: kwh, unit: 'kWh' });
          push('energy-import', { kind: 'number', value: kwh, unit: 'kWh' });
        }
      }
      const totalRetWh = asFiniteNumber(comp.total_act_ret);
      if (totalRetWh !== null && totalRetWh >= 0) {
        const kwh = whToKwh(totalRetWh, 3);
        if (kwh !== null) push('energy-export', { kind: 'number', value: kwh, unit: 'kWh' });
      }
      for (const [phase, impField, expField] of [
        ['l1', 'a_total_act_energy', 'a_total_act_ret_energy'],
        ['l2', 'b_total_act_energy', 'b_total_act_ret_energy'],
        ['l3', 'c_total_act_energy', 'c_total_act_ret_energy'],
      ] as const) {
        const impWh = asFiniteNumber(comp[impField]);
        if (impWh !== null && impWh >= 0) {
          const kwh = whToKwh(impWh, 3);
          if (kwh !== null) push(`energy-import-${phase}`, { kind: 'number', value: kwh, unit: 'kWh' });
        }
        const expWh = asFiniteNumber(comp[expField]);
        if (expWh !== null && expWh >= 0) {
          const kwh = whToKwh(expWh, 3);
          if (kwh !== null) push(`energy-export-${phase}`, { kind: 'number', value: kwh, unit: 'kWh' });
        }
      }
    } else if (/^em1:\d+$/.test(key)) {
      const comp = asRecord(obj[key]);
      if (comp) em1Entries.push({ idx: Number(key.split(':')[1] ?? 0), comp });
    } else if (/^em1data:\d+$/.test(key)) {
      const comp = asRecord(obj[key]);
      if (comp) em1DataEntries.push({ idx: Number(key.split(':')[1] ?? 0), comp });
    } else if (/^pm1:\d+$/.test(key)) {
      const comp = asRecord(obj[key]);
      if (comp) pm1Entries.push({ idx: Number(key.split(':')[1] ?? 0), comp });
    }
  }

  // Decode EM1 / EM1Data (e.g. Shelly Pro EM-50, Shelly EM Gen3)
  em1Entries.sort((a, b) => a.idx - b.idx);
  if (em1Entries.length === 1) {
    const comp = em1Entries[0]?.comp;
    if (comp) {
      const power = asFiniteNumber(comp.act_power);
      if (power !== null) push('power', { kind: 'number', value: roundTo(power, 1), unit: 'W' });
      const voltage = asFiniteNumber(comp.voltage);
      if (voltage !== null) push('voltage', { kind: 'number', value: roundTo(voltage, 1), unit: 'V' });
      const current = asFiniteNumber(comp.current);
      if (current !== null) push('current', { kind: 'number', value: roundTo(current, 2), unit: 'A' });
    }
  } else if (em1Entries.length > 1) {
    let sumPower = 0;
    let hasPower = false;
    let sumCurrent = 0;
    let currentCount = 0;
    for (const { idx, comp } of em1Entries) {
      const phase = `l${idx + 1}`;
      const power = asFiniteNumber(comp.act_power);
      if (power !== null) {
        sumPower += power;
        hasPower = true;
        push(`power-${phase}`, { kind: 'number', value: roundTo(power, 1), unit: 'W' });
      }
      const voltage = asFiniteNumber(comp.voltage);
      if (voltage !== null) {
        push(`voltage-${phase}`, { kind: 'number', value: roundTo(voltage, 1), unit: 'V' });
      }
      const current = asFiniteNumber(comp.current);
      if (current !== null) {
        sumCurrent += current;
        currentCount += 1;
        push(`current-${phase}`, { kind: 'number', value: roundTo(current, 2), unit: 'A' });
      }
    }
    if (hasPower) push('power', { kind: 'number', value: roundTo(sumPower, 1), unit: 'W' });
    if (currentCount === em1Entries.length) {
      push('current', { kind: 'number', value: roundTo(sumCurrent, 2), unit: 'A' });
    }
  }

  em1DataEntries.sort((a, b) => a.idx - b.idx);
  if (em1DataEntries.length === 1) {
    const comp = em1DataEntries[0]?.comp;
    if (comp) {
      const impWh = asFiniteNumber(comp.total_act_energy);
      if (impWh !== null && impWh >= 0) {
        const kwh = whToKwh(impWh, 3);
        if (kwh !== null) {
          push('total', { kind: 'number', value: kwh, unit: 'kWh' });
          push('energy-import', { kind: 'number', value: kwh, unit: 'kWh' });
        }
      }
      const expWh = asFiniteNumber(comp.total_act_ret_energy);
      if (expWh !== null && expWh >= 0) {
        const kwh = whToKwh(expWh, 3);
        if (kwh !== null) push('energy-export', { kind: 'number', value: kwh, unit: 'kWh' });
      }
    }
  } else if (em1DataEntries.length > 1) {
    let sumImpWh = 0;
    let hasImp = false;
    let sumExpWh = 0;
    let hasExp = false;
    for (const { idx, comp } of em1DataEntries) {
      const phase = `l${idx + 1}`;
      const impWh = asFiniteNumber(comp.total_act_energy);
      if (impWh !== null && impWh >= 0) {
        sumImpWh += impWh;
        hasImp = true;
        const kwh = whToKwh(impWh, 3);
        if (kwh !== null) push(`energy-import-${phase}`, { kind: 'number', value: kwh, unit: 'kWh' });
      }
      const expWh = asFiniteNumber(comp.total_act_ret_energy);
      if (expWh !== null && expWh >= 0) {
        sumExpWh += expWh;
        hasExp = true;
        const kwh = whToKwh(expWh, 3);
        if (kwh !== null) push(`energy-export-${phase}`, { kind: 'number', value: kwh, unit: 'kWh' });
      }
    }
    if (hasImp) {
      const totalKwh = whToKwh(sumImpWh, 3);
      if (totalKwh !== null) {
        push('total', { kind: 'number', value: totalKwh, unit: 'kWh' });
        push('energy-import', { kind: 'number', value: totalKwh, unit: 'kWh' });
      }
    }
    if (hasExp) {
      const totalExp = whToKwh(sumExpWh, 3);
      if (totalExp !== null) push('energy-export', { kind: 'number', value: totalExp, unit: 'kWh' });
    }
  }

  // Decode PM1 (e.g. Shelly Plus PM Mini, Shelly PM Mini Gen3/Gen4)
  pm1Entries.sort((a, b) => a.idx - b.idx);
  if (pm1Entries.length === 1) {
    const entry = pm1Entries[0];
    if (entry) decodeCommonMetrics(entry.comp, entry.idx, '', true);
  } else if (pm1Entries.length > 1) {
    let sumPower = 0;
    let hasPower = false;
    let sumCurrent = 0;
    let currentCount = 0;
    let sumImpWh = 0;
    let hasImp = false;
    let sumExpWh = 0;
    let hasExp = false;
    for (const { idx, comp } of pm1Entries) {
      const phase = `l${idx + 1}`;
      const power = asFiniteNumber(comp.apower);
      if (power !== null) {
        sumPower += power;
        hasPower = true;
        push(`power-${phase}`, { kind: 'number', value: roundTo(power, 1), unit: 'W' });
      }
      const voltage = asFiniteNumber(comp.voltage);
      if (voltage !== null) {
        push(`voltage-${phase}`, { kind: 'number', value: roundTo(voltage, 1), unit: 'V' });
      }
      const current = asFiniteNumber(comp.current);
      if (current !== null) {
        sumCurrent += current;
        currentCount += 1;
        push(`current-${phase}`, { kind: 'number', value: roundTo(current, 2), unit: 'A' });
      }
      const aenergy = asRecord(comp.aenergy);
      const impWh = asFiniteNumber(aenergy?.total);
      if (impWh !== null && impWh >= 0) {
        sumImpWh += impWh;
        hasImp = true;
        const kwh = whToKwh(impWh, 3);
        if (kwh !== null) push(`energy-import-${phase}`, { kind: 'number', value: kwh, unit: 'kWh' });
      }
      const retEnergy = asRecord(comp.ret_aenergy);
      const expWh = asFiniteNumber(retEnergy?.total);
      if (expWh !== null && expWh >= 0) {
        sumExpWh += expWh;
        hasExp = true;
        const kwh = whToKwh(expWh, 3);
        if (kwh !== null) push(`energy-export-${phase}`, { kind: 'number', value: kwh, unit: 'kWh' });
      }
    }
    if (hasPower) push('power', { kind: 'number', value: roundTo(sumPower, 1), unit: 'W' });
    if (currentCount === pm1Entries.length) {
      push('current', { kind: 'number', value: roundTo(sumCurrent, 2), unit: 'A' });
    }
    if (hasImp) {
      const totalKwh = whToKwh(sumImpWh, 3);
      if (totalKwh !== null) {
        push('total', { kind: 'number', value: totalKwh, unit: 'kWh' });
        push('energy-import', { kind: 'number', value: totalKwh, unit: 'kWh' });
      }
    }
    if (hasExp) {
      const totalExp = whToKwh(sumExpWh, 3);
      if (totalExp !== null) push('energy-export', { kind: 'number', value: totalExp, unit: 'kWh' });
    }
  }

  // Decode covers, lights/CCT/RGB/RGBW, and switches after dedicated temperature sensors.
  for (const key of Object.keys(obj)) {
    const m = /^(cover|light|cct|rgb|rgbw|switch):(\d+)$/.exec(key);
    if (!m) continue;
    const kind = m[1];
    const idx = Number(m[2]);
    const comp = asRecord(obj[key]);
    if (!comp) continue;
    const suffix = idx === 0 ? '' : `-${idx + 1}`;

    if (kind === 'cover') {
      const pos = asFiniteNumber(comp.current_pos);
      if (pos !== null && pos >= 0 && pos <= 100) {
        push(`position${suffix}`, {
          kind: 'number',
          value: shellyCoverPosToClosedPercent(pos),
          unit: '%',
        });
      }
      if (typeof comp.state === 'string') {
        const lower = comp.state.trim().toLowerCase();
        if (isValidStateWord(lower)) {
          push(`state${suffix}`, { kind: 'state', state: lower });
        }
      }
      decodeCommonMetrics(comp, idx, suffix);
    } else if (kind === 'light' || kind === 'cct' || kind === 'rgb' || kind === 'rgbw') {
      const isOn = typeof comp.output === 'boolean' ? comp.output : null;
      if (isOn !== null) {
        push(`on${suffix}`, { kind: 'on', on: isOn });
      }
      const brightness = asFiniteNumber(comp.brightness);
      if (brightness !== null) {
        const effective = isOn === false ? 0 : roundTo(clampPercent(brightness), 0);
        push(`level${suffix}`, { kind: 'number', value: effective, unit: '%' });
      }
      if (kind === 'cct') {
        const ct = asFiniteNumber(comp.ct);
        if (ct !== null && ct >= 1000 && ct <= 10_000) {
          push(`color-temp${suffix}`, {
            kind: 'number',
            value: Math.round(ct),
            unit: 'K',
          });
        }
      }
      if (kind === 'rgb' || kind === 'rgbw') {
        const rgb = Array.isArray(comp.rgb) ? comp.rgb : null;
        const r = rgb && rgb.length === 3 ? asFiniteNumber(rgb[0]) : null;
        const g = rgb && rgb.length === 3 ? asFiniteNumber(rgb[1]) : null;
        const b = rgb && rgb.length === 3 ? asFiniteNumber(rgb[2]) : null;
        if (r !== null && g !== null && b !== null) {
          const white = kind === 'rgbw' ? asFiniteNumber(comp.white) : null;
          const hs = white !== null ? rgbwToHs(r, g, b, white) : rgbToHs(r, g, b);
          push(`color${suffix}`, { kind: 'colour', hue: hs.hue, saturation: hs.saturation });
        }
      }
      decodeCommonMetrics(comp, idx, suffix);
    } else if (kind === 'switch') {
      if (typeof comp.output === 'boolean') {
        push(`on${suffix}`, { kind: 'on', on: comp.output });
      }
      decodeCommonMetrics(comp, idx, suffix);
    }
  }

  return out;
}

/* Pure Shelly Gen 1 CoIoT UDP packet parser and sensor decoder ----------------------------------- */

export interface ShellyCoIoTSensor {
  readonly id: number;
  readonly value: number | string;
}

export interface ParsedShellyCoIoTPacket {
  readonly code: number;
  readonly globalDevId: string | null;
  readonly sensors: readonly ShellyCoIoTSensor[];
}

/**
 * Parses a Shelly Gen 1 CoIoT CoAP UDP status packet (`0.30` = `0x1E`) strictly passively
 * without `Buffer`. Returns `null` on malformed CoAP framing or non-status packets.
 */
export function parseShellyCoIoTPacket(buf: Uint8Array): ParsedShellyCoIoTPacket | null {
  if (buf.length < 4) return null;
  const first = buf[0] ?? 0;
  const version = (first >> 6) & 0x03;
  const tkl = first & 0x0f;
  if (version !== 1 || tkl > 8) return null;
  const code = buf[1] ?? 0;
  if (code !== 0x1e) return null;

  let offset = 4 + tkl;
  if (offset >= buf.length) return null;

  let optionNumber = 0;
  let globalDevId: string | null = null;

  while (offset < buf.length && buf[offset] !== 0xff) {
    const byte = buf[offset] ?? 0;
    offset += 1;
    let delta = (byte >> 4) & 0x0f;
    let len = byte & 0x0f;

    if (delta === 13) {
      if (offset >= buf.length) return null;
      delta = (buf[offset] ?? 0) + 13;
      offset += 1;
    } else if (delta === 14) {
      if (offset + 1 >= buf.length) return null;
      delta = (((buf[offset] ?? 0) << 8) | (buf[offset + 1] ?? 0)) + 269;
      offset += 2;
    } else if (delta === 15) {
      return null;
    }

    if (len === 13) {
      if (offset >= buf.length) return null;
      len = (buf[offset] ?? 0) + 13;
      offset += 1;
    } else if (len === 14) {
      if (offset + 1 >= buf.length) return null;
      len = (((buf[offset] ?? 0) << 8) | (buf[offset + 1] ?? 0)) + 269;
      offset += 2;
    } else if (len === 15) {
      return null;
    }

    if (offset + len > buf.length) return null;
    optionNumber += delta;
    if (optionNumber === 3332) {
      globalDevId = decodeUtf8Bytes(buf.subarray(offset, offset + len));
    }
    offset += len;
  }

  if (offset >= buf.length || buf[offset] !== 0xff) return null;
  const payloadStr = decodeUtf8Bytes(buf.subarray(offset + 1));
  let json: unknown;
  try {
    json = JSON.parse(payloadStr);
  } catch {
    return null;
  }

  const obj = asRecord(json);
  if (!obj || !Array.isArray(obj.G)) return null;

  const sensors: ShellyCoIoTSensor[] = [];
  for (const item of obj.G) {
    if (!Array.isArray(item) || item.length < 3) continue;
    const id = item[1];
    const value = item[2];
    if (typeof id !== 'number') continue;
    if (typeof value === 'number' && Number.isFinite(value)) {
      sensors.push({ id, value });
    } else if (typeof value === 'string' && value.length > 0 && value.length <= 32) {
      sensors.push({ id, value });
    }
  }
  return { code, globalDevId, sensors };
}

/** Decodes Shelly Gen 1 CoIoT `G` sensor tuples into product-neutral `DeviceObservation`s. */
export function decodeShellyCoIoTSensors(sensors: readonly ShellyCoIoTSensor[]): DeviceObservation[] {
  const { out, push } = createObservationCollector();

  const outputStateByCh = new Map<number, boolean>();
  let rollerPos: number | null = null;
  let rollerStateRaw: string | null = null;
  const emPowerByPhase = new Map<number, number>();
  const emImportByPhase = new Map<number, number>();
  const emExportByPhase = new Map<number, number>();

  for (const s of sensors) {
    if (s.id === 1101 && typeof s.value === 'number') outputStateByCh.set(0, s.value !== 0);
    if (s.id === 1201 && typeof s.value === 'number') outputStateByCh.set(1, s.value !== 0);
    if (s.id === 1301 && typeof s.value === 'number') outputStateByCh.set(2, s.value !== 0);
    if (s.id === 1401 && typeof s.value === 'number') outputStateByCh.set(3, s.value !== 0);
    if (s.id === 1103 && typeof s.value === 'number' && s.value >= 0 && s.value <= 100) rollerPos = s.value;
    if (s.id === 1102 && typeof s.value === 'string') rollerStateRaw = s.value;
  }

  for (const s of sensors) {
    if (typeof s.value === 'string') continue;
    switch (s.id) {
      case 1101:
        push('on', { kind: 'on', on: s.value !== 0 });
        break;
      case 1201:
        push('on-2', { kind: 'on', on: s.value !== 0 });
        break;
      case 1301:
        push('on-3', { kind: 'on', on: s.value !== 0 });
        break;
      case 1401:
        push('on-4', { kind: 'on', on: s.value !== 0 });
        break;
      case 1103:
        if (s.value >= 0 && s.value <= 100) {
          push('position', { kind: 'number', value: shellyCoverPosToClosedPercent(s.value), unit: '%' });
        }
        break;
      case 5101:
      case 5102: {
        const effective = outputStateByCh.get(0) === false ? 0 : roundTo(clampPercent(s.value), 0);
        push('level', { kind: 'number', value: effective, unit: '%' });
        break;
      }
      case 5201: {
        const effective = outputStateByCh.get(1) === false ? 0 : roundTo(clampPercent(s.value), 0);
        push('level-2', { kind: 'number', value: effective, unit: '%' });
        break;
      }
      case 5301: {
        const effective = outputStateByCh.get(2) === false ? 0 : roundTo(clampPercent(s.value), 0);
        push('level-3', { kind: 'number', value: effective, unit: '%' });
        break;
      }
      case 5401: {
        const effective = outputStateByCh.get(3) === false ? 0 : roundTo(clampPercent(s.value), 0);
        push('level-4', { kind: 'number', value: effective, unit: '%' });
        break;
      }
      case 5103:
        if (s.value >= 1000 && s.value <= 10_000) {
          push('color-temp', { kind: 'number', value: Math.round(s.value), unit: 'K' });
        }
        break;
      case 3101:
        push('temperature', { kind: 'number', value: roundTo(s.value, 1), unit: '°C' });
        break;
      case 3103:
        push('humidity', { kind: 'number', value: roundTo(s.value, 1), unit: '%' });
        break;
      case 3106:
        push('light', { kind: 'number', value: roundTo(s.value, 1), unit: 'lx' });
        break;
      case 3108:
        push('open', { kind: 'open', open: s.value !== 0 });
        break;
      case 3111:
        push('battery', { kind: 'number', value: roundTo(s.value, 0), unit: '%' });
        break;
      case 4101:
      case 4102:
        push('power', { kind: 'number', value: roundTo(s.value, 1), unit: 'W' });
        break;
      case 4103:
      case 4104:
        if (s.value >= 0) {
          const kwh = wattMinutesToKwh(s.value, 3);
          if (kwh !== null) push('total', { kind: 'number', value: kwh, unit: 'kWh' });
        }
        break;
      case 4105:
        emPowerByPhase.set(1, s.value);
        break;
      case 4205:
        emPowerByPhase.set(2, s.value);
        break;
      case 4305:
        emPowerByPhase.set(3, s.value);
        break;
      case 4106:
        if (s.value >= 0) emImportByPhase.set(1, s.value);
        break;
      case 4206:
        if (s.value >= 0) emImportByPhase.set(2, s.value);
        break;
      case 4306:
        if (s.value >= 0) emImportByPhase.set(3, s.value);
        break;
      case 4107:
        if (s.value >= 0) emExportByPhase.set(1, s.value);
        break;
      case 4207:
        if (s.value >= 0) emExportByPhase.set(2, s.value);
        break;
      case 4307:
        if (s.value >= 0) emExportByPhase.set(3, s.value);
        break;
      case 4108:
        push('voltage-l1', { kind: 'number', value: roundTo(s.value, 1), unit: 'V' });
        break;
      case 4208:
        push('voltage-l2', { kind: 'number', value: roundTo(s.value, 1), unit: 'V' });
        break;
      case 4308:
        push('voltage-l3', { kind: 'number', value: roundTo(s.value, 1), unit: 'V' });
        break;
      case 4109:
        push('current-l1', { kind: 'number', value: roundTo(s.value, 2), unit: 'A' });
        break;
      case 4209:
        push('current-l2', { kind: 'number', value: roundTo(s.value, 2), unit: 'A' });
        break;
      case 4309:
        push('current-l3', { kind: 'number', value: roundTo(s.value, 2), unit: 'A' });
        break;
      case 6106:
        push('wet', { kind: 'state', state: s.value !== 0 ? 'wet' : 'dry' });
        break;
    }
  }

  if (rollerStateRaw !== null) {
    const state = normalizeShellyGen1RollerState(rollerStateRaw, rollerPos, false);
    if (state) push('state', { kind: 'state', state });
  }

  if (emPowerByPhase.size > 0) {
    let sum = 0;
    for (const [phase, val] of [...emPowerByPhase.entries()].sort((a, b) => a[0] - b[0])) {
      sum += val;
      if (emPowerByPhase.size > 1) {
        push(`power-l${phase}`, { kind: 'number', value: roundTo(val, 1), unit: 'W' });
      }
    }
    push('power', { kind: 'number', value: roundTo(sum, 1), unit: 'W' });
  }
  if (emImportByPhase.size > 0) {
    let sumWh = 0;
    for (const [phase, val] of [...emImportByPhase.entries()].sort((a, b) => a[0] - b[0])) {
      sumWh += val;
      if (emImportByPhase.size > 1) {
        const kwh = whToKwh(val, 3);
        if (kwh !== null) push(`energy-import-l${phase}`, { kind: 'number', value: kwh, unit: 'kWh' });
      }
    }
    const totalKwh = whToKwh(sumWh, 3);
    if (totalKwh !== null) {
      push('total', { kind: 'number', value: totalKwh, unit: 'kWh' });
      push('energy-import', { kind: 'number', value: totalKwh, unit: 'kWh' });
    }
  }
  if (emExportByPhase.size > 0) {
    let sumWh = 0;
    for (const [phase, val] of [...emExportByPhase.entries()].sort((a, b) => a[0] - b[0])) {
      sumWh += val;
      if (emExportByPhase.size > 1) {
        const kwh = whToKwh(val, 3);
        if (kwh !== null) push(`energy-export-l${phase}`, { kind: 'number', value: kwh, unit: 'kWh' });
      }
    }
    const totalExp = whToKwh(sumWh, 3);
    if (totalExp !== null) push('energy-export', { kind: 'number', value: totalExp, unit: 'kWh' });
  }

  return out;
}
