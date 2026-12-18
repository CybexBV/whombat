/**
 * Bring in with a zip of Home Assistant's configuration folder that the person chooses on their own device, for a
 * home without a Whombat that reads the folder (docs/decisions/product-apps.md). The app sends the zip only to the Home
 * box it has a session with, in that session, after `import.preview` from `{kind: 'zip', combineLive: true}`: the Home
 * box reads its own connection beside it, makes one preview of both (Home API 2.22) and refuses a folder from another
 * Home Assistant. Choosing a file only shows what would come in; Bring in stays the person's own press. Nothing of the
 * file is kept on the device beyond the page, and nothing goes through a Whombat or a link. Pure and shared by the web
 * and the phone.
 */
import { formatBytes } from '@whombat/core/text';
import {
  HOME_IMPORT_ZIP_MAX_BYTES,
  HOME_MOVE_IN_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type ImportPreview,
} from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_MOVE_FILE_WORDS } from '../i18n/messages/homeMoveFile';
import { homeAppError } from './api';
import { homeMoveFill } from './homeMove';
import type { HomeFolderStage } from './homeMoveFolder';

/** The file part's words in the page's language, read when shown. */
export const homeMoveFileWords = (locale?: string | null) => clientTree(locale, HOME_MOVE_FILE_WORDS);

/**
 * The largest zip the app sends. The configuration Bring in opens is small; a zip as big as this holds Home
 * Assistant's database too. A device reads it whole, and the Home box's session must carry it in its sending window.
 */
export const HOME_MOVE_FILE_MAX_BYTES = Math.min(64_000_000, HOME_IMPORT_ZIP_MAX_BYTES);

/** A zip's smallest size: its end record alone. */
const ZIP_MIN_BYTES = 22;

/** Why a chosen file wasn't read with Home Assistant. */
export type HomeMoveFileProblem =
  | 'too_big'
  | 'not_zip'
  | 'no_config'
  | 'unreadable'
  | 'other_home'
  | 'not_connected'
  | 'not_allowed'
  | 'failed';

/** A file the app turned away before sending it, or a preview that didn't come back with both sources. */
export class HomeMoveFileError extends Error {
  readonly problem: HomeMoveFileProblem;
  constructor(problem: HomeMoveFileProblem) {
    super(`Bring in file: ${problem}`);
    this.name = 'HomeMoveFileError';
    this.problem = problem;
  }
}

/** A file the person chose: its name as the device shows it, its size where the device knows it, and a bounded read. */
export interface HomeMoveFileSource {
  name: string;
  size: number | null;
  /** At most `limit` bytes from its start. */
  read(limit: number): Promise<Uint8Array>;
}

/** A zip read from the device, held while the page is open so a read too old is read again with it. */
export interface HomeMoveFile {
  name: string;
  bytes: Uint8Array;
}

/**
 * Whether Bring in offers a file: an owner or admin, a Home box that reads a zip beside its own connection (2.22), a
 * session that carries bytes, and a preview to add it to that doesn't have the folder already (a Whombat read it).
 */
export function homeMoveFileShown(input: {
  api: HomeApiVersion | null | undefined;
  role: HomeRole | null | undefined;
  bytes: boolean;
  preview: Pick<ImportPreview, 'sources'> | null;
  /** A file of the person's is in the preview now. */
  held: boolean;
}): boolean {
  const { api, role, bytes, preview, held } = input;
  if (api?.major !== 2 || api.minor < HOME_MOVE_IN_MINOR) return false;
  if (role !== 'owner' && role !== 'admin') return false;
  if (!bytes || !preview) return false;
  return held || !preview.sources?.files;
}

const PK = 0x50;
const K = 0x4b;

/**
 * Whether a file can go before or after its bytes are read: too big where its size is known, or not a zip by its
 * first bytes (a local file header, or the end record of an empty zip).
 */
export function homeMoveFileCheck(file: {
  size?: number | null;
  head?: Uint8Array | null;
}): 'too_big' | 'not_zip' | null {
  const { size, head } = file;
  if (typeof size === 'number' && size > HOME_MOVE_FILE_MAX_BYTES) return 'too_big';
  if (typeof size === 'number' && size < ZIP_MIN_BYTES) return 'not_zip';
  if (head) {
    if (head.length < 4 || head[0] !== PK || head[1] !== K) return 'not_zip';
    const local = head[2] === 0x03 && head[3] === 0x04;
    const empty = head[2] === 0x05 && head[3] === 0x06;
    if (!local && !empty) return 'not_zip';
  }
  return null;
}

/** Reads a chosen file within the bound, and turns away one too big or not a zip, before anything is sent. */
export async function homeMoveFileRead(source: HomeMoveFileSource): Promise<HomeMoveFile> {
  const early = homeMoveFileCheck({ size: source.size });
  if (early) throw new HomeMoveFileError(early);
  // A device can leave the size out: the read itself stops one byte past the bound.
  const bytes = await source.read(HOME_MOVE_FILE_MAX_BYTES + 1);
  const late = homeMoveFileCheck({ size: bytes.byteLength, head: bytes.subarray(0, 4) });
  if (late) throw new HomeMoveFileError(late);
  return { name: homeMoveFileName(source.name), bytes };
}

/** The file's own name, without a folder, as short as a line holds. */
export function homeMoveFileName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').trim() || 'zip';
  return base.length > 60 ? `${base.slice(0, 28)}…${base.slice(-28)}` : base;
}

/** Why the Home box (or the app) didn't read the file, in the page's terms. */
export function homeMoveFileProblemOf(error: unknown): HomeMoveFileProblem {
  if (error instanceof HomeMoveFileError) return error.problem;
  const e = homeAppError(error);
  if (!e) return 'failed';
  if (e.code === 'import_source') {
    if (e.problem === 'not_found') return 'other_home';
    if (e.problem === 'no_config') return 'no_config';
    if (e.problem === 'too_big') return 'too_big';
    return 'unreadable';
  }
  if (e.code === 'too_big') return 'too_big';
  if (e.code === 'home_assistant') return 'not_connected';
  if (e.code === 'not_allowed') return 'not_allowed';
  return 'failed';
}

/** Where the file is: being opened on the device, sent to the Home box, read there; or how it came out. */
export type HomeMoveFileState =
  | { phase: 'idle' }
  | { phase: 'busy'; name: string; stage: HomeFolderStage }
  /** `held`: the file still in the preview from before, if any. */
  | { phase: 'failed'; problem: HomeMoveFileProblem; held: string | null }
  | { phase: 'read'; name: string };

/** What the file part of Bring in says. */
export interface HomeMoveFileView {
  /** The quiet line above the link, or what came of the file. */
  line: string;
  /** The link that opens the device's file chooser; null while a file goes. */
  choose: string | null;
  /** While a file goes: where it is. */
  busy: string | null;
  /** Why the last file didn't come in. */
  problem: string | null;
  /** Read again without the file, once one is in the preview. */
  leaveOut: string | null;
}

export function homeMoveFileView(state: HomeMoveFileState, locale?: string | null): HomeMoveFileView {
  const w = homeMoveFileWords(locale);
  const max = formatBytes(HOME_MOVE_FILE_MAX_BYTES, locale);
  if (state.phase === 'busy') {
    const name = state.name;
    const s = state.stage;
    const busy =
      s.step === 'reading'
        ? homeMoveFill(w.opening, { name })
        : s.step === 'sending'
          ? homeMoveFill(w.sending, { name, percent: `${Math.round(s.sent * 100)}%` })
          : homeMoveFill(w.previewing, { name });
    return { line: w.line, choose: null, busy, problem: null, leaveOut: null };
  }
  if (state.phase === 'read')
    return {
      line: homeMoveFill(w.read, { name: state.name }),
      choose: w.another,
      busy: null,
      problem: null,
      leaveOut: w.leaveOut,
    };
  if (state.phase === 'failed')
    return {
      line: state.held ? homeMoveFill(w.read, { name: state.held }) : w.line,
      choose: w.another,
      busy: null,
      problem: homeMoveFill(w.problems[state.problem], { max }),
      leaveOut: state.held ? w.leaveOut : null,
    };
  return { line: w.line, choose: w.choose, busy: null, problem: null, leaveOut: null };
}
