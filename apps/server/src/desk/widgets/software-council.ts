/**
 * T3 Code council detection and liveness for the Software page (`software.ts`): finds the latest round's seats from a
 * lead thread's delegated reviewers and decides whether that council is still sitting or its lead has already moved on.
 */
import type { DeskFlowCouncil, DeskFlowMakerId, DeskFlowSeat, DeskFlowWho } from '@whombat/core';
import { roundOfTitle } from '../../council/briefs';
import type { ListedChild } from '../../council/lead';
import { AT_WORK } from '../../t3code/status';
import { MAKER_NAMES, seatElders, seatName, whoOf } from './software-sources';

/** How long a finished T3 Code council stays on the card while its lead synthesises the answers. */
export const COUNCIL_WRAP_MS = 3 * 60_000;

const atWork = (status: string) => (AT_WORK as readonly string[]).includes(status);
const startingStates = new Set(['preparing', 'queued', 'starting']);

/** A round in a title the lead worded itself: “Council r4 · …”, “Round 2 · …”. */
const LOOSE_ROUND = /\b(?:r|round|ronde)\s*#?\s*(\d{1,2})\b/i;

/** Seats sit in the order of their makers' lanes (Gemini, ChatGPT, Claude from the left), so no line crosses another. */
const laneOrder = (who: DeskFlowWho) => ({ gemini: 0, openai: 1, claude: 2, other: 3 })[who];

/** A T3 Code council: a lead at work with reviewers, its latest round's seats. */
export function t3Council(
  lead: { title: string },
  reviewers: readonly ListedChild[],
  model: (program: string | null, model: string | null) => string | null,
): DeskFlowCouncil | null {
  return t3CouncilSat(lead, reviewers, model)?.council ?? null;
}

/** A T3 Code council, the thread of each seat, and the underlying listed children in the seats' order. */
export function t3CouncilSat(
  lead: { title: string },
  reviewers: readonly ListedChild[],
  model: (program: string | null, model: string | null) => string | null,
): { council: DeskFlowCouncil; seatThreads: (string | null)[]; seatChildren: ListedChild[] } | null {
  const sat = latestSeats(reviewers);
  if (!sat) return null;
  const placed = sat.seats
    .slice(0, 4)
    .map(({ r, label }) => {
      const who = whoOf(r.model, r.provider);
      const words = model(r.provider, r.model) ?? MAKER_NAMES[who as DeskFlowMakerId] ?? '—';
      return {
        seat: {
          name: (label ?? seatName(words)).slice(0, 24),
          model: words,
          who,
          pose: atWork(r.status)
            ? startingStates.has(r.status)
              ? 'waiting'
              : 'thinking'
            : r.status === 'completed'
              ? 'answered'
              : 'waiting',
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
  return {
    council: {
      topic: lead.title.slice(0, 120) || '—',
      ...(sat.round ? { round: sat.round } : {}),
      ...(starts[0] ? { since: starts[0] } : {}),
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
