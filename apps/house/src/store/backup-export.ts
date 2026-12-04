// Checkpoint backups of the house service's store: a consistent SQLite copy, the sealing key and the instances' data
// folders, written and fsynced into a new folder before `manifest.json` names it.
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  constants as fsConstants,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { HouseServiceExportResult } from '@whombat/core';
import { writeInstanceDataTar } from './tar.js';

/** The store's metadata keys the exported copy sets (the live store reads `paused` at start). */
export const META_PAUSED = 'paused';
const META_EXPORTED_AT = 'exported_at';

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

const HASH_PIECE_BYTES = 1024 * 1024;

/** A file's sha256 read in pieces, so a large database never sits in memory whole. */
export function sha256OfFileInPieces(path: string, pieceBytes = HASH_PIECE_BYTES): string {
  const hash = createHash('sha256');
  const piece = Buffer.allocUnsafe(pieceBytes);
  const fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    for (
      let n = readSync(fd, piece, 0, pieceBytes, null);
      n > 0;
      n = readSync(fd, piece, 0, pieceBytes, null)
    ) {
      hash.update(piece.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

function writeFileFsync(path: string, data: Buffer | string, mode: number): void {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  const fd = openSync(
    path,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW,
    mode,
  );
  try {
    let offset = 0;
    while (offset < buf.length) {
      const n = writeSync(fd, buf, offset, buf.length - offset);
      if (n <= 0) throw new Error(`Short write while writing ${path}.`);
      offset += n;
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  chmodSync(path, mode);
}

function fsyncFile(path: string): void {
  const fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function fsyncDir(dirPath: string): void {
  const fd = openSync(dirPath, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function escapeSqlString(value: string): string {
  return value.replace(/'/g, "''");
}

export interface HouseStoreBackupInput {
  db: DatabaseSync;
  sealingKey: Buffer;
  now: () => number;
  storeVersion: number;
  storeFloor: number;
  /** The instances whose data folders go into `data.tar`. */
  liveInstanceIds: readonly string[];
  instanceDataRoot: string;
  onExportFolderWritten?: (exportDir: string) => void;
  backupDir: string;
  checkpointId: string | null;
}

/**
 * Writes a consistent SQLite snapshot (`VACUUM INTO`), the sealing key, and optional `data.tar` (POSIX tar
 * of `data/` when any live instance has files) into a new 16-hex subfolder `<exportId>/` under `backupDir`,
 * fsyncs the files and `<exportId>/`, then swaps `manifest.json` (`whombat.house-backup/1`, naming `dir`)
 * in atomically and only afterwards deletes older folders. Any snapshot taken mid-export sees a manifest
 * pointing to a complete folder. The exported DB copy is marked `paused = 'restore'` while the live store
 * stays untouched.
 */
export function exportHouseStoreBackup(input: HouseStoreBackupInput): HouseServiceExportResult {
  const { backupDir, checkpointId } = input;
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  let exportId = randomBytes(8).toString('hex');
  while (existsSync(join(backupDir, exportId))) {
    exportId = randomBytes(8).toString('hex');
  }
  const exportDir = join(backupDir, exportId);
  mkdirSync(exportDir, { recursive: true, mode: 0o700 });
  chmodSync(exportDir, 0o700);

  const exportDb = join(exportDir, 'house.db');
  const exportKey = join(exportDir, 'house.key');
  const exportData = join(exportDir, 'data.tar');
  const tmpManifest = join(backupDir, `.manifest.json.tmp-${randomBytes(6).toString('hex')}`);
  const finalManifest = join(backupDir, 'manifest.json');
  const writtenAt = new Date(input.now()).toISOString();
  const normalizedCheckpointId = checkpointId?.trim() || null;

  let swapped = false;
  try {
    input.db.exec(`VACUUM INTO '${escapeSqlString(exportDb)}'`);

    // Mark only the exported copy paused for restore and switch it to single-file rollback journal mode.
    const copy = new DatabaseSync(exportDb);
    try {
      copy.exec('PRAGMA journal_mode = DELETE;');
      copy
        .prepare(
          'INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        )
        .run(META_PAUSED, 'restore');
      copy
        .prepare(
          'INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        )
        .run(META_EXPORTED_AT, writtenAt);
    } finally {
      copy.close();
    }
    // Clean up any transient journal file next to exportDb.
    rmSync(`${exportDb}-wal`, { force: true });
    rmSync(`${exportDb}-shm`, { force: true });
    rmSync(`${exportDb}-journal`, { force: true });

    chmodSync(exportDb, 0o600);
    fsyncFile(exportDb);
    const dbSha256 = sha256OfFileInPieces(exportDb);

    writeFileFsync(exportKey, input.sealingKey, 0o600);
    const keySha256 = sha256Hex(input.sealingKey);

    // Archive `<stateDir>/data/<instanceId>/...` into `<exportId>/data.tar` only when any live instance has files.
    const tarResult = writeInstanceDataTar(exportData, input.instanceDataRoot, input.liveInstanceIds, 0o600);
    const dataSha256 = tarResult ? tarResult.sha256 : null;

    // Flush the new export folder whole before swapping manifest.json in.
    fsyncDir(exportDir);
    input.onExportFolderWritten?.(exportDir);

    const manifest: Record<string, unknown> = {
      format: 'whombat.house-backup/1',
      dir: exportId,
      storeVersion: input.storeVersion,
      dbSha256,
      keySha256,
      ...(dataSha256 ? { dataSha256 } : {}),
      writtenAt,
      checkpointId: normalizedCheckpointId,
    };
    writeFileFsync(tmpManifest, `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
    renameSync(tmpManifest, finalManifest);
    fsyncDir(backupDir);
    swapped = true;

    // Delete older export folders and any leftovers only after manifest.json names the new folder on disk.
    for (const entry of readdirSync(backupDir)) {
      if (entry === 'manifest.json' || entry === exportId) continue;
      rmSync(join(backupDir, entry), { recursive: true, force: true });
    }
    fsyncDir(backupDir);

    return {
      path: backupDir,
      dir: exportId,
      storeVersion: input.storeVersion,
      storeFloor: input.storeFloor,
      writtenAt,
      exportedAt: writtenAt,
      checkpointId: normalizedCheckpointId,
      dbSha256,
      keySha256,
      ...(dataSha256 ? { dataSha256 } : {}),
    };
  } catch (err) {
    if (!swapped) {
      rmSync(exportDir, { recursive: true, force: true });
      rmSync(tmpManifest, { force: true });
    }
    throw err;
  }
}
