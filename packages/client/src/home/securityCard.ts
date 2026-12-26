/**
 * A known security problem as a card in the chat (message card kind `security`, Whombat security-watch.md): what the
 * card shows and what its buttons do, from the findings and the plan as they are now. The assistant's headline and why,
 * how important it is, the version there beside the one with the fix, the known problems as one bar by how bad they
 * are, and Update, *How do I update it?* or Ignore. It follows the update and turns green once the fix runs. Pure, for
 * the web and the phone alike.
 */
import {
  type SecurityCard,
  type SecurityCardItem,
  type SecurityCounts,
  type SecurityImportance,
  shortVersion,
  versionsBehind,
} from '@whombat/core';
import { formatLocaleList, interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { SECURITY_CARD_WORDS } from '../i18n/messages/securityCard';

/**
 * Where it stands: `open` asks the person, `waiting` its maker has nothing newer yet, `updating` the assistant is at it,
 * `checking` it updated and the next comparison says whether the fix is in, `failed` it didn't work or the old version
 * is still there, then `fixed` and `ignored`.
 */
export type SecurityCardPhase = 'open' | 'waiting' | 'updating' | 'checking' | 'failed' | 'fixed' | 'ignored';

export type SecurityTone = 'bad' | 'warn' | 'brand' | 'mut' | 'ok';

/** The known problems of a finding, one part per grade that has any, worst first. */
export interface SecurityBarPart {
  severity: 'critical' | 'high' | 'medium' | 'low' | 'unknown';
  count: number;
  /** “152 critical”. */
  words: string;
}

export interface SecurityTrack {
  /** The versions as a person reads them, and as the system writes them. */
  from: string;
  fromExact: string;
  to: string;
  toExact: string;
  /** “4 versions behind”; null when that can't be told. */
  behind: string | null;
  /** How many marks stand between the two ends, at most `TRACK_MARKS_MAX`. */
  marks: number;
  /** What the two versions are of: “You have” and “Fixed in”, or the software inside an app. */
  fromLabel: string;
  toLabel: string;
  /** The fix runs there. */
  done: boolean;
  /** The whole of it in words. */
  label: string;
}

export interface SecurityCardRow {
  id: string;
  name: string;
  /** The app that has it built in, when that is one everywhere: updating the app is what updates it. */
  inside: string | null;
  /** The name before its places: “chromium inside” for one that is built into the app named after it. */
  nameLabel: string;
  state: SecurityCardItem['state'];
  tone: SecurityTone;
  /** 1 (low) to 4 (extra high), for the gauge. */
  level: 1 | 2 | 3 | 4;
  grade: string;
  gradeLabel: string;
  /** “Attackers use this now”, or null. */
  live: string | null;
  why: string | null;
  track: SecurityTrack | null;
  /** What gets it fixed in words, when there are no two versions to draw. */
  fix: string | null;
  bar: { total: string; parts: SecurityBarPart[]; exploited: string | null; label: string } | null;
  /** Where it runs; `version` when that place has another one than the track shows. */
  places: { name: string; href: string | null; version: string | null }[];
  links: { id: string; url: string }[];
  canUpdate: boolean;
  /** Its maker has no version with the fix yet, anywhere it runs. */
  waiting: boolean;
}

export interface SecurityCardView {
  phase: SecurityCardPhase;
  tone: SecurityTone;
  title: string;
  /** Under the title: what it means. Null once there is nothing left to do. */
  text: string | null;
  /** “Fixed” or “Ignored” in place of the gauge. */
  badge: string | null;
  /** “Attackers use this now”, while nothing is being done about it. */
  live: string | null;
  /** How the update goes, or null while it waits. */
  status: { text: string; busy: boolean; tone: SecurityTone } | null;
  /** The plan's steps when there are several: while it waits and while they are taken. */
  steps: { head: string; items: string[] } | null;
  rows: SecurityCardRow[];
  /** One finding: its parts fill the card. Several: a row each. */
  single: boolean;
  /** The person's yes, for exactly these findings. */
  update: { label: string; findingIds: string[] } | null;
  /** Asks the assistant: how to do it where Whombat can't, or what to do until there is an update. */
  how: { label: string; text: string } | null;
  /** For screen readers. */
  label: string;
}

/** After this long, an update whose finding is still there didn't bring the fix. */
const CHECKED_BY_MS = 90 * 60_000;
export const TRACK_MARKS_MAX = 6;
/** More than this isn't a number of releases (versions that are dates). */
const BEHIND_MAX = 60;

const LEVEL: Readonly<Record<SecurityImportance, 1 | 2 | 3 | 4>> = {
  low: 1,
  medium: 2,
  high: 3,
  'extra high': 4,
};
const TONES = { 1: 'mut', 2: 'brand', 3: 'warn', 4: 'bad' } as const satisfies Record<number, SecurityTone>;
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'unknown'] as const;

type Words = ReturnType<typeof securityCardWords>;

/** The card's words, in a locale (English when none is given). */
export function securityCardWords(locale?: string | null) {
  return clientTree(locale, SECURITY_CARD_WORDS);
}

const number = (n: number, locale?: string | null) => new Intl.NumberFormat(locale ?? 'en').format(n);

function barOf(c: SecurityCounts, W: Words, locale?: string | null): SecurityCardRow['bar'] {
  const sum = SEVERITIES.reduce((n, s) => n + c[s], 0);
  if (sum < 2) return null;
  const parts = SEVERITIES.filter((s) => c[s] > 0).map((severity) => ({
    severity,
    count: c[severity],
    words: interpolate(W.severity[severity], { count: number(c[severity], locale) }),
  }));
  const total = c.more ? interpolate(W.problemsMore, { count: number(sum, locale) }) : W.problems(sum);
  const exploited = c.exploited ? W.exploited(c.exploited) : null;
  return {
    total,
    parts,
    exploited,
    label: `${total}: ${[...parts.map((p) => p.words), ...(exploited ? [exploited] : [])].join(', ')}.`,
  };
}

/** The one app that has the software built in, wherever it runs; null when it stands on its own or in several. */
function insideOf(item: SecurityCardItem): string | null {
  const apps = [...new Set(item.places.map((p) => p.inside))];
  return apps.length === 1 ? (apps[0] ?? null) : null;
}

function trackOf(item: SecurityCardItem, W: Words): SecurityTrack | null {
  const to = item.fixed;
  if (!to) return null;
  // The place that is furthest behind says how far there is to go.
  let from: { version: string; behind: ReturnType<typeof versionsBehind> } | null = null;
  for (const p of item.places) {
    if (!p.installed) continue;
    const behind = versionsBehind(p.installed, to);
    if (
      !from ||
      (behind &&
        (!from.behind ||
          behind.part < from.behind.part ||
          (behind.part === from.behind.part && behind.count > from.behind.count)))
    )
      from = { version: p.installed, behind };
  }
  if (!from || shortVersion(from.version) === shortVersion(to)) return null;
  const behind = from.behind && from.behind.count <= BEHIND_MAX ? from.behind.count : null;
  const short = { from: shortVersion(from.version), to: shortVersion(to) };
  const done = item.state === 'fixed';
  const inside = item.places.some((p) => p.inside);
  const named = (text: string) => interpolate(text, { name: item.name });
  return {
    ...short,
    fromExact: from.version,
    toExact: to,
    behind: behind && !done ? W.behind(behind) : null,
    marks: behind ? Math.min(behind - 1, TRACK_MARKS_MAX) : 0,
    fromLabel: inside ? named(done ? W.hadInside : W.haveInside) : done ? W.had : W.have,
    toLabel: inside ? named(W.fixedInside) : W.fixedIn,
    done,
    label: inside
      ? `${named(W.haveInside)}: ${short.from}. ${named(W.fixedInside)}: ${short.to}.`
      : interpolate(W.trackLabel, short),
  };
}

function rowOf(item: SecurityCardItem, W: Words, locale?: string | null): SecurityCardRow {
  const level = LEVEL[item.importance];
  const grade = [W.importance.low, W.importance.medium, W.importance.high, W.importance.extraHigh][
    level - 1
  ] as string;
  const track = trackOf(item, W);
  const waiting =
    item.state === 'open' && item.places.length > 0 && item.places.every((p) => p.waiting === true);
  return {
    id: item.findingId,
    name: item.name,
    inside: insideOf(item),
    nameLabel: item.places.some((p) => p.inside) ? interpolate(W.inside, { name: item.name }) : item.name,
    state: item.state,
    tone: item.state === 'fixed' ? 'ok' : item.state === 'ignored' ? 'mut' : TONES[level],
    level,
    grade,
    gradeLabel: interpolate(W.importanceLabel, { grade }),
    live: item.counts.exploited > 0 && item.state === 'open' ? W.live : null,
    why: item.why,
    track,
    fix: track || waiting ? null : item.fix,
    bar: item.state === 'fixed' ? null : barOf(item.counts, W, locale),
    places: item.places.map((p) => ({
      name: p.name,
      href: p.href ?? null,
      version: p.installed && p.installed !== track?.fromExact ? shortVersion(p.installed) : null,
    })),
    links: item.advisories,
    canUpdate: item.state === 'open' && item.places.some((p) => p.canUpdate),
    waiting,
  };
}

/** Why there is no update: the app is the newest there is, and what is old is built into it. */
function waitingText(open: readonly SecurityCardRow[], W: Words): string {
  const [first] = open;
  return open.length === 1 && first?.inside
    ? interpolate(W.waitingInside, { app: first.inside, name: first.name })
    : W.waiting;
}

/** What the person asks the assistant about these findings, in a chat message of their own. */
function question(text: string, rows: readonly SecurityCardRow[], locale?: string | null): string {
  const list = (all: readonly string[], max: number) =>
    formatLocaleList([...new Set(all)].slice(0, max), locale);
  return interpolate(text, {
    what: list(
      rows.map((r) => r.name),
      3,
    ),
    where: list(
      rows.flatMap((r) => r.places.map((p) => p.name)),
      2,
    ),
  });
}

function phaseOf(card: SecurityCard, now: number): { phase: SecurityCardPhase; still: boolean } {
  const open = card.items.some((i) => i.state === 'open');
  if (!open)
    return { phase: card.items.every((i) => i.state === 'fixed') ? 'fixed' : 'ignored', still: false };
  if (card.plan?.state === 'doing') return { phase: 'updating', still: false };
  const still = card.plan?.state === 'done' && now - Date.parse(card.plan.at) >= CHECKED_BY_MS;
  // Nothing newer anywhere: that is the news, also when an update already ran.
  if (
    (card.plan?.state !== 'done' || still) &&
    card.items.every(
      (i) => i.state !== 'open' || (i.places.length > 0 && i.places.every((p) => p.waiting === true)),
    )
  )
    return { phase: 'waiting', still: false };
  if (card.plan?.state === 'done') {
    return { phase: still ? 'failed' : 'checking', still };
  }
  if (card.plan?.research?.state === 'failed') return { phase: 'failed', still: false };
  return { phase: 'open', still: false };
}

/** The `security` card as it shows now. */
export function securityCardView(card: SecurityCard, now: number, locale?: string | null): SecurityCardView {
  const W = securityCardWords(locale);
  const { phase, still } = phaseOf(card, now);
  const rows = card.items.map((i) => rowOf(i, W, locale));
  const open = rows.filter((r) => r.state === 'open');
  const updatable = open.filter((r) => r.canUpdate);
  const byHand = open.filter((r) => !r.canUpdate && !r.waiting);
  const single = rows.length === 1;
  const asks = phase === 'open' || phase === 'failed';
  const [first] = rows;
  const steps = card.plan?.steps ?? [];
  // One step is what the button already says.
  const showsSteps =
    steps.length > 1 && (phase === 'updating' || (phase === 'open' && card.plan?.state === 'waiting'));
  const title =
    phase !== 'fixed'
      ? card.title
      : single && first
        ? interpolate(W.fixedOne, { name: first.name })
        : interpolate(W.fixedMany, { count: rows.length });
  const status =
    phase === 'updating'
      ? { text: updatable.length > 1 ? W.updatingMany : W.updating, busy: true, tone: 'brand' as const }
      : phase === 'checking'
        ? { text: W.checking, busy: true, tone: 'ok' as const }
        : phase === 'waiting'
          ? { text: waitingText(open, W), busy: false, tone: 'warn' as const }
          : phase === 'failed'
            ? { text: still ? W.still : W.failed, busy: false, tone: 'warn' as const }
            : null;
  const badge = phase === 'fixed' ? W.fixed : phase === 'ignored' ? W.ignored : null;
  const text = phase === 'fixed' ? null : (card.summary ?? (single ? (first?.why ?? null) : null));
  const worst = Math.max(1, ...open.map((r) => r.level)) as 1 | 2 | 3 | 4;
  return {
    phase,
    tone: phase === 'fixed' ? 'ok' : phase === 'ignored' ? 'mut' : TONES[worst],
    title,
    text,
    badge,
    live: phase === 'updating' || phase === 'checking' ? null : (open.find((r) => r.live)?.live ?? null),
    status,
    steps: showsSteps ? { head: W.plan, items: steps } : null,
    rows,
    single,
    update:
      asks && updatable.length
        ? {
            label:
              phase === 'failed'
                ? W.again
                : single
                  ? W.update
                  : updatable.length === open.length
                    ? W.updateAll
                    : interpolate(W.updateSome, { count: updatable.length, total: open.length }),
            findingIds: updatable.map((r) => r.id),
          }
        : null,
    how:
      phase === 'waiting'
        ? { label: W.until, text: question(W.untilAsk, open, locale) }
        : asks && byHand.length
          ? { label: updatable.length ? W.howRest : W.how, text: question(W.howAsk, byHand, locale) }
          : null,
    label: [badge ?? (single ? first?.gradeLabel : null), title, status?.text].filter(Boolean).join('. '),
  };
}
