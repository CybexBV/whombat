// Pure mapping from Sonos visible room speakers, playback state and SOAP faults to Whombat's house model.
import type { HouseCapabilityState } from '@whombat/core';
import type { NativeActionResult, NativeDevice } from '../integration.js';
import {
  SonosHttpError,
  type SonosMemberInfo,
  SonosNetworkError,
  SonosSoapFaultError,
  type SonosVanishedDevice,
} from './upnp.js';

export const MEDIA_CAPABILITY_KEY = 'media';

/** Builds a language-neutral household title from visible room names, staying within the 120-char contract limit. */
export function buildHouseholdTitle(roomNames: readonly string[]): string {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of roomNames) {
    const name = raw.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    unique.push(name);
  }
  if (unique.length === 0) return 'Sonos';

  const prefix = 'Sonos · ';
  const maxLen = 120;
  let shown = '';
  let count = 0;

  for (const name of unique) {
    const remaining = unique.length - (count + 1);
    const suffix = remaining > 0 ? ` (+${remaining})` : '';
    const candidate = shown ? `${shown}, ${name}` : name;
    if (prefix.length + candidate.length + suffix.length <= maxLen && count < 3) {
      shown = candidate;
      count++;
    } else {
      break;
    }
  }

  if (count === 0) {
    const first = unique[0] as string;
    const remaining = unique.length - 1;
    const suffix = remaining > 0 ? ` (+${remaining})` : '';
    return `${prefix}${first.slice(0, maxLen - prefix.length - suffix.length)}${suffix}`;
  }

  const extra = unique.length - count;
  return extra > 0 ? `${prefix}${shown} (+${extra})` : `${prefix}${shown}`;
}

export type MappedMediaState = 'playing' | 'paused' | 'idle';

/**
 * Maps Sonos `AVTransport` `TransportState` strings to Whombat House media states, matching the Home Assistant
 * Sonos bridge: `TRANSITIONING` maps to `playing`, and `STOPPED` with a loaded track maps to `paused` (keeping
 * the track title) while `STOPPED` without a track maps to `idle`.
 */
export function mapSonosTransportState(raw: string | null | undefined, hasTrack = false): MappedMediaState {
  switch ((raw ?? '').trim().toUpperCase()) {
    case 'PLAYING':
    case 'TRANSITIONING':
      return 'playing';
    case 'PAUSED_PLAYBACK':
      return 'paused';
    case 'STOPPED':
      return hasTrack ? 'paused' : 'idle';
    default:
      return 'idle';
  }
}

/**
 * Maps one visible Sonos room (active or vanished, e.g. a sleeping Roam/Move or speaker on Bluetooth)
 * to one Whombat `NativeDevice` keyed by that room's RINCON UUID, matching Home Assistant's per-room
 * `media_player` model so grouping, ungrouping, or temporary sleep never changes device or capability identity.
 */
export function mapRoomSpeakerToDevice(
  member: Pick<SonosMemberInfo | SonosVanishedDevice, 'uuid' | 'roomName'>,
  modelsByUuid: ReadonlyMap<string, string | null>,
  manufacturersByUuid: ReadonlyMap<string, string | null>,
): NativeDevice {
  return {
    key: member.uuid,
    name: member.roomName,
    manufacturer: manufacturersByUuid.get(member.uuid) ?? 'Sonos',
    model: modelsByUuid.get(member.uuid) ?? null,
    suggestedRoom: member.roomName,
    capabilities: [
      {
        key: MEDIA_CAPABILITY_KEY,
        kind: 'media',
        name: member.roomName,
        readOnly: false,
        meta: {
          deviceClass: 'speaker',
          unit: '%',
          min: 0,
          max: 100,
          step: 1,
          matter: true,
        },
        // Home Assistant 2026.12.0 (`homeassistant/components/sonos/media_player.py`, `SonosEntity.__init__`)
        // uses `self.soco.uid` (the speaker's `RINCON_...` UUID) as `_attr_unique_id`.
        ...(member.uuid ? { haUniqueIds: [member.uuid] } : {}),
      },
    ],
  };
}

export interface RoomMediaStateInput {
  available: boolean;
  stale: boolean;
  lastChanged: string | null;
  mediaState: MappedMediaState | null;
  title: string | null;
  artist: string | null;
  volume: number | null;
  muted: boolean | null;
}

/**
 * Builds the `HouseCapabilityState` for one room's `media` capability (title and artist only).
 * Follows the Home Assistant bridge's `on` rule (`state !== 'off' && state !== 'standby'`).
 */
export function buildMediaState(input: RoomMediaStateInput): HouseCapabilityState {
  const state = input.mediaState ?? 'idle';
  const showTrack = state !== 'idle';
  return {
    available: input.available,
    stale: input.stale,
    lastChanged: input.lastChanged,
    on: (state as string) !== 'off' && (state as string) !== 'standby',
    mediaState: state,
    mediaTitle: showTrack ? input.title : null,
    mediaArtist: showTrack ? input.artist : null,
    volume: input.volume,
    muted: input.muted,
  };
}

/** Maps a Sonos UPnP/HTTP/network error during `act` into a structured `NativeActionResult`. */
export function mapActionError(err: unknown): NativeActionResult {
  if (err instanceof SonosSoapFaultError) {
    const detail = err.message.slice(0, 300);
    if (err.upnpCode === 401) return { outcome: 'failed', errorCode: 'unsupported', detail };
    if (err.upnpCode === 402) return { outcome: 'failed', errorCode: 'out_of_range', detail };
    if (err.upnpCode === 701 || err.upnpCode === 711 || err.upnpCode === 712 || err.upnpCode === 800) {
      return { outcome: 'failed', errorCode: 'refused', detail };
    }
    return { outcome: 'failed', errorCode: 'failed', detail };
  }

  if (err instanceof SonosNetworkError) {
    return {
      outcome: 'not_confirmed',
      errorCode: err.timedOut ? 'not_answering' : 'not_reached',
      detail: err.message.slice(0, 300),
    };
  }

  if (err instanceof SonosHttpError) {
    const detail = err.detail.slice(0, 300);
    if (err.status === 401 || err.status === 403) {
      return { outcome: 'failed', errorCode: 'refused', detail };
    }
    return { outcome: 'failed', errorCode: 'failed', detail };
  }

  return {
    outcome: 'failed',
    errorCode: 'failed',
    detail: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
  };
}
