// Pure mapping from Sonos household topology, playback state and SOAP faults to Whombat's house model.
import type { HouseCapabilityState } from '@whombat/core';
import type { NativeActionResult, NativeCapability, NativeDevice } from '../integration.js';
import { SonosHttpError, SonosNetworkError, SonosSoapFaultError, type SonosZoneGroup } from './upnp.js';

export const MEDIA_CAPABILITY_KEY = 'media';
const SPEAKER_VOLUME_PREFIX = 'volume:';

export function speakerVolumeKey(speakerUuid: string): string {
  return `${SPEAKER_VOLUME_PREFIX}${speakerUuid}`;
}

export function parseSpeakerVolumeKey(capabilityKey: string): string | null {
  if (!capabilityKey.startsWith(SPEAKER_VOLUME_PREFIX)) return null;
  const uuid = capabilityKey.slice(SPEAKER_VOLUME_PREFIX.length);
  return uuid.length > 0 ? uuid : null;
}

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

export type MappedMediaState = 'playing' | 'paused' | 'idle' | 'buffering';

/** Maps Sonos `AVTransport` `TransportState` strings to Whombat House media states. */
export function mapSonosTransportState(raw: string | null | undefined): MappedMediaState {
  switch ((raw ?? '').trim().toUpperCase()) {
    case 'PLAYING':
      return 'playing';
    case 'PAUSED_PLAYBACK':
      return 'paused';
    case 'TRANSITIONING':
      return 'buffering';
    default:
      return 'idle';
  }
}

/**
 * Maps one Sonos zone group to one Whombat `NativeDevice` keyed by its coordinator's RINCON UUID.
 * The coordinator exposes the primary `media` capability (`matter: true`), and every visible speaker in the group
 * exposes its own controllable volume under More detail (`matter: false`).
 */
export function mapZoneGroupToDevice(
  group: SonosZoneGroup,
  modelsByUuid: ReadonlyMap<string, string | null>,
  manufacturersByUuid: ReadonlyMap<string, string | null>,
): NativeDevice {
  const coordinator =
    group.members.find((m) => m.uuid === group.coordinatorUuid) ??
    (group.members[0] as (typeof group.members)[0]);

  const capabilities: NativeCapability[] = [
    {
      key: MEDIA_CAPABILITY_KEY,
      kind: 'media',
      name: coordinator.roomName,
      readOnly: false,
      meta: {
        deviceClass: 'speaker',
        unit: '%',
        min: 0,
        max: 100,
        step: 1,
        matter: true,
      },
    },
  ];

  for (const member of group.members) {
    capabilities.push({
      key: speakerVolumeKey(member.uuid),
      kind: 'media',
      name: member.roomName,
      readOnly: false,
      meta: {
        deviceClass: 'speaker_volume',
        unit: '%',
        min: 0,
        max: 100,
        step: 1,
        matter: false,
      },
    });
  }

  return {
    key: coordinator.uuid,
    name: coordinator.roomName,
    manufacturer: manufacturersByUuid.get(coordinator.uuid) ?? 'Sonos',
    model: modelsByUuid.get(coordinator.uuid) ?? null,
    suggestedRoom: coordinator.roomName,
    capabilities,
  };
}

export interface GroupMediaStateInput {
  available: boolean;
  stale: boolean;
  lastChanged: string | null;
  mediaState: MappedMediaState | null;
  title: string | null;
  artist: string | null;
  volume: number | null;
  muted: boolean | null;
}

/** Builds the `HouseCapabilityState` for a zone group's primary `media` capability (title and artist only). */
export function buildMediaState(input: GroupMediaStateInput): HouseCapabilityState {
  const state = input.mediaState ?? 'idle';
  const showTrack = state !== 'idle';
  return {
    available: input.available,
    stale: input.stale,
    lastChanged: input.lastChanged,
    on: state === 'playing',
    mediaState: state,
    mediaTitle: showTrack ? input.title : null,
    mediaArtist: showTrack ? input.artist : null,
    volume: input.volume,
    muted: input.muted,
  };
}

export interface SpeakerVolumeStateInput {
  available: boolean;
  stale: boolean;
  lastChanged: string | null;
  volume: number | null;
  muted: boolean | null;
}

/** Builds the `HouseCapabilityState` for an individual speaker's volume capability under More detail. */
export function buildSpeakerVolumeState(input: SpeakerVolumeStateInput): HouseCapabilityState {
  return {
    available: input.available,
    stale: input.stale,
    lastChanged: input.lastChanged,
    value: input.volume,
    unit: '%',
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
