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
import { z } from 'zod';
import { anyHouseNeedsIt, wantHouseService } from '../house/native-marker';
import { houseServiceFor } from '../house/service';
import type { Services } from '../services';
import { Spool } from './spool';

const SERVICE_JSON = 'service.json';
const DATA_TAR = 'data.tar';

/** `service.json`: the copy, and what its data folders are. */
const HouseServiceCopyFile = z.object({ copy: HouseServiceCopy, data: HouseServiceCopyData });

/**
 * Asks the house service for its copy and spools it encrypted as the file's entry. Null when the house service isn't
 * on this Whombat or has nothing to copy; throws when it is there but couldn't make it (the caller notes it).
 */
export async function spoolHouseServiceCopy(
  services: Services,
  scratch: string,
): Promise<{ spool: Spool; size: number; instances: number } | null> {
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
    return { spool, size: spool.size, instances: made.copy.instances.length };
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
  /** What the restore says about it (integrations that need setting up again). */
  notes: BackupNote[];
  /** Instances the house service took back (held until the owner starts the house). */
  added: number;
}

/**
 * Hands the file's copy to this Whombat's house service: its data folders in pieces, then the copy, which it takes back
 * held. Instances it can't take back (no house service here, an integration it lacks, a device another instance here
 * runs) need setting up again: the restore says so.
 */
export async function takeBackHouseService(
  services: Services,
  entry: { spool: Spool | null } | null,
  startWaitMs?: number,
): Promise<HouseServiceTakeBack> {
  if (!entry?.spool) return { notes: [], added: 0 };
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
  const leftOut = (n: number): HouseServiceTakeBack => ({
    notes: n > 0 ? [{ code: 'sign_in_left_out', category: 'house', count: n }] : [],
    added: 0,
  });
  const ensureReady = async () => {
    if (ready === null) {
      if (native.isConfigured) {
        await wantHouseService(services);
        ready = await native.awaitConnected(startWaitMs ?? native.startWaitMs);
      } else ready = false;
    }
    return ready;
  };
  const flush = async () => {
    if (pendingBytes === 0) return;
    const bytes = Buffer.concat(pending);
    pending = [];
    pendingBytes = 0;
    const res = await native.copyWrite(copyId, sent, bytes.toString('base64'));
    sent = res.received;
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
            if (!file || !(await ensureReady())) return leftOut(file?.copy.instances.length ?? 0);
            inData = true;
          }
        } else if (ev.type === 'data') {
          if (json) {
            jsonBytes += ev.data.length;
            json.push(Buffer.from(ev.data));
          } else if (inData) {
            pending.push(Buffer.from(ev.data));
            pendingBytes += ev.data.length;
            if (pendingBytes >= HOUSE_SERVICE_COPY_PIECE_BYTES) await flush();
          }
        } else if (json) {
          const parsed = HouseServiceCopyFile.safeParse(
            JSON.parse(Buffer.concat(json, jsonBytes).toString('utf8')),
          );
          json = null;
          if (!parsed.success) throw new Error('the house service’s copy doesn’t read');
          file = parsed.data;
        } else if (inData) {
          await flush();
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
    return leftOut(file?.copy.instances.length ?? 1);
  }
  if (!file) return leftOut(0);
  if (!(await ensureReady())) return leftOut(file.copy.instances.length);
  try {
    const res = await native.copyImport({ copyId, copy: file.copy, data: file.data });
    const added = res.instances.filter((i) => i.outcome === 'added').length;
    const missing = res.instances.filter((i) => i.outcome === 'unknown' || i.outcome === 'taken').length;
    return { notes: leftOut(missing).notes, added };
  } catch (err) {
    services.log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'backup restore: the house service didn’t take its copy back',
    );
    return leftOut(file.copy.instances.length);
  }
}
