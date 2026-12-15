/**
 * The pure parts of the Projects place's views (docs/decisions/projects-place.md): what a thread's card says (its
 * status, its place on the lighter way row, what it does now), how the person's own threads fold, the peeks on a
 * project's card and Dusty's lines. Nothing here reads anything: `view.ts` gathers, these decide.
 */
import {
  CODE_OWN_CARDS_MAX,
  type CodeProjectWork,
  type CodeThreadCard,
  type CodeThreadStatus,
  type CodeWorkPeek,
  type Handoff,
  type LightStage,
  type ProjectPhase,
} from '@whombat/core';
import { type Doing, doingStep } from '../desk/widgets/software-doing';
import { type ServerMessageKey, tpServer, tServer } from '../i18n/catalog';
import { AT_WORK } from '../t3code/status';

/** At most this many peeks a project's card on All projects shows. */
export const PEEKS_MAX = 6;

/**
 * What a thread waits on the person for, as Needs you shows it: its question, a permission (also any other request it
 * waits on), else a plan waiting for the go-ahead; null: nothing. Pure.
 */
export function askKindOf(f: {
  pending: number;
  asks: boolean;
  plan: boolean;
}): 'question' | 'permission' | 'plan' | null {
  if (f.pending > 0) return f.asks ? 'question' : 'permission';
  return f.plan ? 'plan' : null;
}

/** What a thread's card says it does: waiting on the person first, then at work, a failed run, else quiet. */
export function threadStatusOf(status: string, pending: number): CodeThreadStatus {
  if (pending > 0) return 'waiting';
  if ((AT_WORK as readonly string[]).includes(status)) return 'working';
  if (status === 'failed' || status === 'rolled_back') return 'failed';
  return 'idle';
}

/** Steps of shipping that wait on GitHub's checks or a pull request. */
const CHECKING: readonly string[] = ['ci', 'checks', 'pullRequest', 'push'];
/** Steps of shipping that put the change on the default branch or out. */
const LANDING: readonly string[] = ['join', 'release'];
/** What a thread does while it builds the change. */
const BUILDING: readonly string[] = ['editing', 'building', 'fixing', 'testing'];

/**
 * Where a thread is on the lighter way row (Building › Checks › Landing › Beta): its pull request merged is landing,
 * or Beta on a project that shows it (the landed change waits for Beta, or reached it: Beta is the row's last step
 * either way); open is checks; else what it does now says it, and a branch of its own means it builds. Null before it
 * builds anything.
 */
export function lightStageOf(t: {
  pullRequest: { state: 'open' | 'merged' | 'closed' } | null;
  doing: Pick<Doing, 'doing' | 'what'> | null;
  branch: string | null;
  /** The project shows Beta (Whombat's own repository on a Whombat that follows Beta). */
  beta?: boolean;
}): LightStage | null {
  if (t.pullRequest?.state === 'merged') return t.beta ? 'beta' : 'landing';
  if (t.pullRequest?.state === 'open') return 'checks';
  const what = t.doing?.what ?? null;
  if (what && LANDING.includes(what)) return 'landing';
  if (what && CHECKING.includes(what)) return 'checks';
  if (t.branch || (t.doing && BUILDING.includes(t.doing.doing))) return 'building';
  return null;
}

/** A hand-over's place on the lighter way row, from its own stage; a merged one waits for Beta where it shows. */
export function handoffLightStage(stage: Handoff['stage'], beta = false): LightStage | null {
  switch (stage) {
    case 'reading':
    case 'plan':
    case 'editing':
    case 'tests':
    case 'review':
      return 'building';
    case 'pull_request':
    case 'checks':
      return 'checks';
    case 'merged':
      return beta ? 'beta' : 'landing';
    default:
      return null;
  }
}

/** A project step's place on the lighter way row, from the phase its card says it is in. */
export function phaseLightStage(phase: ProjectPhase | null | undefined): LightStage | null {
  switch (phase) {
    case 'repo':
    case 'building':
    case 'fixing':
    case 'reviewStart':
    case 'review':
      return 'building';
    case 'checks':
    case 'capped':
    case 'gate':
      return 'checks';
    case 'landing':
      return 'landing';
    case 'beta':
      return 'beta';
    default:
      return null;
  }
}

/** What a thread does now in a few words (“Testing · Type check”), or null when that isn't known. */
export function activityWords(locale: string | null | undefined, d: Doing | null): string | null {
  if (!d) return null;
  const word = tServer(locale, `codeProjects.doing.${d.doing}` as ServerMessageKey);
  const step = doingStep(locale, d);
  if (!step) return word.slice(0, 200);
  return (d.doing === 'fixing' ? step : `${word} · ${step}`).slice(0, 200);
}

/** A hand-over's state in a few words, for its row under From Chat. */
export function jobLabel(locale: string | null | undefined, h: Pick<Handoff, 'state' | 'outcome'>): string {
  const key: ServerMessageKey =
    h.state === 'working'
      ? 'codeProjects.job.working'
      : h.state === 'finishing'
        ? 'codeProjects.job.finishing'
        : h.state === 'asked'
          ? 'codeProjects.job.asked'
          : h.state === 'needs_ok'
            ? 'codeProjects.job.needsOk'
            : h.state === 'checks'
              ? 'codeProjects.job.checks'
              : h.outcome === 'failed'
                ? 'codeProjects.job.failed'
                : h.outcome === 'stopped'
                  ? 'codeProjects.job.stopped'
                  : 'codeProjects.job.done';
  return tServer(locale, key);
}

/** A hand-over at work (not ended). */
export const handoffLive = (h: Pick<Handoff, 'state'>): boolean => h.state !== 'ended';

/**
 * A hand-over that waits for the person: a permission only they can give. A question the thread asks goes to the agent
 * first, and reaches the person as the agent's own question in the chat, which Needs you lists already.
 */
export const handoffNeedsYou = (h: Pick<Handoff, 'state'>): boolean => h.state === 'needs_ok';

/** A thread card at work or waiting for the person: what the person's own threads show for. */
export const cardBusy = (c: Pick<CodeThreadCard, 'status'>): boolean =>
  c.status === 'working' || c.status === 'waiting';

/**
 * The person's own threads as the page shows them: those waiting for them first, then the newest; at most
 * `CODE_OWN_CARDS_MAX` top-level cards, each with the other agents' threads under it right after it, and how many more
 * top-level ones are at work. Another agent's thread whose parent isn't shown stands on its own.
 */
export function foldOwn(
  cards: readonly CodeThreadCard[],
  max = CODE_OWN_CARDS_MAX,
): { own: CodeThreadCard[]; ownMore: number } {
  const ids = new Set(cards.map((c) => c.threadId));
  const isChild = (c: CodeThreadCard) => !!c.parentThreadId && ids.has(c.parentThreadId);
  const rank = (c: CodeThreadCard) => (c.status === 'waiting' ? 0 : c.status === 'working' ? 1 : 2);
  const top = cards
    .filter((c) => !isChild(c))
    .sort(
      (a, b) => rank(a) - rank(b) || b.since.localeCompare(a.since) || a.threadId.localeCompare(b.threadId),
    );
  const shown = top.slice(0, max);
  const own: CodeThreadCard[] = [];
  for (const parent of shown) {
    own.push(parent);
    for (const child of cards.filter((c) => isChild(c) && c.parentThreadId === parent.threadId))
      if (own.length < max * 2) own.push(child);
  }
  return { own: own.slice(0, max * 2), ownMore: Math.max(0, top.length - shown.length) };
}

/**
 * The person's own cards that stand on their own, as `ownCardsShown` shows them: not another agent's thread whose parent
 * is shown with them (among `own`, or the handed cards `under`).
 */
export function ownTop(
  own: readonly CodeThreadCard[],
  under: readonly Pick<CodeThreadCard, 'threadId'>[] = [],
): CodeThreadCard[] {
  const parents = new Set([...own, ...under].map((c) => c.threadId));
  return own.filter((c) => !c.parentThreadId || !parents.has(c.parentThreadId));
}

/** A project's work in peeks for its card on All projects: what needs the person first, then Dusty's, handed, own, Chat. */
export function peeksOf(
  work: Pick<CodeProjectWork, 'dusty' | 'handed' | 'own' | 'chat'>,
  locale: string | null | undefined,
): CodeWorkPeek[] {
  const peeks: CodeWorkPeek[] = [
    ...work.dusty.map(
      (w): CodeWorkPeek => ({
        title: w.title.slice(0, 200),
        origin: 'dusty',
        label: (w.status ?? w.label)?.slice(0, 160) ?? null,
        stage: phaseLightStage(w.phase),
        needsYou: w.needsYou,
      }),
    ),
    ...[...work.handed, ...ownTop(work.own, work.handed)].map(
      (c): CodeWorkPeek => ({
        title: c.title.slice(0, 200),
        origin: c.state === 'handed' ? 'handed' : 'own',
        label:
          c.activity?.slice(0, 160) ??
          (c.status === 'waiting' ? jobLabel(locale, { state: 'asked', outcome: null }) : null),
        stage: c.stage,
        needsYou: c.status === 'waiting',
      }),
    ),
    ...work.chat.map(
      (w): CodeWorkPeek => ({
        title: w.title,
        // A job started in the project's own chat is Dusty's work there, not one from Chat.
        origin: w.inProject ? 'dusty' : 'chat',
        label: w.label,
        stage: w.stage,
        needsYou: w.needsYou,
      }),
    ),
  ];
  const order = (p: CodeWorkPeek) => (p.needsYou ? 0 : 1);
  return peeks
    .map((p, i) => ({ p, i }))
    .sort((a, b) => order(a.p) - order(b.p) || a.i - b.i)
    .map(({ p }) => p)
    .slice(0, PEEKS_MAX);
}

/** Parts of a line said as one sentence: the first word capitalised, a full stop at the end. Null without parts. */
export function sentence(parts: readonly string[]): string | null {
  const said = parts.filter(Boolean).join(', ');
  if (!said) return null;
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}.`;
}

/** Dusty's line over every project: what is at work and where, what needs the person, what landed today. */
export function allProjectsLine(
  locale: string | null | undefined,
  n: {
    atWork: number;
    busyProjects: number;
    needsYou: number;
    landedToday: number;
    t3: 'ready' | 'not_connected' | 'unreachable';
  },
): string {
  if (n.t3 === 'not_connected') return tServer(locale, 'codeProjects.line.notConnected');
  const first = [
    ...(n.atWork
      ? [
          `${tpServer(locale, 'codeProjects.line.atWork', n.atWork)} ${tpServer(locale, 'codeProjects.line.across', n.busyProjects)}`,
        ]
      : []),
    ...(n.needsYou ? [tpServer(locale, 'codeProjects.line.needsYou', n.needsYou)] : []),
  ];
  const lines = [
    sentence(first) ?? tServer(locale, 'codeProjects.line.quiet'),
    ...(n.landedToday ? [sentence([tpServer(locale, 'codeProjects.line.landed', n.landedToday)])] : []),
    ...(n.t3 === 'unreachable' ? [tServer(locale, 'codeProjects.line.unreachable')] : []),
  ];
  return lines.filter(Boolean).join(' ').slice(0, 400);
}

/** Dusty's status line on one project's page: what is at work, what needs the person, what Dusty settled today. */
export function projectLine(
  locale: string | null | undefined,
  n: {
    atWork: number;
    needsYou: number;
    settledToday: number;
    t3: 'ready' | 'not_connected' | 'unreachable';
  },
): string {
  if (n.t3 === 'not_connected') return tServer(locale, 'codeProjects.line.notConnected');
  const first = [
    ...(n.atWork ? [tpServer(locale, 'codeProjects.line.atWork', n.atWork)] : []),
    ...(n.needsYou ? [tpServer(locale, 'codeProjects.line.needsYou', n.needsYou)] : []),
  ];
  const lines = [
    sentence(first) ?? tServer(locale, 'codeProjects.line.nothingAtWork'),
    ...(n.settledToday ? [sentence([tpServer(locale, 'codeProjects.line.settled', n.settledToday)])] : []),
    ...(n.t3 === 'unreachable' ? [tServer(locale, 'codeProjects.line.unreachable')] : []),
  ];
  return lines.filter(Boolean).join(' ').slice(0, 400);
}

/** When something last happened, as a calm card says it: the weekday within the week, else the date. */
export function sinceWords(locale: string | null | undefined, at: Date, now: Date, timeZone: string): string {
  const tag = locale ?? 'en';
  const days = (now.getTime() - at.getTime()) / 86_400_000;
  const opts: Intl.DateTimeFormatOptions =
    days < 6 ? { weekday: 'long', timeZone } : { day: 'numeric', month: 'short', timeZone };
  try {
    return new Intl.DateTimeFormat(tag, opts).format(at);
  } catch {
    return new Intl.DateTimeFormat('en', { ...opts, timeZone: 'UTC' }).format(at);
  }
}

/**
 * Dusty's one line on a project's card: what waits for the person, else what is at work, else what landed today, else
 * since when it is quiet (nothing when something happened today).
 */
export function projectCardLine(
  locale: string | null | undefined,
  n: {
    needsYou: number;
    working: readonly string[];
    landedToday: number;
    lastAt: Date | null;
    now: Date;
    timeZone: string;
    dayStart: Date;
  },
): string | null {
  if (n.needsYou) return tpServer(locale, 'codeProjects.card.needsYou', n.needsYou).slice(0, 300);
  const [first] = n.working;
  if (first !== undefined) {
    const title = first.slice(0, 120);
    return (
      n.working.length > 1
        ? tpServer(locale, 'codeProjects.card.workingMore', n.working.length - 1, { title })
        : tServer(locale, 'codeProjects.card.working', { title })
    ).slice(0, 300);
  }
  if (n.landedToday) return tpServer(locale, 'codeProjects.card.landed', n.landedToday).slice(0, 300);
  if (!n.lastAt || n.lastAt.getTime() >= n.dayStart.getTime()) return null;
  return tServer(locale, 'codeProjects.card.since', {
    when: sinceWords(locale, n.lastAt, n.now, n.timeZone),
  }).slice(0, 300);
}
