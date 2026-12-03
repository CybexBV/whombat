/**
 * Server orchestration for native House integration discovery, setup turns, instance listing/removal,
 * release-gate checks, and large setup file transfers over the session upload stream (`house-setup-file`).
 *
 * - Files up to `HOUSE_SETUP_INLINE_FILE_MAX_BYTES` (32 KiB) may be passed inline in `house.native.setupContinue`;
 *   larger files (such as KNX `.knxproj` up to 64 MiB) use the chunked session upload target
 *   `{ type: 'house-setup-file', burrow, setupId, name }`, keeping every control message inside 64 KiB.
 * - Setup sessions are bound to the owning burrow and owner principal while in progress.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  HOUSE_SETUP_FILE_MAX_BYTES,
  HOUSE_SETUP_INLINE_FILE_MAX_BYTES,
  type HouseIntegrationId,
  type HouseNativeFound,
  type HouseNativeDeviceRemoveResponse,
  type HouseNativeFoundResponse,
  type HouseNativeInstancesResponse,
  type HouseSetupAnswer,
  type HouseSetupStep,
  type HouseSetupTurn,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import { houseDevices, houseSources, houses, sessionUploads } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { filesDir } from '../files/service';
import { ApiError, badRequest, notFound } from '../lib/errors';
import type { SessionPrincipal } from '../managed/trust';
import type { Services } from '../services';
import { protocolKnowsHouseNative, protocolKnowsHouseNativeDevices, requireHouseOwner } from './access';
import { houseDetachNativeSource, houseDevicesSet } from './commands';
import { HouseServiceRpcError } from './native-engine';
import { houseServiceFor } from './service';

const SETUP_SESSION_TTL_MS = 15 * 60_000;

interface ActiveSetupRecord {
  setupId: string;
  burrowId: string;
  ownerPrincipalId: string;
  fileMaxBytes: number | null;
  expiresAt: number;
}

const setupRegistries = new WeakMap<Services, Map<string, ActiveSetupRecord>>();

function setupRegistryFor(services: Services): Map<string, ActiveSetupRecord> {
  let map = setupRegistries.get(services);
  if (!map) {
    map = new Map();
    setupRegistries.set(services, map);
  }
  const now = services.clock().getTime();
  for (const [id, rec] of map) {
    if (rec.expiresAt <= now) map.delete(id);
  }
  return map;
}

function fileMaxBytesOf(step: HouseSetupStep | null): number | null {
  return step?.kind === 'file' ? Math.min(step.maxBytes, HOUSE_SETUP_FILE_MAX_BYTES) : null;
}

function updateSetupRecord(services: Services, access: BurrowAccess, turn: HouseSetupTurn): void {
  const reg = setupRegistryFor(services);
  if (turn.kind === 'done') {
    reg.delete(turn.setupId);
    return;
  }
  const nextStep = turn.kind === 'step' ? turn.step : turn.step;
  if (!nextStep) {
    reg.delete(turn.setupId);
    return;
  }
  reg.set(turn.setupId, {
    setupId: turn.setupId,
    burrowId: access.burrow.id,
    ownerPrincipalId: access.principal.id,
    fileMaxBytes: fileMaxBytesOf(nextStep),
    expiresAt: services.clock().getTime() + SETUP_SESSION_TTL_MS,
  });
}

/** Refuses native setup/attach operations with `release_gate_closed` while the rollback target lacks `0083_house_service`. */
export async function requireHouseServiceReleaseGate(services: Services): Promise<void> {
  if (await services.newerAutomations.houseServiceReady()) return;
  throw new ApiError('conflict', 'Direct smart home connections become available after the next update.', {
    details: { code: 'release_gate_closed' },
  });
}

function mapHouseRpcError(err: unknown): never {
  if (err instanceof ApiError) throw err;
  if (err instanceof HouseServiceRpcError) {
    switch (err.code) {
      case 'house_service_unavailable':
      case 'timeout':
      case 'paused':
        throw new ApiError('conflict', err.message, {
          details: { code: 'house_service_unavailable' },
        });
      case 'setup_not_found':
        throw new ApiError('not_found', err.message, {
          details: { code: 'setup_not_found' },
        });
      case 'instance_not_found':
        throw new ApiError('not_found', err.message, {
          details: { code: 'native_instance_not_found' },
        });
      case 'integration_not_found':
      case 'not_found':
        throw new ApiError('not_found', err.message);
      case 'already_exists':
        throw new ApiError('conflict', err.message, { details: { code: 'already_exists' } });
      case 'bad_request':
      case 'not_supported':
        throw badRequest(err.message);
      default:
        throw new ApiError('conflict', err.message, {
          details: { code: 'house_service_unavailable' },
        });
    }
  }
  throw err;
}

/** Lists hubs and devices found on the home network by the house service. */
export async function readHouseNativeFound(
  services: Services,
  access: BurrowAccess,
  integration: HouseIntegrationId | undefined,
  protocolMinor?: number,
): Promise<HouseNativeFoundResponse> {
  if (!protocolKnowsHouseNative(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
  const svc = houseServiceFor(services);
  try {
    const [status, discovered] = await Promise.all([
      svc.native.status(),
      svc.native.discoverNetwork(integration),
    ]);
    return {
      found: discovered.found,
      integrations: status.integrations,
    };
  } catch (err) {
    mapHouseRpcError(err);
  }
}

/** Lists native integration instances with health and whether each is already joined to the house. */
export async function readHouseNativeInstances(
  services: Services,
  access: BurrowAccess,
  protocolMinor?: number,
): Promise<HouseNativeInstancesResponse> {
  if (!protocolKnowsHouseNative(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);

  const [house] = await services.db
    .select({ id: houses.id })
    .from(houses)
    .where(eq(houses.burrowId, access.burrow.id));
  const attachedSources = house
    ? await services.db
        .select({ id: houseSources.id, nativeInstanceId: houseSources.nativeInstanceId })
        .from(houseSources)
        .where(and(eq(houseSources.houseId, house.id), eq(houseSources.engine, 'native')))
    : [];
  const sourceByInstance = new Map<string, string>();
  for (const s of attachedSources) {
    if (s.nativeInstanceId) sourceByInstance.set(s.nativeInstanceId, s.id);
  }

  const svc = houseServiceFor(services);
  if (!svc.native.isConfigured) {
    return {
      ready: false,
      paused: false,
      storeVersion: null,
      storeFloor: null,
      integrations: [],
      instances: [],
    };
  }

  try {
    const st = await svc.native.status();
    return {
      ready: st.ready,
      paused: st.paused,
      storeVersion: st.storeVersion,
      storeFloor: st.storeFloor,
      integrations: st.integrations,
      instances: st.instances.map((inst) => ({
        ...inst,
        sourceId: sourceByInstance.get(inst.id) ?? null,
      })),
    };
  } catch (err) {
    mapHouseRpcError(err);
  }
}

/** Starts a native integration setup session (gated by the `0083_house_service` release gate). */
export async function beginHouseNativeSetup(
  services: Services,
  access: BurrowAccess,
  input: { integration: HouseIntegrationId; found?: HouseNativeFound | null; host?: string | null },
  protocolMinor?: number,
): Promise<HouseSetupTurn> {
  if (!protocolKnowsHouseNative(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
  await requireHouseServiceReleaseGate(services);

  const svc = houseServiceFor(services);
  try {
    const turn = await svc.native.setupBegin(input);
    updateSetupRecord(services, access, turn);
    return turn;
  } catch (err) {
    mapHouseRpcError(err);
  }
}

function assertOwnedSetup(services: Services, access: BurrowAccess, setupId: string): ActiveSetupRecord {
  const rec = setupRegistryFor(services).get(setupId);
  if (!rec || rec.burrowId !== access.burrow.id || rec.ownerPrincipalId !== access.principal.id) {
    throw new ApiError('not_found', 'That setup session has expired or does not exist.', {
      details: { code: 'setup_not_found' },
    });
  }
  return rec;
}

/** Continues an active native integration setup session with an inline answer (files > 32 KiB use upload stream). */
export async function continueHouseNativeSetup(
  services: Services,
  access: BurrowAccess,
  setupId: string,
  answer: HouseSetupAnswer,
  protocolMinor?: number,
  options: { allowLargeFile?: boolean } = {},
): Promise<HouseSetupTurn> {
  if (!protocolKnowsHouseNative(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
  await requireHouseServiceReleaseGate(services);
  const rec = assertOwnedSetup(services, access, setupId);

  if (answer.kind === 'file' && !options.allowLargeFile) {
    const rawSize = Buffer.from(answer.contentBase64, 'base64').length;
    if (rawSize > HOUSE_SETUP_INLINE_FILE_MAX_BYTES) {
      throw new ApiError(
        'bad_request',
        'Upload setup files larger than 32 KiB through the house-setup-file upload stream.',
        {
          details: {
            code: 'use_upload_stream',
            maxInlineBytes: HOUSE_SETUP_INLINE_FILE_MAX_BYTES,
            ...(rec.fileMaxBytes ? { maxBytes: rec.fileMaxBytes } : {}),
          },
        },
      );
    }
  }

  const svc = houseServiceFor(services);
  try {
    const turn = await svc.native.setupContinue(setupId, answer);
    updateSetupRecord(services, access, turn);
    return turn;
  } catch (err) {
    mapHouseRpcError(err);
  }
}

/** Cancels an active native integration setup session. */
export async function cancelHouseNativeSetup(
  services: Services,
  access: BurrowAccess,
  setupId: string,
  protocolMinor?: number,
): Promise<{ cancelled: boolean }> {
  if (!protocolKnowsHouseNative(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
  const reg = setupRegistryFor(services);
  const rec = reg.get(setupId);
  if (rec && (rec.burrowId !== access.burrow.id || rec.ownerPrincipalId !== access.principal.id)) {
    throw new ApiError('not_found', 'That setup session has expired or does not exist.', {
      details: { code: 'setup_not_found' },
    });
  }
  reg.delete(setupId);

  const svc = houseServiceFor(services);
  try {
    return await svc.native.setupCancel(setupId);
  } catch (err) {
    mapHouseRpcError(err);
  }
}

/** Removes a native instance from `@whombat/house` and detaches it from the house through the commit pipeline. */
export async function removeHouseNativeInstance(
  services: Services,
  access: BurrowAccess,
  instanceId: string,
  protocolMinor?: number,
): Promise<{ removed: boolean }> {
  if (!protocolKnowsHouseNative(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);

  const svc = houseServiceFor(services);
  let removedFromService = false;
  try {
    const res = await svc.native.removeInstance(instanceId);
    removedFromService = res.removed;
  } catch (err) {
    if (err instanceof HouseServiceRpcError && err.code === 'instance_not_found') {
      removedFromService = false;
    } else {
      mapHouseRpcError(err);
    }
  }

  const detached = await services.pipeline.commit(
    houseDetachNativeSource,
    { instanceId },
    { burrowId: access.burrow.id, actorId: access.principal.id },
  );
  const detachedFromHouse = detached.status === 'ok' && detached.result.detached;

  if (!removedFromService && !detachedFromHouse) {
    throw new ApiError('not_found', 'That smart home device or hub was not found.', {
      details: { code: 'native_instance_not_found' },
    });
  }
  return { removed: true };
}

/**
 * Unpairs one native device: the house service asks its integration first and only `unpaired` or `forgotten` takes the
 * device out of House (through the commit pipeline); `refused` changes nothing and carries the integration's reason.
 * Never retried by the session (the device may have been paired again meanwhile).
 */
export async function removeHouseNativeDevice(
  services: Services,
  access: BurrowAccess,
  deviceId: string,
  protocolMinor?: number,
): Promise<HouseNativeDeviceRemoveResponse> {
  if (!protocolKnowsHouseNativeDevices(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);

  const [house] = await services.db
    .select({ id: houses.id })
    .from(houses)
    .where(eq(houses.burrowId, access.burrow.id));
  if (!house) throw notFound('House');
  const [dev] = await services.db
    .select({ id: houseDevices.id, sourceId: houseDevices.sourceId, externalId: houseDevices.externalId })
    .from(houseDevices)
    .where(and(eq(houseDevices.id, deviceId), eq(houseDevices.houseId, house.id)));
  if (!dev) throw notFound('Device');
  const [src] = await services.db
    .select({ engine: houseSources.engine, nativeInstanceId: houseSources.nativeInstanceId })
    .from(houseSources)
    .where(eq(houseSources.id, dev.sourceId));
  if (src?.engine !== 'native' || !src.nativeInstanceId) {
    throw new ApiError('not_found', 'That device isn’t connected directly to Whombat.', {
      details: { code: 'native_instance_not_found' },
    });
  }

  const svc = houseServiceFor(services);
  let res: Awaited<ReturnType<typeof svc.native.removeDevice>>;
  try {
    res = await svc.native.removeDevice(src.nativeInstanceId, dev.externalId);
  } catch (err) {
    mapHouseRpcError(err);
  }
  if (!res.removed || res.outcome === 'refused') {
    return { outcome: 'refused', detail: res.detail ?? null };
  }

  await services.pipeline.commit(
    houseDevicesSet,
    { deviceId: dev.id, remove: true },
    { burrowId: access.burrow.id, actorId: access.principal.id },
  );
  return { outcome: res.outcome, detail: null };
}

/**
 * Chunked session upload target (`UploadTarget { type: 'house-setup-file', burrow, setupId, name }`):
 * streams a setup file (e.g. KNX `.knxproj` up to 64 MiB) into a private partial file, verifies
 * its SHA-256 on completion, forwards it to `setup.continue`, and returns `{ turn, sha256 }` in `stream_done.output`.
 */
export async function houseSetupFileUploadTarget(
  services: Services,
  access: BurrowAccess,
  sessionPrincipal: SessionPrincipal,
  target: { setupId: string; name: string },
  spec: { size: number; sha256?: string },
): Promise<{
  key: string;
  size: number;
  path: string;
  complete: (sha256: string | undefined) => Promise<{ turn: HouseSetupTurn; sha256: string }>;
}> {
  if (!protocolKnowsHouseNative(sessionPrincipal.protocolMinor)) throw notFound('Upload');
  await requireHouseOwner(services.db, access);
  await requireHouseServiceReleaseGate(services);
  const rec = assertOwnedSetup(services, access, target.setupId);

  if (rec.fileMaxBytes === null) {
    throw badRequest('This setup step is not waiting for a file.');
  }
  if (spec.size <= 0 || spec.size > rec.fileMaxBytes) {
    throw badRequest(`This setup file must be at most ${rec.fileMaxBytes} bytes.`);
  }

  const key = `hsetup_${target.setupId}`;
  const partialDir = join(filesDir(services.config), 'partial');
  await mkdir(partialDir, { recursive: true, mode: 0o700 });
  const path = join(partialDir, key);

  return {
    key,
    size: spec.size,
    path,
    complete: async (announcedSha256) => {
      try {
        const bytes = await readFile(path);
        const actualSha256 = createHash('sha256').update(bytes).digest('hex');
        if (bytes.length !== spec.size || (announcedSha256 && actualSha256 !== announcedSha256)) {
          throw new ApiError('bad_request', 'The uploaded file does not match its checksum.', {
            details: { code: 'upload_integrity' },
          });
        }
        const turn = await continueHouseNativeSetup(
          services,
          access,
          target.setupId,
          { kind: 'file', name: target.name, contentBase64: bytes.toString('base64') },
          sessionPrincipal.protocolMinor,
          { allowLargeFile: true },
        );
        return { turn, sha256: actualSha256 };
      } finally {
        await rm(path, { force: true }).catch(() => {});
        await dbWrite(services.db, (w) =>
          w.delete(sessionUploads).where(eq(sessionUploads.attachmentId, key)),
        ).catch(() => {});
      }
    },
  };
}
