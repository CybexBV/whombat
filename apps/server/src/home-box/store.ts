/**
 * Per-Home-box link file persistence for Home API 2 (docs/decisions/home.md).
 *
 * Whombat stores nothing about Home in Postgres, its backups or reserved names: each linked Home box lives in its own
 * mode-0600 JSON file under `$WHOMBAT_HOME/home-links/<box>.json` (`HomeLinkFile`), holding where the Home box is,
 * whose link it is on both sides, and what the Home box last said — and nothing secret (Whombat links under its own
 * content key). Unlinking, or the Home box saying `unlinked`, deletes the file so nothing remains behind.
 *
 * On startup at Home API 2, any legacy 1.x `home-box-pairing.json` file is removed.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type BoxHandle,
  type Fingerprint,
  HOME_LINK_FILES_MAX,
  HOME_LINKS_DIR,
  HomeLinkFile,
  homeLinkFileName,
  type PeerIdString,
} from '@whombat/home-api/v2';
import { fingerprint } from '@whombat/secure-channel';

/** Legacy 1.x single pairing file name, removed when Whombat starts at Home API 2. */
export const HOME_BOX_PAIRING_FILENAME = 'home-box-pairing.json';

/** First 8 characters of a fingerprint without hyphens, lowercase (matches mDNS `box=`). */
export function boxHandleFromFingerprint(fp: Fingerprint): BoxHandle {
  return fp.replace(/-/g, '').slice(0, 8).toLowerCase();
}

/** Folder under `whombatHome` holding one file per linked Home box (`home-links/`). */
export function homeLinksDir(whombatHome: string): string {
  return join(whombatHome, HOME_LINKS_DIR);
}

/** Path to one linked Home box's file (`<dir>/<box>.json`). */
export function homeLinkFilePath(dir: string, box: PeerIdString): string {
  return join(dir, homeLinkFileName(box));
}

/** Reads and validates one `HomeLinkFile`, checking its fingerprint against `box`, or returns `null` if absent. */
export function loadHomeLinkFile(filePath: string): HomeLinkFile | null {
  if (!existsSync(filePath)) return null;
  const raw = readFileSync(filePath, 'utf8');
  const file = HomeLinkFile.parse(JSON.parse(raw));
  const derived = fingerprint(file.box);
  if (derived !== file.fingerprint) {
    throw new Error(`Stored link file fingerprint does not match ${file.box}`);
  }
  return file;
}

/**
 * Reads all valid `HomeLinkFile`s in `dir` (up to `HOME_LINK_FILES_MAX`). Returns an empty array without creating
 * `dir` when it does not exist yet. Invalid files or filename/box mismatches are skipped and reported to `onInvalid`.
 */
export function loadAllHomeLinkFiles(
  dir: string,
  onInvalid?: (fileName: string, err: unknown) => void,
): HomeLinkFile[] {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir)
    .filter((name) => name.endsWith('.json') && !name.includes('.tmp.'))
    .sort();
  const out: HomeLinkFile[] = [];
  for (const name of entries) {
    if (out.length >= HOME_LINK_FILES_MAX) break;
    try {
      const file = loadHomeLinkFile(join(dir, name));
      if (!file) continue;
      if (homeLinkFileName(file.box) !== name) {
        throw new Error(`Link file name ${name} does not match box ${file.box}`);
      }
      out.push(file);
    } catch (err) {
      onInvalid?.(name, err);
    }
  }
  return out;
}

/** Writes one `HomeLinkFile` atomically with mode 0600, checking `box` against `fingerprint`. */
export function saveHomeLinkFile(dir: string, file: HomeLinkFile): HomeLinkFile {
  const validated = HomeLinkFile.parse(file);
  const derived = fingerprint(validated.box);
  if (derived !== validated.fingerprint) {
    throw new Error('HomeLinkFile fingerprint does not match box');
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = homeLinkFilePath(dir, validated.box);
  const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(validated, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, target);
  return validated;
}

/** Deletes one Home box's link file cleanly so unlinking leaves nothing behind. */
export function deleteHomeLinkFile(dir: string, box: PeerIdString): void {
  rmSync(homeLinkFilePath(dir, box), { force: true });
}

/** Removes the legacy 1.x pairing file (`home-box-pairing.json`) if present. */
export function deleteLegacyHomeBoxPairing(whombatHome: string): void {
  rmSync(join(whombatHome, HOME_BOX_PAIRING_FILENAME), { force: true });
}
