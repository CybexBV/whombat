/**
 * What a Home dashboard says needs someone, in at most three quiet rows at its top: that what it shows is old, that
 * control is paused, that someone waits to join, that devices don't respond or batteries are low. Nothing while all is
 * well. A broken device can wait for weeks, so the last two can be hidden on a person's own device until their number
 * goes up; only the numbers are kept, never a name.
 */
import type { PauseState } from '@whombat/home-api';
import type { HealthCounts } from '@whombat/home-api/v2';
import { homeAt, homePauseCardView } from '../homeBox/control';
import { type HomeViewOptions, homeSince } from '../homeBox/when';
import { dashNoticeWords } from '../i18n/messages/dashNotice';
import { fillWords, homeBoxAppWords } from './words';

export { dashNoticeWords };

export type DashNoticeId = 'stale' | 'paused' | 'joins' | 'devices' | 'batteries';

/** Where a row leads: Settings' control switch, People, Rooms with its Needs a look, or another try to read the home. */
export type DashNoticeWay = 'control' | 'people' | 'rooms' | 'retry';

/** The rows that can be hidden, with the number each was hidden at. */
export type DashNoticeHidden = Partial<Record<'devices' | 'batteries', number>>;

export interface DashNoticeRow {
  id: DashNoticeId;
  title: string;
  /** Small under it; null when the title says enough. */
  line: string | null;
  /** What pressing it does; null for a row that only tells (a pause the person can't end). */
  to: DashNoticeWay | null;
  /** What it says to a screen reader; another try is only an icon on screen, so its name is here too. */
  spoken: string;
  /** The name of its close button; null for a row that can't be hidden. */
  hide: string | null;
}

export interface DashNoticeInput {
  /** The page shows what was read earlier and nothing else on screen says so: why, and when it was read if known. */
  stale?: { why: string; at: string | number | null; retry: boolean } | null;
  pause: PauseState | null | undefined;
  /** The person's own name in the home, so a pause of their own says “You”. */
  me: string | null;
  /** They may end a pause. */
  mayResume: boolean;
  /** People waiting for the owner's yes; 0 for anyone else. */
  joins: number;
  /** The overview's device health; null when the Home box doesn't tell. */
  health: HealthLook | null | undefined;
  /** What this device keeps hidden; null while that isn't read yet, so a hidden row never flashes by. */
  hidden: DashNoticeHidden | null;
}

/** The two of the home's health counts a dashboard speaks of. */
type HealthLook = Pick<HealthCounts, 'notResponding' | 'batteryLow'>;

export const DASH_NOTICE_MAX = 3;

/** The rows a dashboard page starts with, the first that applies on top; empty while nothing needs anyone. */
export function dashNoticeRows(input: DashNoticeInput, o: HomeViewOptions = {}): DashNoticeRow[] {
  const w = dashNoticeWords(o.locale);
  const rows: Omit<DashNoticeRow, 'spoken'>[] = [];
  const { stale, pause, me, health, hidden } = input;
  if (stale)
    rows.push({
      id: 'stale',
      title: stale.why,
      line:
        stale.at === null
          ? w.older
          : fillWords(w.asOf, { when: homeSince(new Date(stale.at).toISOString(), o) }),
      to: stale.retry ? 'retry' : null,
      hide: null,
    });
  const paused = homePauseCardView(pause, { me, owner: input.mayResume }, o);
  if (paused) {
    const by = pause?.by ?? null;
    const said = !by ? w.paused.owner : by === me ? w.paused.you : w.paused.other;
    rows.push({
      id: 'paused',
      title: paused.title,
      line: pause?.since ? fillWords(said, { name: by ?? '', time: homeAt(pause.since, o) }) : null,
      to: paused.settings ? 'control' : null,
      hide: null,
    });
  }
  if (input.joins > 0)
    rows.push({ id: 'joins', title: w.joins(input.joins), line: null, to: 'people', hide: null });
  const broken = [
    ['devices', health?.notResponding ?? 0, w.devices],
    ['batteries', health?.batteryLow ?? 0, w.batteries],
  ] as const;
  for (const [id, count, words] of broken) {
    if (count === 0 || !hidden || count <= (hidden[id] ?? 0)) continue;
    const title = words(count);
    rows.push({ id, title, line: null, to: 'rooms', hide: fillWords(w.hide, { what: title }) });
  }
  return rows.slice(0, DASH_NOTICE_MAX).map((row) => ({
    ...row,
    spoken: [row.title, row.line, row.to === 'retry' ? homeBoxAppWords(o.locale).session.retry : null]
      .filter(Boolean)
      .join(', '),
  }));
}

/** What is kept after the person hides a row: the number it shows now. */
export function dashNoticeHide(
  hidden: DashNoticeHidden | null,
  id: DashNoticeId,
  health: HealthLook | null | undefined,
): DashNoticeHidden {
  if (id === 'devices') return { ...hidden, devices: health?.notResponding ?? 0 };
  if (id === 'batteries') return { ...hidden, batteries: health?.batteryLow ?? 0 };
  return { ...hidden };
}

/**
 * What stays hidden once the home says how its devices are now: a number that went down comes down with it, so the next
 * device that stops responding shows again. The same object while nothing changes.
 */
export function dashNoticeKept(hidden: DashNoticeHidden, health: HealthLook): DashNoticeHidden {
  const devices = Math.min(hidden.devices ?? 0, health.notResponding);
  const batteries = Math.min(hidden.batteries ?? 0, health.batteryLow);
  if (devices === (hidden.devices ?? 0) && batteries === (hidden.batteries ?? 0)) return hidden;
  return { ...(devices > 0 && { devices }), ...(batteries > 0 && { batteries }) };
}

/** The hidden rows from their stored text; anything else reads as none. */
export function readDashNoticeHidden(text: string | null | undefined): DashNoticeHidden {
  if (!text) return {};
  try {
    const saved = JSON.parse(text) as Record<string, unknown> | null;
    const number = (id: 'devices' | 'batteries') => {
      const n = saved?.[id];
      return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? { [id]: n } : {};
    };
    return { ...number('devices'), ...number('batteries') };
  } catch {
    return {};
  }
}

/** The text to keep. */
export function dashNoticeHiddenText(hidden: DashNoticeHidden): string {
  return JSON.stringify(hidden);
}
