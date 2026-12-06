/**
 * T3 Code council detection, score/verdict reading, liveness and resting-state history for the Software page
 * (`software.ts`): finds each active council's latest round's seats, caches finished reviewers' scores and verdicts,
 * decides whether a council is still sitting or wrapping up, and remembers the last finished council and today's count.
 */
import {
  type CouncilVerdict,
  DESK_FLOW_COUNCILS_MAX,
  type DeskFlowCouncil,
  type DeskFlowCouncilLast,
  type DeskFlowMakerId,
  type DeskFlowSeat,
  type DeskFlowWho,
} from '@whombat/core';
import { scoreOf, verdictOf } from '../../council/answers';
import { roundOfTitle } from '../../council/briefs';
import type { ListedChild } from '../../council/lead';
import { AT_WORK } from '../../t3code/status';
import { withDeadline } from '../../things/kinds/read';
import { flowKey, MAKER_NAMES, seatElders, seatName, type WhombatCouncil, whoOf } from './software-sources';

/** How long a finished T3 Code council stays on the card while its lead synthesises the answers. */
export const COUNCIL_WRAP_MS = 3 * 60_000;

const atWork = (status: string) => (AT_WORK as readonly string[]).includes(status);
const startingStates = new Set(['preparing', 'queued', 'starting']);

/** A round in a title the lead worded itself: “Council r4 · …”, “Round 2 · …”. */
const LOOSE_ROUND = /\b(?:r|round|ronde)\s*#?\s*(\d{1,2})\b/i;

/** Looser score and verdict patterns for T3 Code's own `/council` reviewers (outside Whombat's fixed brief). */
const LOOSE_SCORE =
  /\b(?:overall\s+)?(?:score|rating|grade)\b[^0-9\n]{0,18}(\d{1,2}(?:[.,]\d+)?)\s*(?:\/|out of)\s*10\b/gi;
const HEADING_SCORE = /^[\s>*_#-]*(\d{1,2}(?:[.,]\d+)?)\s*\/\s*10(?:\s*[)*_—–:-]|$)/gm;
const LOOSE_VERDICT_LINE =
  /^[\s>*_#-]*(?:verdict|recommendation|status|conclusion|decision)[\s*_]*[:=—–-]\s*\**\s*([^\n]{2,80})/gim;
const VERDICT_CHANGES =
  /\b(?:changes(?:\s+(?:needed|requested|required))?|needs?\s+(?:changes|fixes|work)|revise|must[- ]fix|not\s+ready|reject(?:ed)?|hold|do\s+not\s+(?:merge|ship|land)|disagree[sd]?)\b/i;
const VERDICT_BLOCKED = /\b(?:block(?:ed|er|ers|ing)?)\b/i;
const VERDICT_NO_BLOCKERS = /\bno\s+(?:blockers|blocking|changes|issues)\b/i;
const VERDICT_AGREE =
  /\b(?:agree[sd]?|approve[sd]?|lgtm|ready\s+to\s+(?:merge|ship|land)|ship\s+it|looks?\s+good|satisfied|pass(?:es|ed)?)\b/i;

/** Seats sit in the order of their makers' lanes (Gemini, ChatGPT, Claude from the left), so no line crosses another. */
const laneOrder = (who: DeskFlowWho) => ({ gemini: 0, openai: 1, claude: 2, other: 3 })[who];

/** Parsed score and verdict of a finished council reviewer's answer. */
export interface SeatResult {
  score: number | null;
  verdict: CouncilVerdict | null;
}

const parseScoreNum = (raw: string | undefined): number | null => {
  if (!raw) return null;
  const n = Number(raw.replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n <= 10 ? Math.round(n) : null;
};

/**
 * Extracts a reviewer's score (0–10 integer) and verdict (`agree` / `changes`) from its answer text. Tries Whombat's
 * strict lines first, then falls back to common T3 Code `/council` review phrasings without inventing either field.
 */
export function seatResultOf(answer: string): SeatResult {
  const strictScore = scoreOf(answer);
  let score = strictScore !== null ? Math.round(Math.min(10, Math.max(0, strictScore))) : null;
  if (score === null) {
    const loose = [...answer.matchAll(LOOSE_SCORE)].at(-1)?.[1];
    score = parseScoreNum(loose);
  }
  if (score === null) {
    const heading = [...answer.matchAll(HEADING_SCORE)].at(-1)?.[1];
    score = parseScoreNum(heading);
  }

  let verdict = verdictOf(answer);
  if (verdict === null) {
    const line = [...answer.matchAll(LOOSE_VERDICT_LINE)].at(-1)?.[1];
    if (line) {
      if (VERDICT_CHANGES.test(line)) verdict = 'changes';
      else if (VERDICT_NO_BLOCKERS.test(line)) verdict = 'agree';
      else if (VERDICT_BLOCKED.test(line)) verdict = 'changes';
      else if (VERDICT_AGREE.test(line)) verdict = 'agree';
    }
  }
  return { score, verdict };
}

/* Cached finished-seat answer reads ------------------------------------------------------------------------------ */

const SEAT_CACHE_MAX = 250;
const SEAT_KEEP_MS = 2 * 60 * 60_000;
const SEAT_RETRY_MS = 60_000;
const SEAT_READ_MAX = 4;
const SEAT_READ_DEADLINE_MS = 2_500;

interface SeatCacheEntry {
  result: SeatResult | null;
  until: number;
}

const SEAT_RESULTS = new Map<string, SeatCacheEntry>();

/**
 * Reads the parsed score and verdict of each completed council reviewer, caching every read by thread id and update
 * timestamp so each finished reviewer is fetched at most once.
 */
export async function readSeatResults(
  connectionId: string,
  children: readonly ListedChild[],
  readAnswer: (child: ListedChild) => Promise<string | null>,
  nowMs: number,
  cache: Map<string, SeatCacheEntry> = SEAT_RESULTS,
): Promise<Map<string, SeatResult>> {
  const out = new Map<string, SeatResult>();
  const toRead: { key: string; child: ListedChild }[] = [];
  const seen = new Set<string>();
  for (const child of children) {
    if (child.status !== 'completed' || seen.has(child.threadId)) continue;
    seen.add(child.threadId);
    const key = `${connectionId}\n${child.threadId}\n${child.updatedAt ?? ''}`;
    const hit = cache.get(key);
    if (hit && hit.until > nowMs) {
      if (hit.result) out.set(child.threadId, hit.result);
      continue;
    }
    if (toRead.length < SEAT_READ_MAX) toRead.push({ key, child });
  }
  if (toRead.length > 0) {
    await Promise.all(
      toRead.map(async ({ key, child }) => {
        try {
          const text = await withDeadline(readAnswer(child), SEAT_READ_DEADLINE_MS, 'seat answer late');
          const result = text ? seatResultOf(text) : { score: null, verdict: null };
          cache.delete(key);
          cache.set(key, { result, until: nowMs + SEAT_KEEP_MS });
          out.set(child.threadId, result);
        } catch {
          cache.delete(key);
          cache.set(key, { result: null, until: nowMs + SEAT_RETRY_MS });
        }
      }),
    );
    while (cache.size > SEAT_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
  return out;
}

/* T3 Code council assembly & liveness ---------------------------------------------------------------------------- */

/** A T3 Code council: a lead at work with reviewers, its latest round's seats. */
export function t3Council(
  lead: { title: string },
  reviewers: readonly ListedChild[],
  model: (program: string | null, model: string | null) => string | null,
  opts?: { project?: string | undefined; results?: ReadonlyMap<string, SeatResult> | undefined },
): DeskFlowCouncil | null {
  return t3CouncilSat(lead, reviewers, model, opts)?.council ?? null;
}

const validIso = (iso: string | null | undefined): string | undefined =>
  iso && Number.isFinite(Date.parse(iso)) ? iso : undefined;

/** A T3 Code council, the thread of each seat, and the underlying listed children in the seats' order. */
export function t3CouncilSat(
  lead: { title: string },
  reviewers: readonly ListedChild[],
  model: (program: string | null, model: string | null) => string | null,
  opts?: { project?: string | undefined; results?: ReadonlyMap<string, SeatResult> | undefined },
): { council: DeskFlowCouncil; seatThreads: (string | null)[]; seatChildren: ListedChild[] } | null {
  const sat = latestSeats(reviewers);
  if (!sat) return null;
  const placed = sat.seats
    .slice(0, 4)
    .map(({ r, label }) => {
      const who = whoOf(r.model, r.provider);
      const words = model(r.provider, r.model) ?? MAKER_NAMES[who as DeskFlowMakerId] ?? '—';
      const parsed = r.status === 'completed' ? opts?.results?.get(r.threadId) : undefined;
      const pose: DeskFlowSeat['pose'] = atWork(r.status)
        ? startingStates.has(r.status)
          ? 'waiting'
          : 'thinking'
        : r.status === 'completed'
          ? parsed?.verdict === 'agree'
            ? 'agrees'
            : parsed?.verdict === 'changes'
              ? 'doubts'
              : 'answered'
          : 'waiting';
      const since = validIso(r.createdAt);
      return {
        seat: {
          name: (label ?? seatName(words)).slice(0, 24),
          model: words,
          who,
          pose,
          ...(parsed?.score !== null && parsed?.score !== undefined ? { score: parsed.score } : {}),
          ...(since ? { since } : {}),
        } satisfies Omit<DeskFlowSeat, 'elder'>,
        thread: r.threadId,
        child: r,
      };
    })
    .sort((a, b) => laneOrder(a.seat.who) - laneOrder(b.seat.who));
  const elders = seatElders(placed.map((x) => x.seat.who));
  const seats = placed.map((x, i): { seat: DeskFlowSeat; thread: string; child: ListedChild } => ({
    seat: { ...x.seat, elder: elders[i] ?? 'wanderer' },
    thread: x.thread,
    child: x.child,
  }));
  const starts = sat.seats
    .map((s) => s.r.createdAt)
    .filter((t): t is string => !!t && Number.isFinite(Date.parse(t)))
    .sort();
  const wrapping =
    seats.length > 0 &&
    seats.some((x) => x.child.status === 'completed') &&
    seats.every((x) => x.seat.pose !== 'thinking' && x.seat.pose !== 'waiting');
  return {
    council: {
      topic: lead.title.slice(0, 120) || '—',
      ...(opts?.project ? { project: opts.project.slice(0, 40) } : {}),
      ...(sat.round ? { round: sat.round } : {}),
      ...(starts[0] ? { since: starts[0] } : {}),
      ...(wrapping ? { wrapping: true } : {}),
      seats: seats.map((x) => x.seat),
    },
    seatThreads: seats.map((x) => x.thread),
    seatChildren: seats.map((x) => x.child),
  };
}

/**
 * Whether a T3 Code council is still sitting: true while any elder in its latest round is at work; once all elders
 * have finished, it stays briefly (`COUNCIL_WRAP_MS`) while the lead synthesises, unless none completed
 * (cancelled/failed) or the lead already spawned a newer non-council subagent after elders began answering.
 */
export function t3CouncilStillSitting(
  leadId: string,
  seatChildren: readonly ListedChild[],
  allThreads: readonly { id: string; parent: string | null; createdAt: string }[],
  nowMs: number | undefined,
): boolean {
  if (seatChildren.some((r) => atWork(r.status))) return true;
  if (!seatChildren.some((r) => r.status === 'completed')) return false;
  const seatIds = new Set(seatChildren.map((r) => r.threadId));
  const ends = seatChildren.map((r) => Date.parse(r.updatedAt ?? r.createdAt ?? '')).filter(Number.isFinite);
  const starts = seatChildren.map((r) => Date.parse(r.createdAt ?? '')).filter(Number.isFinite);
  const cutoff = ends.length ? Math.min(...ends) : starts.length ? Math.min(...starts) + 60_000 : Number.NaN;
  if (Number.isFinite(cutoff)) {
    const movedOn = allThreads.some((c) => {
      if (c.parent !== leadId || seatIds.has(c.id)) return false;
      const at = Date.parse(c.createdAt);
      return Number.isFinite(at) && at >= cutoff;
    });
    if (movedOn) return false;
  }
  if (nowMs !== undefined && ends.length && nowMs - Math.max(...ends) > COUNCIL_WRAP_MS) return false;
  return true;
}

/**
 * The seats of a council's latest round. Reviewers titled the way Whombat's brief asks (“Council · Opus · look 2”) sit
 * by that round. A lead that worded its tasks itself (“Council Sol: invoice review”, as T3 Code's own council skill
 * does) still leads a council: its reviewers whose title says “council” sit, those of the highest round a title names,
 * else the newest reviewer of each model, and the round is left out where no title names one.
 */
export function latestSeats(
  reviewers: readonly ListedChild[],
): { round: number | null; seats: { r: ListedChild; label: string | null }[] } | null {
  const placed = reviewers.flatMap((r) => {
    const round = roundOfTitle(r.title);
    return round ? [{ r, round }] : [];
  });
  if (placed.length) {
    const last = placed.reduce((a, b) => (b.round.round >= a.round.round ? b : a)).round;
    return {
      round: last.round,
      seats: placed
        .filter((p) => p.round.round === last.round && p.round.stage === last.stage)
        .map(({ r, round }) => ({ r, label: round.label })),
    };
  }
  const named = reviewers.filter((r) => /council/i.test(r.title));
  if (!named.length) return null;
  const rounds = named.map((r) => {
    const n = Number(LOOSE_ROUND.exec(r.title)?.[1] ?? 0);
    return n >= 1 && n <= 10 ? n : 0;
  });
  const top = Math.max(...rounds);
  if (top > 0)
    return { round: top, seats: named.filter((_, i) => rounds[i] === top).map((r) => ({ r, label: null })) };
  // Reviewers come oldest first: the newest of each model is its seat now.
  const newest = new Map<string, ListedChild>();
  for (const r of named) newest.set(`${r.provider ?? ''}/${r.model ?? ''}`, r);
  return { round: null, seats: [...newest.values()].map((r) => ({ r, label: null })) };
}

/* Resting state memory: last finished council & today's count ---------------------------------------------------- */

/** Builds a compact resting-state summary from a finished council's seats. */
export function councilLastOf(council: DeskFlowCouncil, at: string): DeskFlowCouncilLast {
  const scores = council.seats
    .filter((s): s is DeskFlowSeat & { score: number } => s.score !== undefined)
    .map((s) => ({ who: s.who, score: s.score }));
  const hasDoubts = council.seats.some((s) => s.pose === 'doubts');
  const hasAgrees = council.seats.some((s) => s.pose === 'agrees');
  const agreed = hasDoubts ? false : hasAgrees ? true : undefined;
  return {
    topic: council.topic.slice(0, 120),
    ...(council.project ? { project: council.project.slice(0, 40) } : {}),
    at,
    ...(agreed !== undefined ? { agreed } : {}),
    ...(scores.length > 0 ? { scores } : {}),
  };
}

/** Local YYYY-MM-DD day key in `timeZone` (falls back to UTC on invalid zones). */
export function dayKeyIn(now: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export interface CouncilHistoryState {
  day: string;
  /** Distinct council ids seen today (active or finished). */
  seenToday: Set<string>;
  /** Active councils seen on the previous read, keyed by stable id, so finishing one saves its summary. */
  prevActive: Map<string, DeskFlowCouncil>;
  /** Most recently finished council remembered in memory. */
  last: DeskFlowCouncilLast | null;
}

const HISTORY_MAX = 100;
const COUNCIL_HISTORIES = new Map<string, CouncilHistoryState>();

const councilKey = (c: DeskFlowCouncil) => c.thread ?? `topic:${c.topic}`;

/**
 * Updates per-page council history: records every active council seen today, captures a finished council's summary
 * when it leaves the active set, and merges with any persisted/listed finished councils from today.
 */
export function noteCouncilHistory(
  key: string,
  active: readonly DeskFlowCouncil[],
  external: {
    finishedIdsToday?: readonly string[] | undefined;
    last?: DeskFlowCouncilLast | null | undefined;
    todayFloor?: number | undefined;
  },
  now: Date,
  timeZone: string,
  store: Map<string, CouncilHistoryState> = COUNCIL_HISTORIES,
): { last: DeskFlowCouncilLast | null; today: number } {
  const day = dayKeyIn(now, timeZone);
  let state = store.get(key);
  if (!state || state.day !== day) {
    state = { day, seenToday: new Set(), prevActive: new Map(), last: state?.last ?? null };
  }
  const nowIso = now.toISOString();
  const nextActive = new Map<string, DeskFlowCouncil>();
  for (const c of active) {
    const id = councilKey(c);
    nextActive.set(id, c);
    state.seenToday.add(id);
  }
  for (const id of external.finishedIdsToday ?? []) state.seenToday.add(id);

  // Any council that was active on the previous read and is now gone becomes our newest finished summary.
  for (const [id, was] of state.prevActive) {
    if (!nextActive.has(id)) {
      const candidate = councilLastOf(was, nowIso);
      if (!state.last || Date.parse(candidate.at) >= Date.parse(state.last.at)) state.last = candidate;
    }
  }
  state.prevActive = nextActive;

  // Prefer the newer of our in-memory summary and any external (DB / T3 latest) finished council.
  if (external.last) {
    const extAt = Date.parse(external.last.at);
    const curAt = state.last ? Date.parse(state.last.at) : Number.NEGATIVE_INFINITY;
    if (Number.isFinite(extAt) && extAt > curAt) state.last = external.last;
  }

  store.delete(key);
  store.set(key, state);
  while (store.size > HISTORY_MAX) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }

  const today = Math.max(state.seenToday.size, external.todayFloor ?? 0);
  return { last: state.last, today };
}

/* Council discovery across T3 Code threads & Whombat councils ---------------------------------------------------- */

export interface CouncilThreadLite {
  id: string;
  projectId: string;
  title: string;
  status: string;
  parent: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Collects completed reviewer children of active (or newest finished) T3 Code councils for cached score reads. */
export function completedSeatChildren(
  threads: readonly CouncilThreadLite[],
  reviewersOfLead: (leadId: string) => ListedChild[],
  nowMs: number,
): ListedChild[] {
  const topAll = threads.filter((t) => !t.parent);
  const completed: ListedChild[] = [];
  let activeCount = 0;
  for (const t of topAll) {
    if (!atWork(t.status)) continue;
    const sat = latestSeats(reviewersOfLead(t.id));
    if (!sat) continue;
    const children = sat.seats.slice(0, 4).map((s) => s.r);
    if (!t3CouncilStillSitting(t.id, children, threads, nowMs)) continue;
    activeCount++;
    for (const r of children) if (r.status === 'completed') completed.push(r);
  }
  if (activeCount === 0) {
    const recent = [...topAll]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .find((t) => {
        const sat = latestSeats(reviewersOfLead(t.id));
        return !!sat && sat.seats.some((s) => s.r.status === 'completed');
      });
    if (recent) {
      const sat = latestSeats(reviewersOfLead(recent.id));
      for (const s of sat?.seats.slice(0, 4) ?? []) if (s.r.status === 'completed') completed.push(s.r);
    }
  }
  return completed;
}

export interface SatCouncilEntry {
  council: DeskFlowCouncil;
  leadId: string | null;
  seatThreads: (string | null)[];
  moved: number;
}

/**
 * Discovers all sitting councils (Whombat's and T3 Code's, deduplicated and sorted newest/thinking first) plus
 * recently finished T3 Code councils present in the thread list for resting-state summaries.
 */
export function discoverCouncils(opts: {
  connectionId: string;
  threads: readonly CouncilThreadLite[];
  topActive: readonly CouncilThreadLite[];
  whombats: readonly WhombatCouncil[];
  reviewersOfLead: (leadId: string) => ListedChild[];
  model: (program: string | null, model: string | null) => string | null;
  projectOf: (t: CouncilThreadLite) => string | undefined;
  results?: ReadonlyMap<string, SeatResult> | undefined;
  nowMs?: number | undefined;
}): {
  entries: SatCouncilEntry[];
  leads: Set<string>;
  leadRound: Map<string, number>;
  reviewing: Set<string>;
  finished: { id: string; last: DeskFlowCouncilLast }[];
} {
  const { connectionId, threads, topActive, whombats, reviewersOfLead, model, projectOf, results, nowMs } =
    opts;
  const leads = new Set<string>();
  const leadRound = new Map<string, number>();
  const reviewing = new Set<string>(whombats.flatMap((w) => [...w.threads]));
  const activeEntries: SatCouncilEntry[] = [];
  const whombatLeadOf = new Map<WhombatCouncil, string>();

  for (const t of topActive) {
    const reviewers = reviewersOfLead(t.id);
    const matchedWhombat = whombats.find(
      (w) => w.threads.has(t.id) || reviewers.some((r) => w.threads.has(r.threadId)),
    );
    if (matchedWhombat) {
      leads.add(t.id);
      if (!whombatLeadOf.has(matchedWhombat)) whombatLeadOf.set(matchedWhombat, t.id);
      if (matchedWhombat.council.round) leadRound.set(t.id, matchedWhombat.council.round);
      for (const r of reviewers) reviewing.add(r.threadId);
      continue;
    }
    if (!reviewers.length) continue;
    const found = t3CouncilSat(t, reviewers, model, { project: projectOf(t), results });
    if (!found || !t3CouncilStillSitting(t.id, found.seatChildren, threads, nowMs)) continue;
    leads.add(t.id);
    if (found.council.round) leadRound.set(t.id, found.council.round);
    for (const r of found.seatChildren) reviewing.add(r.threadId);
    const moved = Math.max(
      ...found.seatChildren.map((r) => Date.parse(r.updatedAt ?? r.createdAt ?? '') || 0),
    );
    activeEntries.push({
      council: { ...found.council, thread: flowKey(connectionId, t.id) },
      leadId: t.id,
      seatThreads: found.seatThreads,
      moved,
    });
  }

  for (const w of whombats) {
    const leadId = whombatLeadOf.get(w) ?? null;
    activeEntries.push({
      council: leadId ? { ...w.council, thread: flowKey(connectionId, leadId) } : w.council,
      leadId,
      seatThreads: w.seatThreads ?? [],
      moved: w.updatedAt.getTime(),
    });
  }

  activeEntries.sort((a, b) =>
    Number(!a.council.wrapping) !== Number(!b.council.wrapping)
      ? Number(!b.council.wrapping) - Number(!a.council.wrapping)
      : b.moved - a.moved,
  );
  const entries = activeEntries.slice(0, DESK_FLOW_COUNCILS_MAX);

  const finished: { id: string; last: DeskFlowCouncilLast }[] = [];
  for (const t of threads) {
    if (t.parent || leads.has(t.id)) continue;
    const reviewers = reviewersOfLead(t.id);
    if (!reviewers.length) continue;
    const found = t3CouncilSat(t, reviewers, model, { project: projectOf(t), results });
    if (!found?.seatChildren.some((r) => r.status === 'completed')) continue;
    if (atWork(t.status) && t3CouncilStillSitting(t.id, found.seatChildren, threads, nowMs)) continue;
    const ends = found.seatChildren
      .map((r) => Date.parse(r.updatedAt ?? r.createdAt ?? ''))
      .filter(Number.isFinite);
    const atMs = ends.length ? Math.max(...ends) : Date.parse(t.updatedAt || t.createdAt);
    if (!Number.isFinite(atMs)) continue;
    finished.push({
      id: flowKey(connectionId, t.id),
      last: councilLastOf(found.council, new Date(atMs).toISOString()),
    });
  }
  finished.sort((a, b) => Date.parse(b.last.at) - Date.parse(a.last.at));

  return { entries, leads, leadRound, reviewing, finished };
}
