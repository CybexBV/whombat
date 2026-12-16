/**
 * Bring in from Home Assistant's folder through the person's own Whombat (Home API 2.19, session minor 138;
 * docs/decisions/home.md HOM-275). A Whombat whose Vault holds an SSH server at a Home Assistant's address says so on
 * `ha.candidates` (`files`); the app has it read the folder (a zip of only what Bring in opens) and hands the zip to the
 * Home box's `import.preview` from `{kind: 'zip'}`. Besides what the Home box's own connection reads, the folder holds
 * each person's own start dashboard and the gates and doors set up in YAML. The Whombat and the Home box never talk to
 * each other. From Home API 2.22 the Home box reads its own connection to the same Home Assistant beside the zip
 * (`combineLive`), so one Bring in has both; only for the exact Home Assistant the Home box reads. Pure and shared by
 * the web and the phone.
 */
import type { HaCandidates, HaFilesProblem } from '@whombat/home-api/v2';
import { homeSetupWords } from '../homeBox/setup';
import { HomeBoxV2Error, HomeHaFolderError, type HomeHaFolderProblem } from '../homeBox/v2/whombat';
import { homeAppError, homeAppErrorText } from './api';
import { homeMoveInWords } from './moveIn';
import { fillWords } from './words';

/** One Home Assistant whose folder a Whombat of the person's reads, or would read once it can. */
export interface HomeFolderChoice {
  /** `<device> <connection>`, one per Home Assistant on each Whombat. */
  key: string;
  device: string;
  connection: string;
  /** The Whombat's name and the SSH server's name in its Vault. */
  whombat: string;
  server: string;
  ready: boolean;
  /** `Cabin’s folder, through Home`: the Home Assistant's name, and the Whombat's. */
  title: string;
  /** What it brings in and how; or why it can't now. */
  line: string;
  /** Home Assistant's id as the Whombat reads it, and its address. */
  ha: string | null;
  url: string;
  /**
   * From 2.22: the Home box reads its own connection to this very Home Assistant beside the folder, in one preview
   * (`combineLive`). False for another Home Assistant, a Home box below 2.22 or one without a working connection.
   */
  combines: boolean;
}

/**
 * The Home box's own connection, for a preview of both sources (2.22): Home Assistant's id as the move names it
 * (`Migration.homeAssistant.ha`) and its address; absent where the Home box can't combine (below 2.22, or no working
 * connection).
 */
export interface HomeFolderBox {
  url: string;
  ha: string | null;
}

/** A Whombat's answer as `useHomeHaCandidates` holds it, and whether the app can have it read a folder. */
export interface HomeFolderAnswer {
  device: string;
  name: string;
  answer: HaCandidates | null;
  reads: boolean;
}

const hostOf = (url: string | null | undefined): string | null => {
  if (!url) return null;
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
};

const originOf = (url: string | null | undefined): string | null => {
  if (!url) return null;
  try {
    const endpoint = new URL(url);
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password)
      return null;
    return endpoint.origin.toLowerCase();
  } catch {
    return null;
  }
};

/**
 * Whether a Whombat's Home Assistant is exactly the one the Home box reads: the same Home Assistant id where both know
 * it, else the same scheme, host and port. A guess by host alone isn't enough to read the two as one.
 */
export function homeFolderSameHa(
  candidate: { ha: string | null; url: string },
  box: HomeFolderBox | null | undefined,
): boolean {
  if (!box) return false;
  if (candidate.ha && box.ha) return candidate.ha === box.ha;
  const a = originOf(candidate.url);
  return a !== null && a === originOf(box.url);
}

/**
 * The folder choices Bring in offers: every Home Assistant a Whombat of the person's reads over SSH, those that can be
 * read now first, the one the Home box reads itself (`boxHa`, its address) before others. A Home Assistant two
 * Whombats read is offered once, through the first that can.
 */
export function homeBringInFolderChoices(
  answers: readonly HomeFolderAnswer[],
  boxHa: string | null,
  locale?: string | null,
  /** The Home box's own connection where it combines both sources (2.22); null or absent where it can't. */
  combine?: HomeFolderBox | null,
): HomeFolderChoice[] {
  const w = homeSetupWords(locale).bringIn;
  const box = hostOf(boxHa);
  const rows: (HomeFolderChoice & { once: string; same: boolean })[] = [];
  for (const a of answers) {
    if (!a.reads || !a.answer) continue;
    for (const c of a.answer.candidates) {
      const files = c.files;
      if (!files) continue;
      const vars = { whombat: a.name, server: files.server, name: c.name };
      rows.push({
        key: `${a.device} ${c.connection}`,
        device: a.device,
        connection: c.connection,
        whombat: a.name,
        server: files.server,
        ready: files.state === 'ready',
        title: fillWords(w.fromFolder, vars),
        line:
          files.state === 'ready'
            ? fillWords(w.fromFolderLine, vars)
            : fillWords(w.folderCant[files.problem as HaFilesProblem] ?? w.folderCant.failed, vars),
        ha: c.ha,
        url: c.url,
        combines: homeFolderSameHa({ ha: c.ha, url: c.url }, combine),
        once: c.ha ?? hostOf(c.url) ?? c.url,
        same: box !== null && hostOf(c.url) === box,
      });
    }
  }
  rows.sort((a, b) => Number(b.ready) - Number(a.ready) || Number(b.same) - Number(a.same));
  const seen = new Set<string>();
  const out: HomeFolderChoice[] = [];
  for (const { once, same: _same, ...row } of rows) {
    if (seen.has(once)) continue;
    seen.add(once);
    out.push(row);
  }
  return out;
}

/**
 * After a preview of both sources failed, the read that can still go: the Home box's connection alone when the folder
 * cannot be read or verified, the folder alone when the Home box can't read
 * Home Assistant now (`home_assistant`). Null for anything else, which Read again tries as it was.
 */
export function homeFolderCombinedRetry(error: unknown): 'live' | 'files' | null {
  const e = homeAppError(error);
  if (
    error instanceof HomeHaFolderError ||
    (e?.code === 'import_source' && e.source === 'zip') ||
    e?.code === 'too_big'
  )
    return 'live';
  if (e?.code === 'home_assistant') return 'files';
  return null;
}

/** What the page says with that retry, and its button. */
export function homeFolderCombinedRetryText(
  retry: 'live' | 'files',
  locale?: string | null,
): { line: string; button: string } {
  const w = homeMoveInWords(locale).sources;
  return retry === 'live'
    ? { line: w.mismatch, button: w.liveOnly }
    : { line: w.noConnection, button: w.filesOnly };
}

/** Where reading the folder is: the Whombat reading it, the app handing it to the Home box, the Home box reading it. */
export type HomeFolderStage =
  | { step: 'reading' }
  | { step: 'sending'; sent: number }
  | { step: 'previewing' };

/** What the button says while it goes. */
export function homeFolderStageText(stage: HomeFolderStage, whombat: string, locale?: string | null): string {
  const w = homeSetupWords(locale).bringIn;
  if (stage.step === 'reading') return fillWords(w.folderReading, { whombat });
  if (stage.step === 'sending')
    return fillWords(w.folderSending, {
      percent: String(Math.round(Math.min(1, Math.max(0, stage.sent)) * 100)),
    });
  return w.reading;
}

/** Why reading the folder didn't work: the Whombat's reason, or the Home box's (its refusal of the zip in these words). */
export function homeFolderProblemText(
  error: unknown,
  choice: Pick<HomeFolderChoice, 'whombat' | 'server'>,
  locale?: string | null,
): string {
  const w = homeSetupWords(locale).bringIn;
  const vars = { whombat: choice.whombat, server: choice.server };
  if (error instanceof HomeHaFolderError)
    return fillWords(
      (w.folderCant as Record<HomeHaFolderProblem, string>)[error.problem] ?? w.folderCant.failed,
      vars,
    );
  if (error instanceof HomeBoxV2Error) {
    const e = error.error;
    if (e.code === 'too_big' || (e.code === 'import_source' && e.problem === 'too_big'))
      return fillWords(w.folderCant.too_big, vars);
    if (e.code === 'import_source' && e.problem === 'no_config')
      return fillWords(w.folderCant.no_folder, vars);
    if (e.code === 'import_source') return fillWords(w.folderBoxUnreadable, vars);
  }
  return homeAppErrorText(error, { locale: locale ?? null });
}
