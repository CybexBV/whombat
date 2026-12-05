/**
 * Reading a council's lead thread (docs/decisions/council.md CNL-80…CNL-86). Pure: T3 Code's list of threads and the
 * council's rows in, what Whombat keeps out. The lead starts its reviewers itself (`delegate_task`), so Whombat finds
 * them as the lead thread's children, places each on a seat and a round (by its title, else by its model and its
 * order), and works out where the council is from them.
 */
import { COUNCIL_HISTORY_MAX, type CouncilRoundResult, type CouncilRoundStage } from '@whombat/core';
import type { CouncilMemberRow, CouncilRow, CouncilSeat } from '../db/schema/councils';
import { list, rec, str } from '../things/words';
import { roundOfTitle } from './briefs';
import { roundResult, roundStageOf } from './card';
import { modelLabel, T3_COUNCIL } from './members';

/** A reviewer the lead started, as `t3_thread_list` lists it. */
export interface ListedChild {
  threadId: string;
  title: string;
  provider: string | null;
  model: string | null;
  status: string;
  items: number;
  createdAt: string | null;
  updatedAt: string | null;
}

/**
 * Whether a child of the lead is one of its reviewers, by its title: one that names a round, or says “council” or
 * “review”. Anything else is a helper the lead started for its own work (a build step), which is no reviewer.
 */
export function reviewerTitle(title: string): boolean {
  return roundOfTitle(title) !== null || /council|review/i.test(title);
}

/** The lead thread's reviewers in a `t3_thread_list` answer (asked with `includeSubagents`), oldest first. */
export function childrenOf(body: unknown, leadThreadId: string): ListedChild[] {
  return list(rec(body).threads)
    .map(rec)
    .flatMap((t): ListedChild[] => {
      const threadId = str(t.threadId);
      if (!threadId || t.relationshipToParent !== 'subagent' || t.parentThreadId !== leadThreadId) return [];
      // A task the lead handed out (`delegate_task`), never a subagent of its own AI program: those rest forever.
      if (str(t.creationSource) && t.creationSource !== 'mcp') return [];
      if (!reviewerTitle(str(t.title) ?? '')) return [];
      return [
        {
          threadId: threadId.slice(0, 300),
          title: (str(t.title) ?? '').slice(0, 300),
          provider: str(t.providerInstanceId)?.slice(0, 40) ?? null,
          model: str(t.model)?.slice(0, 80) ?? null,
          status: str(t.status) ?? '',
          items: typeof t.itemCount === 'number' ? t.itemCount : 0,
          createdAt: str(t.createdAt),
          updatedAt: str(t.updatedAt),
        },
      ];
    })
    .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
}

/** A reviewer as the lead thread's own timeline shows it: its `subagent` item, where its answer arrives. */
export interface TimelineChild extends ListedChild {
  /** Its item in the lead's timeline, where T3 Code puts the reviewer's result once it ended. */
  itemId: string;
  position: number;
  /** The start of its result as the read brought it, and where the rest goes on when T3 Code cut it off. */
  text: string;
  more: number | null;
}

/** What one read of the lead's timeline found: the reviewers it handed out, and who runs each (by its title). */
export interface TimelinePage {
  children: TimelineChild[];
  /** The AI each `delegate_task` call asked for, by the title it gave. */
  seats: Map<string, { provider: string | null; model: string | null; at: string | null }>;
  /** Where the read ended, and whether more items come after it. */
  last: number | null;
  hasMore: boolean;
}

/** T3 Code's thread id for a `subagent` item: `node:delegated-task:…` is the thread `thread:delegated-task:…`. */
export function subagentThreadId(item: Record<string, unknown>): string | null {
  const node = str(item.subagentId);
  if (node?.startsWith('node:')) return `thread:${node.slice('node:'.length)}`;
  const id = str(item.itemId);
  return id?.startsWith('turn-item:') ? `thread:${id.slice('turn-item:'.length)}` : null;
}

/** The AI a `delegate_task` call asked for, from the call's item (its input may be cut off after `target`). */
function delegateSeat(text: string): { title: string; provider: string | null; model: string | null } | null {
  if (!/"toolName"\s*:\s*"[^"]*delegate_task"/.test(text)) return null;
  const title = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1];
  // The target's own fields, before its options (which hold a block of their own) or the brief after it.
  const at = text.search(/"target"\s*:\s*\{/);
  const target = at < 0 ? '' : text.slice(at, at + 400);
  if (!title) return null;
  const field = (name: string) => new RegExp(`"${name}"\\s*:\\s*"([^"]+)"`).exec(target)?.[1] ?? null;
  let words = title;
  try {
    words = JSON.parse(`"${title}"`) as string;
  } catch {
    // An escape cut in half: the title as it reads.
  }
  return { title: words, provider: field('providerInstanceId'), model: field('model') };
}

/**
 * The lead's reviewers in one read of its timeline (`t3_thread_read`, view `activity`): each `subagent` item whose title
 * makes it a reviewer, with the AI its `delegate_task` call asked for. The lead's own timeline is what Whombat reads
 * anyway, so this finds them however T3 Code's thread list shows another program's threads.
 */
export function timelineOf(body: unknown, known: TimelinePage['seats'] = new Map()): TimelinePage {
  const seats = new Map(known);
  const children: TimelineChild[] = [];
  const items = list(rec(body).items).map(rec);
  for (const item of items) {
    const type = str(item.type);
    if (type === 'dynamic_tool' || type === 'mcp_tool_call') {
      const seat = delegateSeat(str(item.text) ?? '');
      if (seat)
        seats.set(seat.title, { provider: seat.provider, model: seat.model, at: str(item.updatedAt) });
    }
  }
  for (const item of items) {
    if (str(item.type) !== 'subagent') continue;
    const threadId = subagentThreadId(item);
    const itemId = str(item.itemId);
    const title = str(item.title) ?? '';
    if (!threadId || !itemId || typeof item.position !== 'number' || !reviewerTitle(title)) continue;
    const seat = seats.get(title);
    const more =
      item.textTruncated === true && typeof item.nextTextOffset === 'number' ? item.nextTextOffset : null;
    children.push({
      threadId: threadId.slice(0, 300),
      title: title.slice(0, 300),
      provider: seat?.provider?.slice(0, 40) ?? null,
      model: seat?.model?.slice(0, 80) ?? null,
      status: str(item.status) ?? '',
      items: 0,
      createdAt: seat?.at ?? null,
      updatedAt: str(item.updatedAt),
      itemId,
      position: item.position,
      text: str(item.text) ?? '',
      more,
    });
  }
  const last = items.reduce<number | null>(
    (at, i) => (typeof i.position === 'number' && (at === null || i.position > at) ? i.position : at),
    null,
  );
  return { children, seats, last, hasMore: rec(body).hasMore === true };
}

/**
 * The reviewers from both of T3 Code's sources, one row each: the lead's timeline first (it always has them), the
 * thread list adding who runs each and the ones an older T3 Code shows only there.
 */
export function mergeChildren(
  timeline: readonly TimelineChild[],
  listed: readonly ListedChild[],
): (ListedChild | TimelineChild)[] {
  const merged: (ListedChild | TimelineChild)[] = timeline.map((c) => {
    const twin = listed.find((l) => l.threadId === c.threadId);
    return twin
      ? {
          ...c,
          provider: twin.provider ?? c.provider,
          model: twin.model ?? c.model,
          createdAt: twin.createdAt ?? c.createdAt,
          items: twin.items,
        }
      : c;
  });
  for (const l of listed) if (!timeline.some((c) => c.threadId === l.threadId)) merged.push(l);
  return merged.sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
}

/** What a reviewer's thread status means for its row; `working` for anything that hasn't ended. */
export function childState(status: string): 'working' | 'done' | 'failed' | 'stopped' {
  if (status === 'completed') return 'done';
  if (status === 'failed' || status === 'rolled_back') return 'failed';
  if (status === 'interrupted' || status === 'cancelled' || status === 'declined') return 'stopped';
  return 'working';
}

/** Where a reviewer sits: its round and its seat's row values. */
export interface Placed {
  stage: CouncilRoundStage;
  round: number;
  position: number;
  provider: string;
  providerName: string;
  model: string;
  label: string;
  options: CouncilSeat['options'];
}

const same = (a: string | null | undefined, b: string) => !!a && a.trim().toLowerCase() === b.toLowerCase();

/**
 * Places a reviewer the lead started: on the seat with its provider and model (else the seat its title names; in T3
 * Code's own council a seat of its company nobody sat yet, which becomes its; else a place after the seats, under its
 * own model's name), in the round its title names — else its seat's next: the first is the look, later ones judge the
 * plan, or check the result once the council builds.
 */
export function placeChild(
  council: Pick<CouncilRow, 'seats' | 'kind' | 'stage'> & Partial<Pick<CouncilRow, 'setupName'>>,
  known: readonly Pick<CouncilMemberRow, 'role' | 'stage' | 'round' | 'position' | 'model'>[],
  child: ListedChild,
): Placed {
  const named = roundOfTitle(child.title);
  const members = known.filter((m) => m.role === 'member');
  const seatAt = (seat: CouncilSeat) => council.seats.indexOf(seat);
  // Its provider and model; where two seats run the same model, the one its title names, else the one still free in
  // its round.
  const mine = council.seats.filter((s) => s.provider === child.provider && s.model === child.model);
  const byTitle = named?.label ? council.seats.find((s) => same(named.label, s.label)) : undefined;
  const rowsAt = (seat: CouncilSeat) => members.filter((m) => m.position === seatAt(seat)).length;
  const free = (seat: CouncilSeat) =>
    !members.some((m) => m.position === seatAt(seat) && m.stage === named?.stage && m.round === named?.round);
  let at = -1;
  if (mine.length === 1) at = seatAt(mine[0] as CouncilSeat);
  else if (mine.length > 1) {
    const pick =
      byTitle && mine.includes(byTitle)
        ? byTitle
        : named
          ? (mine.find(free) ?? mine[0])
          : [...mine].sort((a, b) => rowsAt(a) - rowsAt(b))[0];
    at = seatAt(pick as CouncilSeat);
  }
  if (at < 0 && byTitle) at = seatAt(byTitle);
  if (at < 0 && child.model) {
    const byModel = council.seats.filter((s) => s.model === child.model);
    if (byModel.length === 1) at = seatAt(byModel[0] as CouncilSeat);
  }
  // T3 Code's council sits its skill's members, which may have changed since Whombat last saw it: the guess for their
  // company gives way to the one that came.
  let took = false;
  if (at < 0 && council.setupName === T3_COUNCIL && child.provider && child.model) {
    at = council.seats.findIndex(
      (s, i) => s.provider === child.provider && !members.some((m) => m.position === i),
    );
    took = at >= 0;
  }
  const kept = at >= 0 ? (council.seats[at] as CouncilSeat) : null;
  const seat: CouncilSeat | null =
    kept && took
      ? {
          provider: kept.provider,
          providerName: kept.providerName,
          model: child.model as string,
          label: named?.label || modelLabel({ id: child.model as string, label: null }),
          options: [],
        }
      : kept;
  // A reviewer on no seat keeps the place its model had before, else the next one after the seats.
  const extra = members.find(
    (m) => m.position >= council.seats.length && m.model === (child.model ?? 'unknown'),
  );
  const position = seat
    ? at
    : (extra?.position ?? Math.max(council.seats.length, ...members.map((m) => m.position + 1)));
  const before = members.filter((m) => m.position === position);
  let stage: CouncilRoundStage;
  let round: number;
  if (named) ({ stage, round } = named);
  else if (!before.length) {
    stage = 'research';
    round = 1;
  } else {
    stage =
      council.kind === 'improve' && (council.stage === 'build' || council.stage === 'check')
        ? 'check'
        : 'agree';
    round = before.filter((m) => m.stage === stage).length + 1;
  }
  return {
    stage,
    round: Math.max(1, Math.min(10, round)),
    position,
    provider: seat?.provider || child.provider || 'unknown',
    providerName: seat?.providerName || child.provider || 'Another AI',
    model: seat?.model || child.model || 'unknown',
    label: (seat?.label || named?.label || child.model || 'A reviewer').slice(0, 60),
    options: seat?.options ?? [],
  };
}

type RoundRow = Pick<
  CouncilMemberRow,
  'role' | 'stage' | 'round' | 'position' | 'state' | 'startedAt' | 'verdict' | 'score'
>;

/** The rounds the reviewers ran, oldest first: each its stage, number and rows. */
function roundsOf<T extends RoundRow>(
  members: readonly T[],
): { stage: CouncilRoundStage; round: number; rows: T[] }[] {
  const rounds: { stage: CouncilRoundStage; round: number; rows: T[]; at: number }[] = [];
  for (const m of members) {
    const stage = m.role === 'member' ? roundStageOf(m.stage) : null;
    if (!stage) continue;
    const found = rounds.find((r) => r.stage === stage && r.round === m.round);
    if (found) {
      found.rows.push(m);
      found.at = Math.min(found.at, m.startedAt.getTime());
    } else rounds.push({ stage, round: m.round, rows: [m], at: m.startedAt.getTime() });
  }
  return rounds
    .sort((a, b) => a.at - b.at)
    .map(({ stage, round, rows }) => ({ stage, round, rows: rows.sort((a, b) => a.position - b.position) }));
}

/** Every round that is in (none of its reviewers at work), as the card keeps them. */
export function historyOf(members: readonly CouncilMemberRow[]): CouncilRoundResult[] {
  return roundsOf(members)
    .filter((r) => !r.rows.some((m) => m.state === 'working'))
    .map((r) => roundResult(r.stage, r.round, r.rows))
    .slice(-COUNCIL_HISTORY_MAX);
}

/**
 * Where a council is, from its reviewers: the round at work; with none at work, building once the plan is agreed (or
 * its rounds to agree are used up) or a check asked for changes, else where it was. And how many rounds to agree and
 * to check it used.
 */
export function standingOf(
  council: Pick<CouncilRow, 'kind' | 'stage' | 'round' | 'okAt' | 'roundsMax' | 'target'>,
  members: readonly RoundRow[],
): { stage: CouncilRow['stage']; round: number; agreeRounds: number; checkRounds: number } {
  const rounds = roundsOf(members);
  const used = (stage: CouncilRoundStage) =>
    Math.max(0, ...rounds.filter((r) => r.stage === stage).map((r) => r.round));
  const agreeRounds = used('agree');
  const checkRounds = used('check');
  const counts = { agreeRounds, checkRounds };
  const latest = rounds.at(-1);
  if (!latest) return { stage: council.stage, round: council.round, ...counts };
  if (latest.rows.some((m) => m.state === 'working'))
    return { stage: latest.stage, round: latest.round, ...counts };
  // Waiting for the go-ahead, or building already: the reviewers' rounds don't say otherwise.
  if (council.stage === 'approve') return { stage: 'approve', round: council.round, ...counts };
  if (council.stage === 'build') return { stage: 'build', round: checkRounds + 1, ...counts };
  const answered = latest.rows.filter((m) => m.state === 'done');
  // A round nobody answered agreed on nothing, and a check without a score reached nothing unless it says it agrees.
  const agreed = answered.length > 0 && answered.every((m) => m.verdict !== 'changes');
  const reached =
    agreed &&
    answered.every((m) =>
      council.target === null || m.score === null ? m.verdict === 'agree' : m.score >= council.target,
    );
  const lead = members.find((m) => m.role === 'builder');
  const builds =
    council.kind === 'improve' &&
    !!council.okAt &&
    lead?.state === 'working' &&
    ((latest.stage === 'check' && !reached && checkRounds < council.roundsMax) ||
      (latest.stage === 'agree' && (agreed || agreeRounds >= council.roundsMax)));
  if (builds) return { stage: 'build', round: checkRounds + 1, ...counts };
  return { stage: latest.stage, round: latest.round, ...counts };
}
