/**
 * The house service's copy in a backup file (`house/service.tar`): a ustar of `service.json` (the copy: its integrations'
 * instances with their settings and keys opened, the devices they last reported and the service's own parts, such as
 * the Apple Home bridge's pairing) and, when an integration keeps files, `data.tar` (their data folders).
 *
 * It holds keys as the file's sign-ins do, so it is only ever in the encrypted file and in encrypted spools. Taken back
 * on another box, the house service seals it again under its own key, with the same instance ids, and holds it paused
 * until the owner starts the house: the old box may still run the same devices.
 */
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import {
  type BackupNote,
  HOUSE_SERVICE_AUTH_MAX_LINE_BYTES,
  HOUSE_SERVICE_COPY_PIECE_BYTES,
  HouseServiceCopy,
  HouseServiceCopyData,
  TarReader,
  tarEnd,
  tarHeader,
  tarPadding,
} from '@whombat/core';
import { and, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { houseSources, houses } from '../db/schema/index';
import { anyHouseNeedsIt, wantHouseService } from '../house/native-marker';
import { houseServiceFor } from '../house/service';
import type { Services } from '../services';
import { Spool } from './spool';

const SERVICE_JSON = 'service.json';
const DATA_TAR = 'data.tar';
/** The house service's own part that holds Apple Home's bridge: its identity and pairings. */
const APPLE_HOME_SCOPE = 'apple_home';
/** How a note names Apple Home's bridge (its maker's name, the same in every language). */
const APPLE_HOME_NAME = 'Apple Home';

/** `service.json`: the copy, and what its data folders are. */
const HouseServiceCopyFile = z.object({ copy: HouseServiceCopy, data: HouseServiceCopyData });

/**
 * Asks the house service for its copy and spools it encrypted as the file's entry. Null when the house service isn't
 * on this Whombat or has nothing to copy; throws when it is there but couldn't make it (the caller notes it).
 */
export async function spoolHouseServiceCopy(
  services: Services,
  scratch: string,
): Promise<{ spool: Spool; size: number; instanceIds: string[]; scopes: string[] } | null> {
  const native = houseServiceFor(services).native;
  if (!native.isConfigured) return null;
  // A Whombat whose houses need no house service (no native source, Apple Home off) has nothing in it to carry.
  if (!native.connected && !(await anyHouseNeedsIt(services))) return null;
  const made = await native.copyExport();
  if (made.copy.instances.length === 0 && made.copy.service.length === 0) {
    // Nothing to carry; its data folders' file, if any, is read out so the house service removes it.
    if (made.data) await drain(services, made.copyId);
    return null;
  }
  const spool = await Spool.create(join(scratch, 'house-service.tar'));
  try {
    const json = Buffer.from(JSON.stringify({ copy: made.copy, data: made.data }));
    await spool.write(tarHeader({ name: SERVICE_JSON, size: json.length, mtime: 0 }));
    await spool.write(json);
    await spool.write(tarPadding(json.length));
    if (made.data) {
      await spool.write(tarHeader({ name: DATA_TAR, size: made.data.size, mtime: 0 }));
      const hash = createHash('sha256');
      let size = 0;
      for (let end = false; !end; ) {
        const piece = await native.copyRead(made.copyId, size);
        const bytes = Buffer.from(piece.data, 'base64');
        hash.update(bytes);
        size += bytes.length;
        if (size > made.data.size) throw new Error('the house service’s files grew while they were copied');
        await spool.write(bytes);
        end = piece.end;
      }
      if (size !== made.data.size || hash.digest('hex') !== made.data.sha256) {
        throw new Error('the house service’s files arrived damaged');
      }
      await spool.write(tarPadding(size));
    }
    await spool.write(tarEnd());
    await spool.close();
    return {
      spool,
      size: spool.size,
      instanceIds: made.copy.instances.map((i) => i.id),
      scopes: [...new Set(made.copy.service.map((k) => k.scope))],
    };
  } catch (err) {
    await spool.remove().catch(() => {});
    throw err;
  }
}

async function drain(services: Services, copyId: string): Promise<void> {
  const native = houseServiceFor(services).native;
  for (let offset = 0, end = false; !end; ) {
    const piece = await native.copyRead(copyId, offset);
    offset += Buffer.from(piece.data, 'base64').length;
    end = piece.end;
  }
}

export interface HouseServiceTakeBack {
  /** Whether the house service took the copy back (it answered `copy.import`). */
  taken: boolean;
  /** Instances it took back (held until the owner starts the house). */
  added: number;
  /** The service's own parts the copy carried (`apple_home`): taken back, or kept as this house service had them. */
  scopes: string[];
}

const NOTHING_TAKEN: HouseServiceTakeBack = { taken: false, added: 0, scopes: [] };

/**
 * Hands the file's copy to this Whombat's house service: its data folders in pieces, then the copy, which it takes back
 * held. What it couldn't take back (no house service here, an integration it lacks, a device another instance here
 * runs) the restore names afterwards (`houseServiceLeftOut`).
 */
export async function takeBackHouseService(
  services: Services,
  entry: { spool: Spool | null } | null,
  startWaitMs?: number,
): Promise<HouseServiceTakeBack> {
  if (!entry?.spool) return NOTHING_TAKEN;
  const native = houseServiceFor(services).native;
  const copyId = `hcp${randomBytes(9).toString('hex')}`;
  let file: z.infer<typeof HouseServiceCopyFile> | null = null;
  let json: Buffer[] | null = null;
  let jsonBytes = 0;
  let inData = false;
  let sent = 0;
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let ready: boolean | null = null;
  const ensureReady = async () => {
    if (ready === null) {
      if (native.isConfigured) {
        await wantHouseService(services);
        ready = await native.awaitConnected(startWaitMs ?? native.startWaitMs);
      } else ready = false;
    }
    return ready;
  };
  // Pieces go at most `HOUSE_SERVICE_COPY_PIECE_BYTES` at a time, whatever sizes the file's chunks come in.
  const flush = async (all: boolean) => {
    while (pendingBytes >= HOUSE_SERVICE_COPY_PIECE_BYTES || (all && pendingBytes > 0)) {
      const bytes = pending.length === 1 ? (pending[0] as Buffer) : Buffer.concat(pending, pendingBytes);
      const piece = bytes.subarray(0, Math.min(HOUSE_SERVICE_COPY_PIECE_BYTES, bytes.length));
      const rest = bytes.subarray(piece.length);
      pending = rest.length > 0 ? [rest] : [];
      pendingBytes = rest.length;
      const res = await native.copyWrite(copyId, sent, piece.toString('base64'));
      sent = res.received;
    }
  };

  try {
    const tar = new TarReader();
    for await (const chunk of entry.spool.read()) {
      for (const ev of tar.push(chunk)) {
        if (ev.type === 'entry') {
          if (ev.entry.name === SERVICE_JSON) {
            if (ev.entry.size > HOUSE_SERVICE_AUTH_MAX_LINE_BYTES) throw new Error('copy too large');
            json = [];
          } else if (ev.entry.name === DATA_TAR) {
            // The copy comes first: without a house service to take it, its files aren't read any further.
            if (!file || !(await ensureReady())) return NOTHING_TAKEN;
            inData = true;
          }
        } else if (ev.type === 'data') {
          if (json) {
            jsonBytes += ev.data.length;
            json.push(Buffer.from(ev.data));
          } else if (inData) {
            pending.push(Buffer.from(ev.data));
            pendingBytes += ev.data.length;
            if (pendingBytes >= HOUSE_SERVICE_COPY_PIECE_BYTES) await flush(false);
          }
        } else if (json) {
          const parsed = HouseServiceCopyFile.safeParse(
            JSON.parse(Buffer.concat(json, jsonBytes).toString('utf8')),
          );
          json = null;
          if (!parsed.success) throw new Error('the house service’s copy doesn’t read');
          file = parsed.data;
        } else if (inData) {
          await flush(true);
          inData = false;
        }
      }
    }
    tar.finish();
  } catch (err) {
    services.log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'backup restore: the house service’s copy could not be read',
    );
    return NOTHING_TAKEN;
  }
  if (!file || !(await ensureReady())) return NOTHING_TAKEN;
  try {
    const res = await native.copyImport({ copyId, copy: file.copy, data: file.data });
    return {
      taken: true,
      added: res.instances.filter((i) => i.outcome === 'added').length,
      scopes: [...new Set(file.copy.service.map((k) => k.scope))],
    };
  } catch (err) {
    services.log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'backup restore: the house service didn’t take its copy back',
    );
    return NOTHING_TAKEN;
  }
}

/**
 * What the restored house needs set up again, by the names people know: each native source whose instance this
 * Whombat's house service doesn't run (never taken back, an integration it lacks, a device another instance runs, or
 * no house service answering), and Apple Home when it is on and its bridge's pairing didn't come back.
 */
export async function houseServiceLeftOut(
  services: Services,
  burrowId: string,
  back: HouseServiceTakeBack,
): Promise<BackupNote[]> {
  const [house] = await services.db
    .select({ id: houses.id, appleHome: houses.appleHome })
    .from(houses)
    .where(eq(houses.burrowId, burrowId));
  if (!house) return [];
  const sources = await services.db
    .select({ name: houseSources.name, instanceId: houseSources.nativeInstanceId })
    .from(houseSources)
    .where(and(eq(houseSources.houseId, house.id), isNotNull(houseSources.nativeInstanceId)));
  const native = houseServiceFor(services).native;
  let running = new Set<string>();
  if (sources.length > 0 && native.isConfigured && native.connected) {
    const status = await native.status().catch(() => null);
    running = new Set(status?.instances.map((i) => i.id) ?? []);
  }
  const names = sources.filter((s) => !s.instanceId || !running.has(s.instanceId)).map((s) => s.name);
  if (house.appleHome?.enabled && !(back.taken && back.scopes.includes(APPLE_HOME_SCOPE))) {
    names.push(APPLE_HOME_NAME);
  }
  return names.length > 0
    ? [{ code: 'sign_in_left_out', category: 'house', count: names.length, names: names.slice(0, 20) }]
    : [];
}
