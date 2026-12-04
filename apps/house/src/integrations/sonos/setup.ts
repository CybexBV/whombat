// Sonos household discovery (SSDP) and setup flow (confirming found speakers or connecting via speaker address).
import type { HouseNativeFound, HouseSetupAnswer, HouseSetupErrorCode, HouseSetupStep } from '@whombat/core';
import { z } from 'zod';
import type { IntegrationContext, SetupResult } from '../integration.js';
import { buildHouseholdTitle } from './mapping.js';
import {
  endpointBaseUrl,
  fetchDeviceDescription,
  getHouseholdId,
  getZoneGroupState,
  parseEndpointUrl,
  SONOS_DEFAULT_PORT,
  SONOS_SSDP_TARGET,
  type SonosEndpoint,
  SonosHttpError,
  SonosNetworkError,
  SonosSoapFaultError,
} from './upnp.js';

const DISCOVERY_WAIT_MS = 3000;

export const SONOS_TEXT_KEYS = [
  'sonos.connect',
  'sonos.field.host',
  'sonos.field.host_hint',
  'sonos.confirm_speakers',
] as const;

export const SonosSeedSpeakerSchema = z.object({
  uuid: z.string().min(1).max(120),
  host: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65535).default(SONOS_DEFAULT_PORT),
  roomName: z.string().min(1).max(120).optional(),
  model: z.string().max(120).nullable().optional(),
  manufacturer: z.string().max(120).nullable().optional(),
});
export type SonosSeedSpeaker = z.infer<typeof SonosSeedSpeakerSchema>;

export const SonosConfigSchema = z.object({
  householdId: z.string().min(1).max(120),
  /** Seed speaker endpoints used on restart to fetch the household's current topology. */
  speakers: z.array(SonosSeedSpeakerSchema).min(1).max(64),
  /** Set only when the person unchecked specific rooms during setup; omitted includes the whole household. */
  includedUuids: z.array(z.string().min(1).max(120)).min(1).max(64).optional(),
});
export type SonosConfig = z.infer<typeof SonosConfigSchema>;

type SetupState =
  | { phase: 'enter_host' }
  | {
      phase: 'confirm';
      householdId: string;
      speakers: SonosSeedSpeaker[];
    };

function hostFormStep(prefill?: string | null): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'sonos.connect',
    fields: [
      {
        key: 'host',
        kind: 'host',
        labelKey: 'sonos.field.host',
        hintKey: 'sonos.field.host_hint',
        optional: false,
        ...(prefill ? { value: prefill } : {}),
      },
    ],
  };
}

function confirmSpeakersStep(speakers: readonly SonosSeedSpeaker[]): HouseSetupStep {
  return {
    kind: 'choose',
    stepKey: 'sonos.confirm_speakers',
    choices: speakers.map((s) => {
      const room = s.roomName ?? s.uuid;
      const label = s.model ? `${room} · ${s.model}` : room;
      return {
        key: s.uuid,
        name: label.slice(0, 160),
        chosen: true,
      };
    }),
  };
}

/** Parses a person-typed Sonos speaker address (`192.0.2.10`, `192.0.2.10:1400`, or `http://192.0.2.10:1400`). */
export function parseManualHostInput(raw: string): SonosEndpoint | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (trimmed.includes('://')) {
    return parseEndpointUrl(trimmed);
  }
  const url = parseEndpointUrl(`http://${trimmed}`);
  if (!url) return null;
  // Re-check explicit port: `http://192.0.2.10` leaves URL.port empty so parseEndpointUrl defaults to 1400.
  return url;
}

class UnsupportedSonosDeviceError extends Error {
  readonly detail: string | null;
  constructor(detail: string | null) {
    super(detail ?? 'Not a Sonos speaker');
    this.name = 'UnsupportedSonosDeviceError';
    this.detail = detail;
  }
}

async function probeHousehold(
  ctx: IntegrationContext,
  endpoint: SonosEndpoint,
): Promise<{ householdId: string; speakers: SonosSeedSpeaker[] }> {
  const descUrl = `${endpointBaseUrl(endpoint)}/xml/device_description.xml`;
  const seedDesc = await fetchDeviceDescription(ctx, descUrl);
  if (!seedDesc.isZonePlayer || !seedDesc.uuid) {
    throw new UnsupportedSonosDeviceError(seedDesc.modelName ?? seedDesc.roomName ?? null);
  }

  const householdId = await getHouseholdId(ctx, endpoint);
  const groups = await getZoneGroupState(ctx, endpoint);

  const memberMap = new Map<string, { uuid: string; roomName: string; host: string; port: number }>();
  for (const group of groups) {
    for (const member of group.members) {
      if (!memberMap.has(member.uuid)) {
        memberMap.set(member.uuid, member);
      }
    }
  }

  if (memberMap.size === 0) {
    memberMap.set(seedDesc.uuid, {
      uuid: seedDesc.uuid,
      roomName: seedDesc.roomName,
      host: endpoint.host,
      port: endpoint.port,
    });
  }

  const speakers: SonosSeedSpeaker[] = [];
  const members = [...memberMap.values()].sort((a, b) => {
    const byRoom = a.roomName.localeCompare(b.roomName);
    return byRoom !== 0 ? byRoom : a.uuid.localeCompare(b.uuid);
  });

  await Promise.all(
    members.map(async (member) => {
      if (member.uuid === seedDesc.uuid) {
        speakers.push({
          uuid: member.uuid,
          host: member.host,
          port: member.port,
          roomName: member.roomName || seedDesc.roomName,
          model: seedDesc.modelName,
          manufacturer: seedDesc.manufacturer ?? 'Sonos',
        });
        return;
      }
      try {
        const d = await fetchDeviceDescription(
          ctx,
          `${endpointBaseUrl({ host: member.host, port: member.port })}/xml/device_description.xml`,
          3000,
        );
        speakers.push({
          uuid: member.uuid,
          host: member.host,
          port: member.port,
          roomName: member.roomName || d.roomName,
          model: d.modelName,
          manufacturer: d.manufacturer ?? 'Sonos',
        });
      } catch {
        // Keep the speaker from topology even if its individual description read timed out.
        speakers.push({
          uuid: member.uuid,
          host: member.host,
          port: member.port,
          roomName: member.roomName,
          model: null,
          manufacturer: 'Sonos',
        });
      }
    }),
  );

  speakers.sort((a, b) => {
    const byRoom = (a.roomName ?? a.uuid).localeCompare(b.roomName ?? b.uuid);
    return byRoom !== 0 ? byRoom : a.uuid.localeCompare(b.uuid);
  });

  return { householdId, speakers };
}

function mapProbeError(err: unknown, prefillHost: string | null): SetupResult<SonosConfig> {
  const retryStep = hostFormStep(prefillHost);
  const retryState: SetupState = { phase: 'enter_host' };

  if (err instanceof UnsupportedSonosDeviceError) {
    return {
      kind: 'error',
      errorCode: 'unsupported_model',
      detail: err.detail ? err.detail.slice(0, 300) : null,
      step: retryStep,
      state: retryState,
    };
  }

  if (err instanceof SonosNetworkError) {
    return {
      kind: 'error',
      errorCode: err.timedOut ? 'timed_out' : 'not_reached',
      detail: err.message.slice(0, 300),
      step: retryStep,
      state: retryState,
    };
  }

  if (err instanceof SonosSoapFaultError) {
    const code: HouseSetupErrorCode = err.upnpCode === 401 ? 'unsupported_model' : 'refused';
    return {
      kind: 'error',
      errorCode: code,
      detail: err.message.slice(0, 300),
      step: retryStep,
      state: retryState,
    };
  }

  if (err instanceof SonosHttpError) {
    let code: HouseSetupErrorCode = 'failed';
    if (err.status === 401 || err.status === 403) code = 'refused';
    else if (err.status === 404) code = 'unsupported_model';
    return {
      kind: 'error',
      errorCode: code,
      detail: err.detail.slice(0, 300),
      step: retryStep,
      state: retryState,
    };
  }

  return {
    kind: 'error',
    errorCode: 'failed',
    detail: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
    step: retryStep,
    state: retryState,
  };
}

/**
 * Finds Sonos households on the home network via SSDP `ZonePlayer:1`, fetches each speaker's device description
 * and household id, and returns one `HouseNativeFound` per household keyed by `householdId`.
 */
export async function discoverSonos(ctx: IntegrationContext): Promise<HouseNativeFound[]> {
  const replies = await ctx.ssdp(SONOS_SSDP_TARGET, DISCOVERY_WAIT_MS);
  const seenLocations = new Set<string>();
  const households = new Map<
    string,
    Map<string, { uuid: string; roomName: string; model: string | null; host: string; port: number }>
  >();

  await Promise.all(
    replies.map(async (reply) => {
      const location = reply.location.trim();
      if (!location || seenLocations.has(location)) return;
      seenLocations.add(location);

      const endpoint = parseEndpointUrl(location);
      if (!endpoint) return;

      try {
        const desc = await fetchDeviceDescription(ctx, location, 3500);
        if (!desc.isZonePlayer || !desc.uuid) return;
        const householdId = await getHouseholdId(ctx, endpoint);

        let bySpeaker = households.get(householdId);
        if (!bySpeaker) {
          bySpeaker = new Map();
          households.set(householdId, bySpeaker);
        }
        if (!bySpeaker.has(desc.uuid)) {
          bySpeaker.set(desc.uuid, {
            uuid: desc.uuid,
            roomName: desc.roomName,
            model: desc.modelName,
            host: endpoint.host,
            port: endpoint.port,
          });
        }
      } catch (err) {
        ctx.log.warn('sonos discovery probe skipped reply', {
          location,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }),
  );

  const found: HouseNativeFound[] = [];
  const sortedHouseholds = [...households.entries()].sort(([a], [b]) => a.localeCompare(b));

  for (const [householdId, speakerMap] of sortedHouseholds) {
    const speakers = [...speakerMap.values()].sort((a, b) => {
      const byRoom = a.roomName.localeCompare(b.roomName);
      return byRoom !== 0 ? byRoom : a.uuid.localeCompare(b.uuid);
    });
    const primary = speakers[0];
    if (!primary) continue;

    found.push({
      integration: 'sonos',
      key: householdId,
      name: buildHouseholdTitle(speakers.map((s) => s.roomName)),
      model: primary.model,
      host: primary.host,
      port: primary.port,
      alreadySetUp: false,
    });
  }

  return found;
}

/** Starts setup from a discovered Sonos household or a typed speaker address. */
export async function beginSonosSetup(
  ctx: IntegrationContext,
  from: { found: HouseNativeFound | null; host: string | null },
): Promise<SetupResult<SonosConfig>> {
  let endpoint: SonosEndpoint | null = null;
  let prefillHost: string | null = null;

  if (from.found?.host) {
    endpoint = { host: from.found.host, port: from.found.port ?? SONOS_DEFAULT_PORT };
    prefillHost = from.found.host;
  } else if (from.host !== null && from.host !== undefined) {
    prefillHost = from.host.trim() || null;
    if (!prefillHost) {
      return {
        kind: 'step',
        step: hostFormStep(null),
        state: { phase: 'enter_host' } satisfies SetupState,
      };
    }
    endpoint = parseManualHostInput(prefillHost);
    if (!endpoint) {
      return {
        kind: 'error',
        errorCode: 'not_reached',
        detail: null,
        step: hostFormStep(prefillHost),
        state: { phase: 'enter_host' } satisfies SetupState,
      };
    }
  } else {
    return {
      kind: 'step',
      step: hostFormStep(null),
      state: { phase: 'enter_host' } satisfies SetupState,
    };
  }

  try {
    const { householdId, speakers } = await probeHousehold(ctx, endpoint);
    if (speakers.length === 0) {
      return {
        kind: 'error',
        errorCode: 'not_found',
        detail: null,
        step: hostFormStep(prefillHost),
        state: { phase: 'enter_host' } satisfies SetupState,
      };
    }
    return {
      kind: 'step',
      step: confirmSpeakersStep(speakers),
      state: { phase: 'confirm', householdId, speakers } satisfies SetupState,
    };
  } catch (err) {
    return mapProbeError(err, prefillHost);
  }
}

function isSetupState(raw: unknown): raw is SetupState {
  if (!raw || typeof raw !== 'object') return false;
  const rec = raw as Record<string, unknown>;
  if (rec.phase === 'enter_host') return true;
  if (rec.phase === 'confirm' && typeof rec.householdId === 'string' && Array.isArray(rec.speakers)) {
    return true;
  }
  return false;
}

/** Continues setup after either host entry (`form`) or speaker confirmation (`choose`). */
export async function continueSonosSetup(
  ctx: IntegrationContext,
  rawState: unknown,
  answer: HouseSetupAnswer,
): Promise<SetupResult<SonosConfig>> {
  if (!isSetupState(rawState)) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: null,
      step: hostFormStep(null),
      state: { phase: 'enter_host' } satisfies SetupState,
    };
  }

  if (rawState.phase === 'enter_host') {
    if (answer.kind !== 'form') {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: null,
        step: hostFormStep(null),
        state: rawState,
      };
    }
    const rawHost = typeof answer.values.host === 'string' ? answer.values.host.trim() : '';
    const endpoint = parseManualHostInput(rawHost);
    if (!endpoint) {
      return {
        kind: 'error',
        errorCode: 'not_reached',
        detail: null,
        step: hostFormStep(rawHost || null),
        state: rawState,
      };
    }
    try {
      const { householdId, speakers } = await probeHousehold(ctx, endpoint);
      if (speakers.length === 0) {
        return {
          kind: 'error',
          errorCode: 'not_found',
          detail: null,
          step: hostFormStep(rawHost),
          state: rawState,
        };
      }
      return {
        kind: 'step',
        step: confirmSpeakersStep(speakers),
        state: { phase: 'confirm', householdId, speakers } satisfies SetupState,
      };
    } catch (err) {
      return mapProbeError(err, rawHost);
    }
  }

  // Confirmation step (`choose`): no pairing code required.
  if (answer.kind !== 'choose') {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: null,
      step: confirmSpeakersStep(rawState.speakers),
      state: rawState,
    };
  }

  const chosenSet = new Set(answer.keys);
  const selected = rawState.speakers.filter((s) => chosenSet.has(s.uuid));
  if (selected.length === 0) {
    return {
      kind: 'error',
      errorCode: 'not_found',
      detail: null,
      step: confirmSpeakersStep(rawState.speakers),
      state: rawState,
    };
  }

  const config: SonosConfig = {
    householdId: rawState.householdId,
    speakers: rawState.speakers,
    ...(selected.length < rawState.speakers.length ? { includedUuids: selected.map((s) => s.uuid) } : {}),
  };

  return {
    kind: 'done',
    config,
    title: buildHouseholdTitle(selected.map((s) => s.roomName ?? s.uuid)),
    uniqueKey: rawState.householdId,
  };
}
