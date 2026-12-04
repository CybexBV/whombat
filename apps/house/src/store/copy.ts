// The house service's copy for a backup file: its instances with their config and keys opened, the service's own
// sealed parts (the Apple Home bridge's pairing) and the instances' data folders as a ustar of regular files. The
// server keeps the copy only inside the encrypted backup file; the house service that takes it back seals everything
// again under its own key, bound to the same instance ids. Opened config never touches the disk here: the copy itself
// travels over the socket, and only the data folders (which are plain files on disk already) wait in a file.
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  HOUSE_SERVICE_COPY_DATA_MAX_BYTES,
  HOUSE_SERVICE_COPY_FORMAT,
  type HouseServiceCopy,
  type HouseServiceCopyInstance,
  type HouseServiceCopyOutcome,
  isSafeTarPath,
  TarReader,
  tarEnd,
  tarHeader,
  tarPadding,
} from '@whombat/core';
import type { HouseStore, StoredInstance } from './store.js';

const PIECE_BYTES = 1024 * 1024;
const ID_RE = /^[A-Za-z0-9_-]+$/;

/** Where copies wait between their pieces (`<state>/copies`, 0700); emptied when the service starts. */
export function copiesDir(store: HouseStore): string {
  return join(store.stateDir, 'copies');
}

export function newCopyId(): string {
  return `hcp${randomBytes(9).toString('hex')}`;
}

/** The copy's outgoing data folders (`out-<id>.tar`) or an incoming copy's (`in-<id>.tar`). */
export function copyDataPath(store: HouseStore, direction: 'out' | 'in', copyId: string): string {
  if (!ID_RE.test(copyId)) throw new Error('Invalid copy id.');
  return join(copiesDir(store), `${direction}-${copyId}.tar`);
}

export function ensureCopiesDir(store: HouseStore): string {
  const dir = copiesDir(store);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Removes every copy left waiting (at start, and before a new export). */
export function clearCopies(store: HouseStore, keep: readonly string[] = []): void {
  const dir = copiesDir(store);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (keep.includes(name)) continue;
    rmSync(join(dir, name), { force: true, recursive: true });
  }
}

/** The copy's document: every instance with its config, keys and devices, and the service's own parts. */
export function makeCopyDocument(store: HouseStore, now: number): HouseServiceCopy {
  const instances: HouseServiceCopyInstance[] = [];
  for (const stored of store.listInstances()) {
    const unsealed = store.unsealInstanceConfig(stored.id);
    if (!unsealed) continue;
    instances.push({
      id: stored.id,
      integration: stored.integration,
      configVersion: stored.configVersion,
      title: stored.title.slice(0, 200) || stored.integration,
      uniqueKey: stored.uniqueKey,
      enabled: stored.enabled,
      createdAt: stored.createdAt,
      config: unsealed.config,
      keys: store.openInstanceKeys(stored.id),
      devices: store.loadInstanceDevices(stored.id),
    });
  }
  return {
    format: HOUSE_SERVICE_COPY_FORMAT,
    storeVersion: store.storeVersion,
    madeAt: new Date(now).toISOString(),
    instances,
    service: store.openServiceKeys(),
  };
}

function writeAll(fd: number, buf: Uint8Array, hash: ReturnType<typeof createHash>): void {
  hash.update(buf);
  let offset = 0;
  while (offset < buf.length) {
    const n = writeSync(fd, buf, offset, buf.length - offset);
    if (n <= 0) throw new Error('Short write while writing the copy.');
    offset += n;
  }
}

/** Every regular file below `<root>/<id>/`, never following a link, as archive paths `<id>/<path>`. */
function filesOf(root: string, ids: readonly string[]): { path: string; abs: string }[] {
  const out: { path: string; abs: string }[] = [];
  const walk = (abs: string, rel: string) => {
    for (const name of readdirSync(abs).sort()) {
      const childAbs = join(abs, name);
      const childRel = `${rel}/${name}`;
      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(childAbs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(childAbs, childRel);
      else if (st.isFile()) out.push({ path: childRel, abs: childAbs });
    }
  };
  for (const id of [...ids].sort()) {
    if (!ID_RE.test(id)) continue;
    const top = join(root, id);
    try {
      const st = lstatSync(top);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
    } catch {
      continue;
    }
    walk(top, id);
  }
  return out;
}

/**
 * Writes the instances' data folders to `outPath` as a ustar of regular files only (`<id>/<path>`), the format the
 * backup file's own reader takes. Returns null, writing nothing, when no instance keeps a file. A path that a ustar
 * can't hold, or folders past the copy's limit, fail the copy: a copy never leaves a file out quietly.
 */
export function writeCopyData(
  store: HouseStore,
  outPath: string,
  instanceIds: readonly string[],
): { size: number; sha256: string } | null {
  const files = filesOf(store.instanceDataRoot(), instanceIds);
  if (files.length === 0) return null;
  const hash = createHash('sha256');
  const fd = openSync(
    outPath,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW,
    0o600,
  );
  let size = 0;
  let ok = false;
  const piece = Buffer.allocUnsafe(PIECE_BYTES);
  try {
    for (const file of files) {
      if (!isSafeTarPath(file.path)) throw new Error(`A file name is too long for the copy: ${file.path}`);
      const inFd = openSync(file.abs, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
      try {
        const total = fstatSync(inFd).size;
        if (size + total > HOUSE_SERVICE_COPY_DATA_MAX_BYTES) {
          throw new Error('The integrations’ files are too large for a copy.');
        }
        const header = tarHeader({ name: file.path, size: total, mtime: 0 });
        writeAll(fd, header, hash);
        let left = total;
        while (left > 0) {
          const n = readSync(inFd, piece, 0, Math.min(PIECE_BYTES, left), null);
          // An integration writing the file meanwhile fails this copy rather than leave a torn file in it.
          if (n <= 0) throw new Error(`A file changed while it was copied: ${file.path}`);
          writeAll(fd, piece.subarray(0, n), hash);
          left -= n;
        }
        const pad = tarPadding(total);
        if (pad.length) writeAll(fd, pad, hash);
        size += header.length + total + pad.length;
      } finally {
        closeSync(inFd);
      }
      if (size > HOUSE_SERVICE_COPY_DATA_MAX_BYTES)
        throw new Error('The integrations’ files are too large for a copy.');
    }
    const end = tarEnd();
    writeAll(fd, end, hash);
    size += end.length;
    fsyncSync(fd);
    ok = true;
  } finally {
    closeSync(fd);
    if (!ok) rmSync(outPath, { force: true });
  }
  return { size, sha256: hash.digest('hex') };
}

/** One piece of a file from `offset` (at most `PIECE_BYTES`), and whether it was the last. */
export function readPiece(path: string, offset: number): { bytes: Buffer; end: boolean } {
  const fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const buf = Buffer.allocUnsafe(PIECE_BYTES);
    const n = readSync(fd, buf, 0, PIECE_BYTES, offset);
    const st = lstatSync(path);
    return { bytes: buf.subarray(0, n), end: offset + n >= st.size };
  } finally {
    closeSync(fd);
  }
}

/** Appends one piece at `offset` (the file's size so far; a piece sent again at its own offset is taken once). */
export function writePiece(path: string, offset: number, bytes: Buffer): number {
  let size = 0;
  try {
    size = lstatSync(path).size;
  } catch {
    size = 0;
  }
  if (offset < size && offset + bytes.length <= size) return size;
  if (offset !== size) throw new Error(`Expected the piece at ${size}, got ${offset}.`);
  if (size + bytes.length > HOUSE_SERVICE_COPY_DATA_MAX_BYTES) throw new Error('The copy is too large.');
  const fd = openSync(
    path,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_APPEND | fsConstants.O_NOFOLLOW,
    0o600,
  );
  try {
    let at = 0;
    while (at < bytes.length) {
      const n = writeSync(fd, bytes, at, bytes.length - at);
      if (n <= 0) throw new Error('Short write while receiving the copy.');
      at += n;
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return size + bytes.length;
}

function sha256OfFile(path: string): { size: number; sha256: string } {
  const hash = createHash('sha256');
  const fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  let size = 0;
  try {
    const buf = Buffer.allocUnsafe(PIECE_BYTES);
    for (
      let n = readSync(fd, buf, 0, PIECE_BYTES, null);
      n > 0;
      n = readSync(fd, buf, 0, PIECE_BYTES, null)
    ) {
      hash.update(buf.subarray(0, n));
      size += n;
    }
  } finally {
    closeSync(fd);
  }
  return { size, sha256: hash.digest('hex') };
}

/** Checks the received data folders against what the copy says they are. */
export function checkCopyData(path: string, want: { size: number; sha256: string }): void {
  const got = sha256OfFile(path);
  if (got.size !== want.size || got.sha256 !== want.sha256) {
    throw new Error('The copy’s files arrived damaged.');
  }
}

/**
 * Puts the data folders of the instances taken back (`ids`) in place from the received ustar: each file under
 * `<data>/<id>/`, created new (never through a link), folders 0700 and files 0600. Files of other instances are left out.
 */
export function unpackCopyData(store: HouseStore, path: string, ids: ReadonlySet<string>): number {
  const root = store.instanceDataRoot();
  for (const id of ids) store.removeInstanceDataDir(id);
  const reader = new TarReader();
  const fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  let out: number | null = null;
  let written = 0;
  const closeOut = () => {
    if (out === null) return;
    fsyncSync(out);
    closeSync(out);
    out = null;
  };
  try {
    const buf = Buffer.allocUnsafe(PIECE_BYTES);
    for (
      let n = readSync(fd, buf, 0, PIECE_BYTES, null);
      n > 0;
      n = readSync(fd, buf, 0, PIECE_BYTES, null)
    ) {
      for (const ev of reader.push(buf.subarray(0, n))) {
        if (ev.type === 'entry') {
          const [id, ...rest] = ev.entry.name.split('/');
          if (!id || !ids.has(id) || rest.length === 0) continue;
          const dir = join(root, id, ...rest.slice(0, -1));
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          out = openSync(
            join(dir, rest[rest.length - 1] as string),
            fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
            0o600,
          );
          written++;
        } else if (ev.type === 'data') {
          if (out !== null) {
            let at = 0;
            while (at < ev.data.length) at += writeSync(out, ev.data, at, ev.data.length - at);
          }
        } else if (ev.type === 'end') {
          closeOut();
        }
      }
    }
    reader.finish();
  } finally {
    closeOut();
    closeSync(fd);
  }
  return written;
}

export interface CopyIntegrationInfo {
  /** Whether this service has the integration. */
  known: boolean;
  /** Whether the integration keeps one instance per box. */
  single: boolean;
  /** The newest config version this service's integration reads. */
  configVersion: number;
}

export interface CopyPlan {
  outcomes: { id: string; outcome: HouseServiceCopyOutcome }[];
  /** The instances to add, in the copy's order. */
  add: HouseServiceCopyInstance[];
  /** The service's own parts to take back: scopes this service has nothing in yet. */
  scopes: Map<string, { key: string; value: string }[]>;
}

/**
 * Decides what becomes of each instance of a copy, writing nothing: one this service has (same id) stays its own
 * (`here`); one whose device or single slot another instance here has is `taken`; one of an integration this service
 * lacks, or whose config is newer than its integration reads, is `unknown`; the rest are `added`. The service's own
 * parts come back only for scopes this service has nothing in (an Apple Home bridge set up here keeps its pairing).
 */
export function planCopy(
  store: HouseStore,
  copy: HouseServiceCopy,
  integration: (id: string) => CopyIntegrationInfo,
): CopyPlan {
  const outcomes: CopyPlan['outcomes'] = [];
  const add: HouseServiceCopyInstance[] = [];
  const here = store.listInstances();
  const singles = new Set<string>(here.map((s) => s.integration));
  const keys = new Set<string>(here.map((s) => `${s.integration}\u0000${s.uniqueKey}`));
  for (const inst of copy.instances) {
    const info = integration(inst.integration);
    const key = `${inst.integration}\u0000${inst.uniqueKey}`;
    let outcome: HouseServiceCopyOutcome;
    if (store.getInstance(inst.id)) outcome = 'here';
    else if (!info.known || inst.configVersion > info.configVersion) outcome = 'unknown';
    else if (keys.has(key) || (info.single && singles.has(inst.integration))) outcome = 'taken';
    else outcome = 'added';
    outcomes.push({ id: inst.id, outcome });
    if (outcome !== 'added') continue;
    add.push(inst);
    keys.add(key);
    singles.add(inst.integration);
  }
  const scopes = new Map<string, { key: string; value: string }[]>();
  const kept = new Set<string>();
  for (const k of copy.service) {
    if (kept.has(k.scope)) continue;
    if (!scopes.has(k.scope) && store.serviceStore(k.scope).keys().length > 0) {
      kept.add(k.scope);
      continue;
    }
    const list = scopes.get(k.scope) ?? [];
    list.push({ key: k.key, value: k.value });
    scopes.set(k.scope, list);
  }
  return { outcomes, add, scopes };
}

/** Writes a plan's instances (sealed under this store's key) and the service's own parts; returns what it added. */
export function applyCopy(store: HouseStore, plan: CopyPlan): StoredInstance[] {
  const added: StoredInstance[] = [];
  for (const inst of plan.add) {
    added.push(
      store.takeInstance({
        id: inst.id,
        integration: inst.integration,
        configVersion: inst.configVersion,
        config: inst.config,
        title: inst.title,
        uniqueKey: inst.uniqueKey,
        enabled: inst.enabled,
        keys: inst.keys,
        devices: inst.devices,
      }),
    );
  }
  for (const [scope, keys] of plan.scopes) {
    const kv = store.serviceStore(scope);
    for (const k of keys) kv.set(k.key, k.value);
  }
  return added;
}
