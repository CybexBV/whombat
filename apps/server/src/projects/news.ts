/**
 * What happened to a step that may be worth a word to the person (docs/decisions/projects.md): a stage passed or failed
 * its review, its checks failed, a stage passed, the step began to land, or its builder said what it built and what to
 * try. Each save of the milestones notes it on the step (`news`) with when it happened, from the same comparison that
 * times its phases; a check-in wakes the agent only for news that came after the last word in the thread. Kept as codes,
 * newest last: the words are made when the agent is woken. Pure.
 */
import type { ProjectMilestone, ProjectStage } from '../db/schema/index';
import { stageDone, stageKey } from './record';
import type { PhaseEnd } from './timing';

export type NewsWhat = 'reviewPassed' | 'reviewFailed' | 'checksFailed' | 'stagePassed' | 'landing' | 'said';

export interface NewsItem {
  at: string;
  what: NewsWhat;
  stage?: ProjectStage;
  round?: number;
}

/** How many of a step's latest news it keeps: more than one check-in ever tells. */
const NEWS_KEPT = 8;

const WHATS: ReadonlySet<string> = new Set([
  'reviewPassed',
  'reviewFailed',
  'checksFailed',
  'stagePassed',
  'landing',
  'said',
]);

/** A step's news as kept, oldest first; nothing for a record from before or one that doesn't read. */
export function newsOf(m: Pick<ProjectMilestone, 'handoffs'>): NewsItem[] {
  const raw = m.handoffs.news;
  if (typeof raw !== 'string') return [];
  try {
    const items = JSON.parse(raw) as unknown;
    return Array.isArray(items)
      ? items.filter(
          (x): x is NewsItem =>
            !!x && typeof x === 'object' && typeof x.at === 'string' && WHATS.has(String(x.what)),
        )
      : [];
  } catch {
    return [];
  }
}

/** The news of a step that came after `since` (the last word in the thread); all of it when nothing was said yet. */
export function newsSince(m: Pick<ProjectMilestone, 'handoffs'>, since: string | null): NewsItem[] {
  const from = since ? Date.parse(since) : Number.NEGATIVE_INFINITY;
  return newsOf(m).filter((x) => Date.parse(x.at) > from);
}

/** What happened to one step between how it was and how it is saved now, worth a word to the person. */
function happened(
  before: ProjectMilestone,
  after: ProjectMilestone,
  ended: readonly PhaseEnd[],
  at: string,
): NewsItem[] {
  const items: NewsItem[] = [];
  const add = (what: NewsWhat, stage?: ProjectStage | null, round?: number | null) =>
    items.push({ at, what, ...(stage ? { stage } : {}), ...(round ? { round } : {}) });
  for (const e of ended) {
    if (e.phase === 'review') add(e.outcome === 'passed' ? 'reviewPassed' : 'reviewFailed', e.stage, e.round);
    else if (e.phase === 'checks' && e.outcome === 'failed') add('checksFailed', e.stage, e.round);
    else if (e.phase === 'gate' && e.outcome === 'passed') add('landing');
  }
  for (const s of after.stages)
    if (!stageDone(before, s) && stageDone(after, s)) {
      const round = after.handoffs[stageKey(s, 'Round')];
      add('stagePassed', s, typeof round === 'number' ? round : null);
    }
  const said = after.handoffs.leadSaid;
  if (typeof said === 'string' && said.trim() && said !== before.handoffs.leadSaid) add('said', after.stage);
  return items;
}

/** The milestones about to be saved, each with what happened to it noted as news. Pure. */
export function withNews(
  before: readonly ProjectMilestone[],
  after: readonly ProjectMilestone[],
  ended: readonly PhaseEnd[],
  at: string,
): ProjectMilestone[] {
  const was = new Map(before.map((m) => [m.stepId, m]));
  return after.map((m) => {
    const prior = was.get(m.stepId);
    if (!prior) return m;
    const items = happened(
      prior,
      m,
      ended.filter((e) => e.stepId === m.stepId),
      at,
    );
    if (!items.length) return m;
    return {
      ...m,
      handoffs: { ...m.handoffs, news: JSON.stringify([...newsOf(m), ...items].slice(-NEWS_KEPT)) },
    };
  });
}

/** One item in plain words for the agent; `said` is what the builder said it built. Pure. */
function itemWords(x: NewsItem, said: string | null): string | null {
  const stage = x.stage ? `the ${x.stage} stage` : 'the step';
  const round = x.round && x.round > 1 ? ` (round ${x.round})` : '';
  switch (x.what) {
    case 'reviewPassed':
      return `${stage} passed its review${round}`;
    case 'reviewFailed':
      return `the review of ${stage} found problems${round}; the builder is fixing them`;
    case 'checksFailed':
      return `the repository’s checks failed on ${stage}${round}; the builder is fixing them`;
    case 'stagePassed':
      return `${stage} passed its review and checks`;
    case 'landing':
      return 'it passed Whombat’s last check and is landing';
    case 'said':
      return said ? `the builder said what it built: ${said}` : null;
  }
}

/**
 * What happened to a step since `since`, in plain words, oldest first: a stage that passed says so once, not its review
 * as well, and the builder's words once, as they are now. Pure.
 */
export function newsWords(m: Pick<ProjectMilestone, 'handoffs'>, since: string | null): string[] {
  const items = newsSince(m, since);
  const passed = new Set(items.flatMap((x) => (x.what === 'stagePassed' && x.stage ? [x.stage] : [])));
  const said =
    typeof m.handoffs.leadSaid === 'string' ? m.handoffs.leadSaid.replace(/\s+/g, ' ').trim() : null;
  const shown = items.filter(
    (x, i) =>
      !(x.what === 'reviewPassed' && x.stage && passed.has(x.stage)) &&
      !(x.what === 'said' && items.slice(i + 1).some((y) => y.what === 'said')),
  );
  return shown.flatMap((x) => {
    const words = itemWords(x, said);
    return words ? [words] : [];
  });
}
