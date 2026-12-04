// Pure Node POSIX ustar tar writer for `<stateDir>/data/<instanceId>/...` backup exports.
// Requires no external `tar` binary (`whombat-house.service` ships only `coreutils` on PATH).
// Archives only regular files and directories (never follows symlinks or writes special nodes).
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';

const TAR_BLOCK_SIZE = 512;
const COPY_CHUNK_BYTES = 64 * 1024;
const MAX_USTAR_FILE_BYTES = 8 * 1024 * 1024 * 1024 - 1; // 8 GiB - 1 (11 octal digits)
const ZERO_BLOCK = Buffer.alloc(TAR_BLOCK_SIZE);

interface TarEntry {
  /** Relative POSIX path inside the archive (e.g. `hin_abc/sub/db.sqlite`, dirs end with `/`). */
  archivePath: string;
  /** Absolute filesystem path. */
  fsPath: string;
  kind: 'dir' | 'file';
  mode: number;
  size: number;
  mtimeSec: number;
}

function writeOctal(buf: Buffer, offset: number, length: number, value: number): void {
  const digits = length - 1;
  const clamped = Math.max(0, Math.floor(value));
  const oct = clamped.toString(8);
  if (oct.length > digits) {
    throw new Error(`Value ${value} exceeds POSIX tar octal field width (${digits}).`);
  }
  buf.write(oct.padStart(digits, '0'), offset, digits, 'ascii');
  buf[offset + digits] = 0;
}

function splitUstarPath(archivePath: string): { name: string; prefix: string } {
  const bytes = Buffer.from(archivePath, 'utf8');
  if (bytes.length <= 100) {
    return { name: archivePath, prefix: '' };
  }
  // POSIX ustar splits on a `/` boundary with prefix <= 155 bytes and name <= 100 bytes.
  for (let i = archivePath.length - 1; i > 0; i -= 1) {
    if (archivePath[i] !== '/') continue;
    const prefix = archivePath.slice(0, i);
    const name = archivePath.slice(i + 1);
    if (name.length === 0) continue;
    if (Buffer.byteLength(prefix, 'utf8') <= 155 && Buffer.byteLength(name, 'utf8') <= 100) {
      return { name, prefix };
    }
  }
  throw new Error(`Tar member path exceeds POSIX ustar limits: "${archivePath}".`);
}

function buildUstarHeader(entry: TarEntry): Buffer {
  if (entry.size > MAX_USTAR_FILE_BYTES) {
    throw new Error(`File too large for POSIX ustar archive: "${entry.archivePath}" (${entry.size} bytes).`);
  }
  const { name, prefix } = splitUstarPath(entry.archivePath);
  const header = Buffer.alloc(TAR_BLOCK_SIZE);

  header.write(name, 0, 100, 'utf8');
  writeOctal(header, 100, 8, entry.mode);
  writeOctal(header, 108, 8, 0); // uid (restored with --no-same-owner)
  writeOctal(header, 116, 8, 0); // gid
  writeOctal(header, 124, 12, entry.kind === 'file' ? entry.size : 0);
  writeOctal(header, 136, 12, entry.mtimeSec);
  header.fill(0x20, 148, 156); // checksum placeholder: 8 spaces
  header[156] = entry.kind === 'dir' ? 0x35 : 0x30; // '5' dir, '0' regular file
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  writeOctal(header, 329, 8, 0); // devmajor
  writeOctal(header, 337, 8, 0); // devminor
  if (prefix) {
    header.write(prefix, 345, 155, 'utf8');
  }

  let checksum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    checksum += header[i] as number;
  }
  const chkStr = checksum.toString(8).padStart(6, '0');
  header.write(chkStr, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function collectEntries(
  rootDir: string,
  instanceIds: readonly string[],
): {
  entries: TarEntry[];
  fileCount: number;
} {
  const entries: TarEntry[] = [];
  let fileCount = 0;

  const walk = (absDir: string, relDir: string) => {
    const names = readdirSync(absDir).sort(compareAscii);
    for (const name of names) {
      if (name === '.' || name === '..' || name.includes('/') || name.includes('\0')) continue;
      const absPath = join(absDir, name);
      const relPath = `${relDir}/${name}`;
      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(absPath);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      const mtimeSec = Math.max(0, Math.floor(st.mtimeMs / 1000));
      if (st.isDirectory()) {
        entries.push({
          archivePath: `${relPath}/`,
          fsPath: absPath,
          kind: 'dir',
          mode: (st.mode & 0o777) | 0o700,
          size: 0,
          mtimeSec,
        });
        walk(absPath, relPath);
      } else if (st.isFile()) {
        entries.push({
          archivePath: relPath,
          fsPath: absPath,
          kind: 'file',
          mode: (st.mode & 0o777) | 0o600,
          size: st.size,
          mtimeSec,
        });
        fileCount += 1;
      }
    }
  };

  for (const id of [...instanceIds].sort(compareAscii)) {
    if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) continue;
    const absTop = join(rootDir, id);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(absTop);
    } catch {
      continue;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) continue;
    const beforeFiles = fileCount;
    const topStartIdx = entries.length;
    entries.push({
      archivePath: `${id}/`,
      fsPath: absTop,
      kind: 'dir',
      mode: (st.mode & 0o777) | 0o700,
      size: 0,
      mtimeSec: Math.max(0, Math.floor(st.mtimeMs / 1000)),
    });
    walk(absTop, id);
    // Drop an empty top-level instance folder if it contains no regular files.
    if (fileCount === beforeFiles) {
      entries.length = topStartIdx;
    }
  }

  return { entries, fileCount };
}

function writeAll(fd: number, buf: Buffer, hash: ReturnType<typeof createHash>): void {
  hash.update(buf);
  let offset = 0;
  while (offset < buf.length) {
    const n = writeSync(fd, buf, offset, buf.length - offset);
    if (n <= 0) throw new Error('Short write while writing tar archive.');
    offset += n;
  }
}

/**
 * Writes a deterministic POSIX ustar archive of `<rootDir>/<instanceId>/...` (regular files and directories
 * only) to `outPath`, fsyncs it, and returns `{ fileCount, sha256 }`. Returns `null` without creating `outPath`
 * when no listed instance has any regular files.
 */
export function writeInstanceDataTar(
  outPath: string,
  rootDir: string,
  instanceIds: readonly string[],
  fileMode = 0o640,
): { fileCount: number; sha256: string } | null {
  const { entries, fileCount } = collectEntries(rootDir, instanceIds);
  if (fileCount === 0) return null;

  const hash = createHash('sha256');
  const outFd = openSync(
    outPath,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW,
    fileMode,
  );
  const copyBuf = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
  let ok = false;
  try {
    for (const entry of entries) {
      if (entry.kind === 'dir') {
        writeAll(outFd, buildUstarHeader(entry), hash);
        continue;
      }

      // Open without following symlinks and verify size from the open fd so header and payload always match.
      const inFd = openSync(entry.fsPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
      try {
        const chunks: Buffer[] = [];
        let total = 0;
        while (true) {
          const n = readSync(inFd, copyBuf, 0, copyBuf.length, null);
          if (n === 0) break;
          chunks.push(Buffer.from(copyBuf.subarray(0, n)));
          total += n;
        }
        writeAll(outFd, buildUstarHeader({ ...entry, size: total }), hash);
        for (const chunk of chunks) {
          writeAll(outFd, chunk, hash);
        }
        const rem = total % TAR_BLOCK_SIZE;
        if (rem !== 0) {
          writeAll(outFd, ZERO_BLOCK.subarray(0, TAR_BLOCK_SIZE - rem), hash);
        }
      } finally {
        closeSync(inFd);
      }
    }

    // Standard POSIX tar end-of-archive marker: two 512-byte zero blocks.
    writeAll(outFd, ZERO_BLOCK, hash);
    writeAll(outFd, ZERO_BLOCK, hash);
    fsyncSync(outFd);
    ok = true;
  } finally {
    closeSync(outFd);
    if (!ok) {
      rmSync(outPath, { force: true });
    }
  }
  chmodSync(outPath, fileMode);
  return { fileCount, sha256: hash.digest('hex') };
}
