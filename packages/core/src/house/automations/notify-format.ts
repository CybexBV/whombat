/**
 * Formats a `HouseNotifyAction` at runtime, substituting live device or helper readings from `parts`
 * (optionally rounded or truncated to an integer) while keeping the message bounded to 500 characters.
 */
import type { HouseCapabilityKind, HouseCapabilityState } from '../../domain/house.js';
import { readCapabilityNumber, readCapabilityState } from './evaluate.js';
import type {
  HouseHelperId,
  HouseHelperState,
  HouseNotifyAction,
  HouseNotifyReadingAttribute,
} from './model.js';

export interface NotifyTriggerDevice {
  deviceName: string;
  roomName?: string | null;
}

export interface NotifyReadingLookup {
  getCapabilityState(
    deviceId: string,
    capabilityId: string,
  ): { kind: HouseCapabilityKind; state: HouseCapabilityState } | undefined;
  getHelperState(helperId: HouseHelperId): HouseHelperState | undefined;
  /** The device (and room) whose trigger started the run, when a device trigger started it. */
  triggerDevice?: NotifyTriggerDevice | null;
}

const MAX_NOTIFY_MESSAGE_LEN = 500;

function readAttributeValue(
  state: HouseCapabilityState,
  attribute: HouseNotifyReadingAttribute,
): string | number | null {
  if (attribute === 'available') return state.available ? 'true' : 'false';
  if (!state.available) return 'unavailable';
  switch (attribute) {
    case 'on':
      return typeof state.on === 'boolean' ? (state.on ? 'on' : 'off') : null;
    case 'contactOpen':
      return typeof state.contactOpen === 'boolean' ? (state.contactOpen ? 'open' : 'closed') : null;
    case 'muted':
      return typeof state.muted === 'boolean' ? (state.muted ? 'true' : 'false') : null;
    case 'brightness':
      return typeof state.brightness === 'number' ? state.brightness : null;
    case 'colorTempK':
      return typeof state.colorTempK === 'number' ? state.colorTempK : null;
    case 'white':
      return typeof state.white === 'number' ? state.white : null;
    case 'position':
      return typeof state.position === 'number' ? state.position : null;
    case 'tilt':
      return typeof state.tilt === 'number' ? state.tilt : null;
    case 'temperature':
      return typeof state.temperature === 'number' ? state.temperature : null;
    case 'targetTemp':
      return typeof state.targetTemp === 'number' ? state.targetTemp : null;
    case 'powerW':
      return typeof state.powerW === 'number' ? state.powerW : null;
    case 'energyKwh':
      return typeof state.energyKwh === 'number' ? state.energyKwh : null;
    case 'volume':
      return typeof state.volume === 'number' ? state.volume : null;
    case 'coverState':
      return state.coverState ?? null;
    case 'lockState':
      return state.lockState ?? null;
    case 'alarmState':
      return state.alarmState ?? null;
    case 'hvacMode':
      return state.hvacMode ?? null;
    case 'hvacAction':
      return state.hvacAction ?? null;
    case 'mediaState':
      return state.mediaState ?? null;
    case 'mediaSource':
      return state.mediaSource ?? null;
    case 'mediaTitle':
      return state.mediaTitle ?? null;
    case 'mediaArtist':
      return state.mediaArtist ?? null;
    case 'direction':
      return state.direction ?? null;
    case 'unit':
      return state.unit ?? null;
    case 'value':
      if (state.value === null || state.value === undefined) return null;
      if (typeof state.value === 'boolean') return state.value ? 'on' : 'off';
      return state.value;
  }
}

function formatReading(raw: string | number | null, opts: { round?: number; asInt?: boolean }): string {
  if (raw === null) return 'unknown';
  if (opts.asInt || opts.round !== undefined) {
    const n = typeof raw === 'number' ? raw : raw.trim() !== '' ? Number(raw) : Number.NaN;
    if (Number.isFinite(n)) {
      if (opts.asInt) {
        const t = Math.trunc(n);
        return String(t === 0 ? 0 : t);
      }
      const digits = opts.round ?? 0;
      const factor = 10 ** digits;
      const rounded = Math.round((n + Number.EPSILON) * factor) / factor;
      return String(rounded === 0 ? 0 : rounded);
    }
  }
  return String(raw);
}

/** Renders a `notify` step's message, filling in live readings from `parts` when present. */
export function renderNotifyMessage(step: HouseNotifyAction, lookup: NotifyReadingLookup): string {
  if (!step.parts || step.parts.length === 0) return step.message;
  const chunks: string[] = [];
  for (const part of step.parts) {
    if (part.kind === 'text') {
      chunks.push(part.text);
    } else if (part.kind === 'reading') {
      const target = lookup.getCapabilityState(part.deviceId, part.capabilityId);
      if (!target) {
        chunks.push('unavailable');
        continue;
      }
      let raw: string | number | null;
      if (part.attribute) {
        raw = readAttributeValue(target.state, part.attribute);
      } else if (!target.state.available) {
        raw = 'unavailable';
      } else if (target.kind === 'sensor' || target.kind === 'energy') {
        const num = readCapabilityNumber(target.kind, target.state);
        raw = num !== null ? num : readCapabilityState(target.kind, target.state);
      } else {
        raw = readCapabilityState(target.kind, target.state);
      }
      chunks.push(formatReading(raw, part));
    } else if (part.kind === 'reading_helper') {
      const hs = lookup.getHelperState(part.helperId);
      if (!hs) {
        chunks.push('unknown');
      } else if (hs.kind === 'mode' || hs.kind === 'schedule') {
        chunks.push(hs.on ? 'on' : 'off');
      } else if (hs.kind === 'number') {
        chunks.push(formatReading(hs.value, part));
      } else if (hs.kind === 'select') {
        chunks.push(hs.option);
      } else if (hs.kind === 'text') {
        chunks.push(hs.value);
      } else if (hs.kind === 'datetime') {
        chunks.push(hs.value ?? 'unknown');
      } else {
        chunks.push(hs.status);
      }
    } else if (part.kind === 'trigger_device') {
      const dev = lookup.triggerDevice;
      if (!dev) {
      } else if (part.field === 'room') {
        const room = dev.roomName?.trim();
        if (room) chunks.push(room);
      } else if (part.field === 'name_and_room') {
        const room = dev.roomName?.trim();
        chunks.push(room ? `${dev.deviceName} (${room})` : dev.deviceName);
      } else {
        chunks.push(dev.deviceName);
      }
    }
  }
  const rendered = chunks.join('').replace(/ {2,}/g, ' ').trim();
  if (!rendered) return step.message;
  return rendered.length <= MAX_NOTIFY_MESSAGE_LEN
    ? rendered
    : `${rendered.slice(0, MAX_NOTIFY_MESSAGE_LEN - 1)}…`;
}
