/**
 * Server orchestration for native House integrations: discovery, setup turns, instance and device removal, the release
 * gate, and large setup files over the session upload stream (`house-setup-file`).
 *
 * - Opening Add a source or beginning a setup asks the manager to start the house service (its marker) and waits a
 *   short while for it to answer.
 * - A setup is bound to the owner, their burrow and the session that began it: it is cancelled in the house service
 *   when that session closes or after 15 minutes without a turn (closing any pairing window).
 * - Files up to `HOUSE_SETUP_INLINE_FILE_MAX_BYTES` (32 KiB) may be passed inline in `house.native.setupContinue`;
 *   larger ones (a KNX `.knxproj` up to 64 MiB) use the chunked upload target `{ type: 'house-setup-file', burrow,
 *   setupId, name }`, one at a time per box, and reach the house service in pieces read from disk.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  HOUSE_SETUP_FILE_MAX_BYTES,
  HOUSE_SETUP_INLINE_FILE_MAX_BYTES,
  type HouseIntegrationId,
  type HouseNativeDeviceRemoveResponse,
  type HouseNativeFound,
  type HouseNativeFoundResponse,
  type HouseNativeInstancesResponse,
  type HouseSetupAnswer,
  type HouseSetupStep,
  type HouseSetupTurn,
  houseServerSetupTurnWaitMs,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import { houseDevices, houseSources, houses, sessionUploads } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { filesDir } from '../files/service';
import { ApiError, badRequest, notFound } from '../lib/errors';
import type { SessionPrincipal } from '../managed/trust';
import { ok } from '../routes/define';
import type { Services } from '../services';
import { protocolKnowsHouseNative, requireHouseOwner } from './access';
import { houseDetachNativeSource, houseDevicesSet } from './commands';
import { moveHoldOnRemoval, moveHoldOnSources } from './commands-moving';
import { HouseServiceRpcError } from './native-engine';
import { releaseHouseServiceIfUnused, wantHouseService } from './native-marker';
import { houseServiceFor } from './service';

/** A setup with no turn for this long is over: the house service is told to cancel it. */
export const SETUP_SESSION_TTL_MS = 15 * 60_000;
/** A setup file upload with no new piece for this long is abandoned: another may start, and the sweep removes it. */
export const SETUP_UPLOAD_IDLE_MS = 2 * 60_000;
const UPLOAD_PREFIX = 'hsetup_';
const UPLOAD_FILE = /^hsetup_[A-Za-z0-9_-]{1,64}$/;

interface ActiveSetupRecord {
  setupId: string;
  burrowId: string;
  ownerPrincipalId: string;
  /** The session that began it; null when begun outside a session (the assistant, tests). */
  sessionKey: string | null;
  /** The step the house service waits on now (how long the next turn may take, whether a file is due). */
  step: HouseSetupStep | null;
  expiresAt: number;
}

interface ActiveUpload {
  key: string;
  path: string;
  setupId: string;
}

const setupRegistries = new WeakMap<Services, Map<string, ActiveSetupRecord>>();
const activeUploads = new WeakMap<Services, ActiveUpload>();

function setupRegistryFor(services: Services): Map<string, ActiveSetupRecord> {
  let map = setupRegistries.get(services);
  if (!map) {
    map = new Map();
    setupRegistries.set(services, map);
  }
  return map;
}

function fileMaxBytesOf(step: HouseSetupStep | null): number | null {
  return step?.kind === 'file' ? Math.min(step.maxBytes, HOUSE_SETUP_FILE_MAX_BYTES) : null;
}

/** Tells the house service to drop a setup the person left (closing any pairing window); never throws. */
function cancelInService(services: Services, setupId: string): void {
  const svc = houseServiceFor(services);
  if (!svc.native.isConfigured) return;
  void svc.native.setupCancel(setupId).catch((err) => {
    services.log.debug?.(
      { setupId, err: err instanceof Error ? err.message : String(err) },
      'house setup cancel not delivered',
    );
  });
}

/** Cancels the setups whose 15 minutes ran out; the housekeeping round runs it every minute. */
export function sweepExpiredHouseSetups(
  services: Services,
  now: number = services.clock().getTime(),
): number {
  const reg = setupRegistryFor(services);
  let swept = 0;
  for (const [id, rec] of reg) {
    if (rec.expiresAt > now) continue;
    reg.delete(id);
    cancelInService(services, id);
    swept++;
  }
  return swept;
}

/** Cancels every setup the closing session began. */
export function cancelSessionHouseSetups(services: Services, sessionKey: string): void {
  const reg = setupRegistries.get(services);
  if (!reg) return;
  for (const [id, rec] of reg) {
    if (rec.sessionKey !== sessionKey) continue;
    reg.delete(id);
    cancelInService(services, id);
  }
}

/**
 * Records where a setup stands after a turn. A turn answering after its setup was cancelled (the session closed, it
 * expired) leaves it cancelled.
 */
function updateSetupRecord(
  services: Services,
  access: BurrowAccess,
  turn: HouseSetupTurn,
  begun: { sessionKey: string | null } | null,
): void {
  const reg = setupRegistryFor(services);
  const existing = reg.get(turn.setupId);
  const nextStep = turn.kind === 'done' ? null : turn.step;
  if (!nextStep) {
    reg.delete(turn.setupId);
    return;
  }
  if (!existing && !begun) {
    cancelInService(services, turn.setupId);
    return;
  }
  reg.set(turn.setupId, {
    setupId: turn.setupId,
    burrowId: access.burrow.id,
    ownerPrincipalId: access.principal.id,
    sessionKey: existing?.sessionKey ?? begun?.sessionKey ?? null,
    step: nextStep,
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

function unavailable(message = 'The house service is not answering just now.'): ApiError {
  return new ApiError('conflict', message, { details: { code: 'house_service_unavailable' } });
}

function mapHouseRpcError(err: unknown): never {
  if (err instanceof ApiError) throw err;
  if (err instanceof HouseServiceRpcError) {
    switch (err.code) {
      case 'house_service_unavailable':
      case 'connection_lost':
      case 'timeout':
      case 'paused':
        throw unavailable(err.message);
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
      case 'already_set_up':
        throw new ApiError('conflict', err.message, { details: { code: 'already_set_up' } });
      case 'bad_request':
      case 'not_supported':
        throw badRequest(err.message);
      default:
        throw unavailable(err.message);
    }
  }
  throw err;
}

/**
 * Makes sure the house service runs for the owner's Add a source: asks the manager for its marker (which starts it on a
 * box) and waits a short while for its socket. Still starting after that: "try again in a moment".
 */
async function startHouseService(services: Services): Promise<void> {
  const svc = houseServiceFor(services);
  if (!svc.native.isConfigured) throw unavailable('The house service is not configured on this Whombat.');
  await wantHouseService(services);
  if (await svc.native.awaitConnected(svc.native.startWaitMs)) return;
  throw new ApiError('conflict', 'The house service is starting. Try again in a moment.', {
    details: { code: 'house_service_starting' },
  });
}

/** Lists hubs and devices found on the home network by the house service, starting it when it isn't running. */
export async function readHouseNativeFound(
  services: Services,
  access: BurrowAccess,
  integration: HouseIntegrationId | undefined,
  protocolMinor?: number,
): Promise<HouseNativeFoundResponse> {
  if (!protocolKnowsHouseNative(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
  await startHouseService(services);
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

/**
 * Lists native integration instances with health and whether each is already joined to the house. While the house
 * service isn't running (nothing set up yet, or starting) the list says `ready: false` and is empty.
 */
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

  const notRunning: HouseNativeInstancesResponse = {
    ready: false,
    paused: false,
    storeVersion: null,
    storeFloor: null,
    integrations: [],
    instances: [],
  };
  const svc = houseServiceFor(services);
  if (!svc.native.isConfigured) return notRunning;

  try {
    const st = await svc.native.status();
    return {
      ready: st.ready,
      paused: st.paused,
      storeVersion: st.storeVersion,
      storeFloor: st.storeFloor,
      integrations: st.integrations,
      instances: st.instances.map((inst) => ({
        id: inst.id,
        integration: inst.integration,
        title: inst.title,
        uniqueKey: inst.uniqueKey,
        enabled: inst.enabled,
        answering: inst.answering,
        downSince: inst.downSince,
        reason: inst.answering ? null : (inst.reason ?? null),
        deviceCount: inst.deviceCount,
        sourceId: sourceByInstance.get(inst.id) ?? null,
      })),
    };
  } catch (err) {
    if (err instanceof HouseServiceRpcError && err.code === 'house_service_unavailable') return notRunning;
    mapHouseRpcError(err);
  }
}

/** Starts a native integration setup (gated by the `0083_house_service` release gate), starting the house service. */
export async function beginHouseNativeSetup(
  services: Services,
  access: BurrowAccess,
  input: { integration: HouseIntegrationId; found?: HouseNativeFound | null; host?: string | null },
  protocolMinor?: number,
  sessionKey?: string,
): Promise<HouseSetupTurn> {
  if (!protocolKnowsHouseNative(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
  await requireHouseServiceReleaseGate(services);
  await startHouseService(services);

  const svc = houseServiceFor(services);
  try {
    const turn = await svc.native.setupBegin(input);
    updateSetupRecord(services, access, turn, { sessionKey: sessionKey ?? null });
    return turn;
  } catch (err) {
    mapHouseRpcError(err);
  }
}

function assertOwnedSetup(services: Services, access: BurrowAccess, setupId: string): ActiveSetupRecord {
  const reg = setupRegistryFor(services);
  const rec = reg.get(setupId);
  if (rec && rec.expiresAt <= services.clock().getTime()) {
    reg.delete(setupId);
    cancelInService(services, setupId);
  }
  const live = reg.get(setupId);
  if (!live || live.burrowId !== access.burrow.id || live.ownerPrincipalId !== access.principal.id) {
    throw new ApiError('not_found', 'That setup session has expired or does not exist.', {
      details: { code: 'setup_not_found' },
    });
  }
  return live;
}

/** Continues an active native integration setup session with an inline answer (files > 32 KiB use upload stream). */
export async function continueHouseNativeSetup(
  services: Services,
  access: BurrowAccess,
  setupId: string,
  answer: HouseSetupAnswer,
  protocolMinor?: number,
): Promise<HouseSetupTurn> {
  if (!protocolKnowsHouseNative(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
  await requireHouseServiceReleaseGate(services);
  const rec = assertOwnedSetup(services, access, setupId);

  if (answer.kind === 'file') {
    // Base64's length tells the size without decoding the file.
    const rawSize = Math.floor((answer.contentBase64.length * 3) / 4);
    if (rawSize > HOUSE_SETUP_INLINE_FILE_MAX_BYTES) {
      const maxBytes = fileMaxBytesOf(rec.step);
      throw new ApiError(
        'bad_request',
        'Upload setup files larger than 32 KiB through the house-setup-file upload stream.',
        {
          details: {
            code: 'use_upload_stream',
            maxInlineBytes: HOUSE_SETUP_INLINE_FILE_MAX_BYTES,
            ...(maxBytes ? { maxBytes } : {}),
          },
        },
      );
    }
  }

  const svc = houseServiceFor(services);
  try {
    const turn = await svc.native.setupContinue(setupId, answer, houseServerSetupTurnWaitMs(rec.step));
    updateSetupRecord(services, access, turn, null);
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

/**
 * Removes a native instance from `@whombat/house` and detaches it from the house through the commit pipeline. When it
 * was the last instance and no house has a native source, the house service is no longer wanted (its marker goes).
 */
export async function removeHouseNativeInstance(
  services: Services,
  access: BurrowAccess,
  instanceId: string,
  protocolMinor?: number,
): Promise<{ removed: boolean }> {
  if (!protocolKnowsHouseNative(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
  // Asked before the house service lets go of the instance: a move onto it that isn't finished keeps it. The detach's
  // commit asks again.
  const [house] = await services.db
    .select({ id: houses.id })
    .from(houses)
    .where(eq(houses.burrowId, access.burrow.id));
  if (house) {
    const sources = await services.db
      .select({ id: houseSources.id })
      .from(houseSources)
      .where(and(eq(houseSources.houseId, house.id), eq(houseSources.nativeInstanceId, instanceId)));
    await moveHoldOnSources(
      services.db,
      house.id,
      sources.map((r) => r.id),
    );
  }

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

  // Ask the house service what it still runs; without an answer the marker stays.
  const left = await svc.native.status().catch(() => null);
  if (left) await releaseHouseServiceIfUnused(services, left.instances.length);

  if (!removedFromService && !detachedFromHouse) {
    throw new ApiError('not_found', 'That smart home device or hub was not found.', {
      details: { code: 'native_instance_not_found' },
    });
  }
  return { removed: true };
}

/**
 * Removes one device of a native hub or controller: the house service first (unpairing it where it can), then, only
 * when the device let go (`unpaired`) or was forgotten here (`forgotten`: the person resets the device too), from the
 * house through the commit pipeline. `refused` keeps the device and says why.
 */
export async function removeHouseNativeDevice(
  services: Services,
  access: BurrowAccess,
  deviceId: string,
  protocolMinor?: number,
): Promise<HouseNativeDeviceRemoveResponse> {
  if (!protocolKnowsHouseNative(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);

  const [house] = await services.db
    .select({ id: houses.id })
    .from(houses)
    .where(eq(houses.burrowId, access.burrow.id));
  if (!house) throw notFound('House');
  const [dev] = await services.db
    .select({
      id: houseDevices.id,
      sourceId: houseDevices.sourceId,
      externalId: houseDevices.externalId,
      originHaEntityIds: houseDevices.originHaEntityIds,
      originHaExternalId: houseDevices.originHaExternalId,
    })
    .from(houseDevices)
    .where(and(eq(houseDevices.id, deviceId), eq(houseDevices.houseId, house.id)));
  if (!dev) throw notFound('Device');
  // Asked before the device is unpaired: a device an unfinished move needs is refused while it is still paired. The
  // removal's commit asks again.
  await moveHoldOnRemoval(services.db, house.id, dev);
  const [src] = await services.db
    .select({ engine: houseSources.engine, nativeInstanceId: houseSources.nativeInstanceId })
    .from(houseSources)
    .where(eq(houseSources.id, dev.sourceId));
  if (src?.engine !== 'native' || !src.nativeInstanceId) {
    throw badRequest('Only a device Whombat talks to itself can be removed this way.');
  }

  const svc = houseServiceFor(services);
  let answer: {
    removed: boolean;
    outcome: HouseNativeDeviceRemoveResponse['outcome'];
    detail: string | null;
  };
  try {
    answer = await svc.native.removeDevice(src.nativeInstanceId, dev.externalId);
  } catch (err) {
    mapHouseRpcError(err);
  }
  if (answer.outcome === 'refused' || !answer.removed) {
    return { removed: false, outcome: answer.outcome, detail: answer.detail };
  }
  ok(
    await services.pipeline.commit(
      houseDevicesSet,
      { deviceId, remove: true },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
  return { removed: true, outcome: answer.outcome, detail: answer.detail };
}

/* Setup files ---------------------------------------------------------------------------------------- */

function partialDirOf(services: Services): string {
  return join(filesDir(services.config), 'partial');
}

/** An upload is alive while a piece arrived recently (an abandoned stream leaves its partial file still). */
async function uploadAlive(upload: ActiveUpload, now: number): Promise<boolean> {
  const info = await stat(upload.path).catch(() => null);
  return info !== null && now - info.mtimeMs < SETUP_UPLOAD_IDLE_MS;
}

async function sha256OfFile(path: string): Promise<{ sha256: string; size: number }> {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
    size += (chunk as Buffer).length;
  }
  return { sha256: hash.digest('hex'), size };
}

async function dropUpload(services: Services, key: string, path: string): Promise<void> {
  await rm(path, { force: true }).catch(() => {});
  await dbWrite(services.db, (w) =>
    w.delete(sessionUploads).where(eq(sessionUploads.attachmentId, key)),
  ).catch(() => {});
  if (activeUploads.get(services)?.key === key) activeUploads.delete(services);
}

/**
 * Removes what abandoned setup uploads left: a partial file whose setup is gone or that got no piece for 15 minutes,
 * with its resume record. Returns how many went.
 */
export async function sweepHouseSetupUploads(
  services: Services,
  now: number = services.clock().getTime(),
): Promise<number> {
  const dir = partialDirOf(services);
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => UPLOAD_FILE.test(n));
  const reg = setupRegistryFor(services);
  let swept = 0;
  for (const name of names) {
    const path = join(dir, name);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) continue;
    const setupId = name.slice(UPLOAD_PREFIX.length);
    const live = reg.has(setupId) && now - info.mtimeMs < SETUP_SESSION_TTL_MS;
    if (live) continue;
    await dropUpload(services, name, path);
    swept++;
  }
  return swept;
}

/**
 * Chunked session upload target (`UploadTarget { type: 'house-setup-file', burrow, setupId, name }`): streams a setup
 * file (a KNX `.knxproj` up to 64 MiB) into a private partial file, checks its sha256 on completion, sends it to the
 * house service in pieces and returns `{ turn, sha256 }` in `stream_done.output`. One such upload runs at a time on a
 * box.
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

  const maxBytes = fileMaxBytesOf(rec.step);
  if (maxBytes === null) {
    throw badRequest('This setup step is not waiting for a file.');
  }
  if (spec.size <= 0 || spec.size > maxBytes) {
    throw badRequest(`This setup file must be at most ${maxBytes} bytes.`);
  }

  const key = `${UPLOAD_PREFIX}${target.setupId}`;
  const partialDir = partialDirOf(services);
  await mkdir(partialDir, { recursive: true, mode: 0o700 });
  const path = join(partialDir, key);

  // One large setup file at a time: a second waits until the first is done or abandoned.
  const other = activeUploads.get(services);
  if (other && other.key !== key && (await uploadAlive(other, Date.now()))) {
    throw new ApiError('conflict', 'Another setup file is uploading. Try again when it is done.', {
      details: { code: 'upload_busy' },
    });
  }
  if (other && other.key !== key) await dropUpload(services, other.key, other.path);
  activeUploads.set(services, { key, path, setupId: target.setupId });

  return {
    key,
    size: spec.size,
    path,
    complete: async (announcedSha256) => {
      try {
        const got = await sha256OfFile(path);
        if (got.size !== spec.size || (announcedSha256 && got.sha256 !== announcedSha256)) {
          throw new ApiError('bad_request', 'The uploaded file does not match its checksum.', {
            details: { code: 'upload_integrity' },
          });
        }
        await requireHouseOwner(services.db, access);
        await requireHouseServiceReleaseGate(services);
        const now = assertOwnedSetup(services, access, target.setupId);
        const svc = houseServiceFor(services);
        let turn: HouseSetupTurn;
        try {
          turn = await svc.native.setupFile(
            target.setupId,
            { path, size: got.size, name: target.name, sha256: got.sha256 },
            houseServerSetupTurnWaitMs(now.step),
          );
        } catch (err) {
          mapHouseRpcError(err);
        }
        updateSetupRecord(services, access, turn, null);
        return { turn, sha256: got.sha256 };
      } finally {
        await dropUpload(services, key, path);
      }
    },
  };
}
