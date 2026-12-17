/**
 * A question about the move from Home Assistant for the person's private Chat (Home API 2.22, `migration.status`).
 * Like every Home question it carries known quantities only: the Home box's counts and its own fixed reason codes, in
 * words. A row's name, room, key, ids, Home Assistant's names, dashboard titles and notes stay in the app's picker and
 * review. The assistant explains and suggests; it never gets a way to call Home or Home Assistant.
 *
 * Built from the Home box's own records of the move: nothing here reads Home Assistant.
 */
import type {
  DashboardMadeBy,
  DashboardNotCopiedWhy,
  DashboardPage,
  DashboardSectionKind,
  HomeApiVersion,
  MigrationStatus,
  MoveInBlocker,
  MoveInKey,
  MoveInRow,
  MoveInState,
} from '@whombat/home-api/v2';
import { dashboardRefs, HOME_MOVE_IN_MINOR } from '@whombat/home-api/v2';
import { formatHomeKind, formatHomeReading } from '../homeBox/format';
import type { HomeAppSession } from '../homeBox/v2/session';
import { homeDashboardWords } from './dashboards';
import { checkHomeQuestion, homeMayAsk, homeQuestionWords, safeHomeQuestion } from './homeSnapshot';
import { fillWords } from './words';

export const moveQuestionWords = (locale?: string | null) => homeQuestionWords(locale).move;

/** Whether the Home box says where the move stands: Home API 2 from the minor that brought `migration.status`. */
export function moveAskSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_MOVE_IN_MINOR;
}
/** Whether this person may ask about the move: owners and admins, on a Home box that says where it stands. */
export function moveAskShown(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  role: Parameters<typeof homeMayAsk>[0],
): boolean {
  return moveAskSpoken(api) && homeMayAsk(role);
}

/** What the person asks about: what still needs Home Assistant, one thing that isn't Home's own, or a dashboard. */
export type MoveTopic = 'needs' | 'gap' | 'dashboard';
export const MOVE_TOPICS: readonly MoveTopic[] = ['needs', 'gap', 'dashboard'];

/** Where the question starts: a row's key preselects the thing (a row's own “Ask” button). */
export type MoveAskStart = { kind: 'needs' } | { kind: 'gap'; key?: MoveInKey } | { kind: 'dashboard' };

/**
 * A dashboard Home made from the old one, for “Make this dashboard more familiar”: only its shape is counted, never
 * its names, titles or notes. `missing`: how many references the dashboard answer listed as gone; `notCopied`: what
 * Bring in couldn't copy, by reason only (its `what` names Home Assistant's cards and entities and never goes).
 */
export interface MoveLayout {
  pages: readonly DashboardPage[];
  madeBy: DashboardMadeBy;
  missing?: number;
  notCopied?: readonly { why: DashboardNotCopiedWhy }[];
}

/** The things that aren't Home's own: those that need a look first, then those shown only, then those through it. */
const GAP_STATES: readonly MoveInState[] = ['attention', 'read_only', 'connected'];
/** The most rows of one state the picker lists (two pages). */
export const MOVE_GAP_ROWS_MAX = 100;

/** The Home box's totals and readiness, once, as it worked them out now. */
export async function moveStatusRead(session: HomeAppSession): Promise<MigrationStatus> {
  return session.call('migration.status', { limit: 1 });
}

/** Rows that aren't Home's own, in the order the picker shows them; read only while the person picks one. */
export async function moveGapRows(session: HomeAppSession, selected?: MoveInKey): Promise<MoveInRow[]> {
  // A row's Ask button may be on the last page of a large home. Never substitute a different thing.
  if (selected) {
    const { rows } = await session.call('migration.status', { key: selected, limit: 1 });
    const row = rows[0];
    return row?.key === selected && GAP_STATES.includes(row.state) ? [row] : [];
  }
  const rows: MoveInRow[] = [];
  const seen = new Set<string>();
  for (const state of GAP_STATES) {
    let after: string | undefined;
    let count = 0;
    const cursors = new Set<string>();
    do {
      const previous = count;
      const limit = Math.min(50, MOVE_GAP_ROWS_MAX - count);
      const page = await session.call('migration.status', { state, limit, ...(after ? { after } : {}) });
      checkHomeQuestion(page.rows.length <= limit);
      for (const row of page.rows) {
        checkHomeQuestion(row.state === state);
        if (seen.has(row.key)) continue;
        seen.add(row.key);
        rows.push(row);
        count++;
      }
      after = page.next ?? undefined;
      if (after) {
        checkHomeQuestion(count > previous && !cursors.has(after));
        cursors.add(after);
      }
    } while (after && count < MOVE_GAP_ROWS_MAX);
  }
  return rows;
}

/** The picker's line for a row: its own name and room, shown only on this device. */
export function moveRowChoice(row: MoveInRow, locale?: string | null) {
  const w = moveQuestionWords(locale).facts;
  return {
    id: row.key,
    name: [row.room?.name, row.name, w.states[row.state]].filter(Boolean).join(' · '),
  };
}

const counts = (n: number) => String(n);

/** The whole house in counts and the Home box's own words for what still stands in the way. */
export function moveStatusFacts(status: MigrationStatus, locale?: string | null): string {
  const w = moveQuestionWords(locale).facts;
  const { totals, readiness, compatibility, broughtIn } = status;
  const blockers = readiness.blockers.map(({ blocker, count }: { blocker: MoveInBlocker; count: number }) =>
    fillWords(w.blockers[blocker], { n: counts(count) }),
  );
  const compat = compatibility.enabled
    ? compatibility.available
      ? w.compatibilityState.on
      : w.compatibilityState[compatibility.why ?? 'unreachable']
    : w.compatibilityState.off;
  return [
    broughtIn
      ? broughtIn.live && broughtIn.files
        ? w.brought.both
        : broughtIn.files
          ? w.brought.files
          : w.brought.live
      : w.brought.none,
    fillWords(w.things, {
      things: counts(totals.things),
      native: counts(totals.byState.native),
      connected: counts(totals.byState.connected),
      read_only: counts(totals.byState.read_only),
      attention: counts(totals.byState.attention),
    }),
    fillWords(w.without, {
      keepsWorking: counts(totals.withoutHomeAssistant.keepsWorking),
      partly: counts(totals.withoutHomeAssistant.partly),
      stops: counts(totals.withoutHomeAssistant.stops),
    }),
    fillWords(w.routines, {
      total: counts(totals.routines.total),
      home: counts(totals.routines.home),
      homeAssistant: counts(totals.routines.homeAssistant),
      stay: counts(totals.routines.stay),
      toCheck: counts(totals.routines.toCheck),
    }),
    fillWords(w.review, {
      guesses: counts(totals.review.guesses),
      suggestions: counts(totals.review.suggestions),
    }),
    readiness.ready ? w.ready : [w.notReady, ...blockers].join(' · '),
    fillWords(w.compatibility, { state: compat }),
  ].join('\n');
}

/** A reading in plain figures, or nothing: free-form states and presence never go. */
function rowReading(row: MoveInRow, locale?: string | null): string | null {
  const reading = row.reading?.reading;
  if (reading?.kind === 'number') return `${reading.value} ${reading.unit}`;
  if (reading?.kind === 'on' || reading?.kind === 'open') return formatHomeReading(reading, locale);
  return null;
}
export function moveRowHasReading(row: MoveInRow): boolean {
  return rowReading(row) !== null;
}

/** One thing by its kind, where it stands and the Home box's reason codes: never its name, room, key or ids. */
export function moveRowFacts(row: MoveInRow, reading: boolean, locale?: string | null): string {
  const w = moveQuestionWords(locale).facts;
  const value = reading ? rowReading(row, locale) : null;
  return [
    fillWords(w.selected, {
      kind: row.kind ? formatHomeKind(row.kind, locale) : w.unknownKind,
      state: w.states[row.state],
    }),
    fillWords(w.why, { reasons: row.reasons.map((r) => w.reasons[r]).join(' · ') }),
    row.controls.length
      ? fillWords(w.controls, {
          list: row.controls
            .map((c) =>
              fillWords(w.control, {
                control: w.capability[c.control],
                via: w.via[c.via],
                now: c.now ? w.works.yes : w.works.no,
              }),
            )
            .join(' · '),
        })
      : w.noControls,
    fillWords(w.checked, {
      reading: w.compare[row.verification.reading],
      control: w.sent[row.verification.control],
    }),
    fillWords(w.withoutHa, { state: w.withoutStates[row.withoutHomeAssistant] }),
    fillWords(w.usedBy, {
      routines: counts(row.usedBy.routines),
      dashboards: counts(row.usedBy.dashboards),
      review: counts(row.review),
    }),
    ...(value ? [fillWords(w.now, { value })] : []),
  ].join('\n');
}

/** A dashboard's shape: how many pages, sections of each kind and items, what is gone and what wasn't copied. */
export function moveLayoutFacts(layout: MoveLayout, locale?: string | null): string {
  const w = moveQuestionWords(locale).facts;
  const kindNames = homeDashboardWords(locale).kinds;
  const byKind = new Map<DashboardSectionKind, number>();
  let sections = 0;
  for (const page of layout.pages)
    for (const section of page.sections) {
      sections++;
      byKind.set(section.kind, (byKind.get(section.kind) ?? 0) + 1);
    }
  const notCopied = new Map<DashboardNotCopiedWhy, number>();
  for (const part of layout.notCopied ?? []) notCopied.set(part.why, (notCopied.get(part.why) ?? 0) + 1);
  return [
    fillWords(w.layout, {
      madeBy: w.madeBy[layout.madeBy],
      pages: counts(layout.pages.length),
      sections: counts(sections),
      items: counts(dashboardRefs(layout.pages).items),
    }),
    ...(byKind.size
      ? [
          fillWords(w.sections, {
            list: [...byKind].map(([kind, n]) => `${kindNames[kind].name} ${n}`).join(' · '),
          }),
        ]
      : []),
    ...(layout.missing ? [fillWords(w.gone, { n: counts(layout.missing) })] : []),
    ...(notCopied.size
      ? [
          fillWords(w.notCopied, {
            list: [...notCopied]
              .map(([why, n]) => fillWords(w.notCopiedWhy[why], { n: counts(n) }))
              .join(' · '),
          }),
        ]
      : []),
  ].join('\n');
}

/** What the person reviewed and shares: their question, then the facts the topic needs. */
export interface MoveSnapshot {
  status: string;
  row?: string;
  layout?: string;
}

/** The message as it goes to private Chat, or null when the question or the facts don't fit. */
export function moveQuestionText(
  topic: MoveTopic,
  question: string,
  snapshot: MoveSnapshot,
  picture: boolean,
  locale?: string | null,
): string | null {
  if (!safeHomeQuestion(question)) return null;
  if (topic === 'gap' && !snapshot.row) return null;
  if (topic === 'dashboard' && !snapshot.layout) return null;
  const w = moveQuestionWords(locale);
  const facts = [
    snapshot.status,
    topic === 'gap' ? snapshot.row : null,
    topic === 'dashboard' ? snapshot.layout : null,
  ].filter(Boolean);
  return [question.trim(), w.advice, ...facts, ...(picture ? [w.follows] : [])].join('\n\n');
}

/* A screenshot of the old dashboard ------------------------------------------------------------------------------ */

/**
 * A picture the person chose, made again by the app before anything is shown or sent (so no camera or location
 * details ride along) and scaled to `MOVE_SCREENSHOT_MAX_EDGE`. `preview` is only for showing it here; the bytes go
 * through `read` and only after the person shares.
 */
export interface MoveScreenshot {
  type: string;
  size: number;
  width?: number;
  height?: number;
  preview: string;
  read: (offset: number, length: number) => Promise<Uint8Array>;
}
export const MOVE_SCREENSHOT_TYPES = ['image/jpeg', 'image/png'] as const;
/** Within what the assistant can look at as an image in one turn. */
export const MOVE_SCREENSHOT_MAX_BYTES = 3_500_000;
export const MOVE_SCREENSHOT_MAX_EDGE = 2048;
/** JPEG quality for a screenshot made again on the device: text stays readable, the file stays small. */
export const MOVE_SCREENSHOT_QUALITY = 0.85;

/** Why a screenshot can't go, or null. */
export function moveScreenshotProblem(shot: Pick<MoveScreenshot, 'type' | 'size'>): 'type' | 'big' | null {
  if (!(MOVE_SCREENSHOT_TYPES as readonly string[]).includes(shot.type)) return 'type';
  if (!(shot.size > 0) || shot.size > MOVE_SCREENSHOT_MAX_BYTES) return 'big';
  return null;
}

/** The name the upload gets: the person's own file name never goes. */
export function moveScreenshotName(shot: Pick<MoveScreenshot, 'type'>): string {
  return shot.type === 'image/png' ? 'old-dashboard.png' : 'old-dashboard.jpg';
}

/** A size that fits within the longest edge, keeping its shape. */
export function moveScreenshotFit(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, MOVE_SCREENSHOT_MAX_EDGE / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
