/**
 * The move's card on Home's rooms: where the move stands, in a line and a button, for everyone in the home. Pure and
 * shared by the web and the phone, like the move's other views in `migrate.ts`.
 */
import { type HomeRole, MIGRATION_GOOD_DAYS, type MigrationCard } from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { formatMigratePercent, homeMigrateMayRun, homeMigrateScoreless } from './migrate';
import { fillWords, homeMigrateWords } from './words';

type Vars = Record<string, string | number>;
const fill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const words = (o: HomeViewOptions) => homeMigrateWords(o.locale);

export interface HomeMigrateCardView {
  kind: 'start' | 'left' | 'shadow' | 'ready' | 'taking';
  icon: 'swap' | 'ear' | 'check';
  title: string;
  line: string;
  /** The button, for owners and admins; members see the card without one. */
  action: string | null;
  primary: boolean;
  /** Seven dots: the good days, and today's while it can still be good; none when Shadow has nothing to wait for. */
  dots: { good: number; of: number; today: boolean } | null;
}

/**
 * The card on Home for the move as it stands, or null: nothing while it hasn't started (unless `offer`, when a Whombat
 * of the person's reaches a working Home Assistant) and nothing once it is done. A member sees Shadow and Take over,
 * never where the wizard was left. Without a score (`scoreless`, or Shadow needing no good days) it says neither a week
 * to listen nor good days, and draws no dots.
 */
export function homeMigrateCardView(
  card: MigrationCard,
  o: HomeViewOptions & {
    role?: HomeRole | null;
    /** A Whombat of the person's reaches a Home Assistant that works: its name. */
    offer?: string | null;
    /** Today's score, when the person reads `migration` too. */
    matched?: number | null;
    /** The Home box keeps no score in Shadow (from Home API 2.22), so the move has no week to wait out. */
    scoreless?: boolean;
  } = {},
): HomeMigrateCardView | null {
  const w = words(o).card;
  const can = homeMigrateMayRun(o.role);
  const open = words(o).open;
  const scoreless = o.scoreless === true || homeMigrateScoreless(card.shadow);
  switch (card.state) {
    case 'not_started':
      if (!can || o.offer === undefined) return null;
      return {
        kind: 'start',
        icon: 'swap',
        title: w.start,
        line: scoreless
          ? o.offer
            ? fill(w.startLineViaNow, { whombat: o.offer })
            : w.startLineNow
          : o.offer
            ? fill(w.startLineVia, { whombat: o.offer })
            : w.startLine,
        action: words(o).start,
        primary: true,
        dots: null,
      };
    case 'setting_up':
      if (!can) return null;
      return {
        kind: 'left',
        icon: 'swap',
        title: fill(w.left, { step: words(o).steps[card.step ?? 'home_assistant'] }),
        line: card.guessesOpen ? w.leftLine(card.guessesOpen) : w.leftLineNone,
        action: w.goOn,
        primary: false,
        dots: null,
      };
    case 'shadow': {
      const s = card.shadow ?? { goodDays: 0, needs: MIGRATION_GOOD_DAYS, ready: false };
      if (scoreless)
        return {
          kind: s.ready ? 'ready' : 'shadow',
          icon: s.ready ? 'check' : 'ear',
          title: s.ready ? w.ready : w.shadow,
          line: can ? w.shadowLineNow : w.shadowMember,
          action: can ? (s.ready ? words(o).takeOver.take : open) : null,
          primary: s.ready,
          dots: null,
        };
      if (s.ready)
        return {
          kind: 'ready',
          icon: 'check',
          title: w.ready,
          line: can ? w.readyLine : w.shadowMember,
          action: can ? words(o).takeOver.take : null,
          primary: true,
          dots: { good: s.goodDays, of: s.needs, today: false },
        };
      const progress = [
        fill(w.goodDays, { n: s.goodDays, of: s.needs }),
        o.matched !== null && o.matched !== undefined
          ? fill(w.matchedToday, { pct: formatMigratePercent(o.matched, o.locale) })
          : null,
      ]
        .filter((x): x is string => x !== null)
        .join(' · ');
      return {
        kind: 'shadow',
        icon: 'ear',
        title: w.shadow,
        line: can ? fill(w.shadowLine, { progress }) : w.shadowMember,
        action: can ? open : null,
        primary: false,
        dots: can ? { good: s.goodDays, of: s.needs, today: true } : null,
      };
    }
    case 'taking_over': {
      const r = card.takeOver?.rooms ?? { taken: 0, of: 0 };
      return {
        kind: 'taking',
        icon: 'swap',
        title: w.taking,
        line: can ? fill(w.takingLine, { taken: r.taken, of: r.of }) : w.takingMember(r.taken),
        action: can ? open : null,
        primary: false,
        dots: null,
      };
    }
    default:
      return null;
  }
}

/** The line under Home's rooms while Home listens: it only watches. */
export function homeMigrateShadowNote(
  card: MigrationCard | null | undefined,
  o: HomeViewOptions = {},
): string | null {
  return card?.state === 'shadow' ? words(o).card.shadowNote : null;
}
