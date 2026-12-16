/**
 * Reading a council that runs in T3 Code (docs/decisions/council.md): the lead thread's reviewers as
 * `t3_thread_list` lists them, the round a reviewer's title names, and the score and verdict its answer ends with.
 * Pure. The Software page on Screens reads councils this way.
 *
 * A member's answer says them in fixed lines (CNL-11): `Score: n/10` and `Verdict: agree` or `Verdict: changes needed`.
 * The last such line counts (a member may quote the format earlier); none is no score, never a guess.
 */
import type { CouncilRoundStage, CouncilVerdict } from '@whombat/core';
import { list, rec, str } from '../things/words';

const SCORE = /^[\s>*_#-]*score[\s*_]*[:=]\s*\**\s*(\d{1,2}(?:[.,]\d+)?)\s*\**\s*(?:\/|out of)\s*10\b/gim;
const VERDICT =
  /^[\s>*_#-]*verdict[\s*_]*[:=]\s*\**\s*(agree[sd]?|approved?|lgtm|changes(?:\s+(?:needed|requested))?|needs?\s+changes|disagree[sd]?|must[-\s]fix)\b/gim;

/** The score in halves from 0 to 10, or null. */
export function scoreOf(answer: string): number | null {
  const found = [...answer.matchAll(SCORE)].at(-1)?.[1];
  if (!found) return null;
  const n = Number(found.replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > 10) return null;
  return Math.round(n * 2) / 2;
}

/** `agree`, `changes`, or null when the answer says neither. */
export function verdictOf(answer: string): CouncilVerdict | null {
  const found = [...answer.matchAll(VERDICT)].at(-1)?.[1]?.toLowerCase();
  if (!found) return null;
  return /^(agree|approve|lgtm)/.test(found) ? 'agree' : 'changes';
}

/** The word a round has in its reviewers' titles, by its stage. */
export const ROUND_WORDS: Record<CouncilRoundStage, string> = {
  research: 'look',
  agree: 'plan',
  check: 'check',
};

/**
 * The round a reviewer's title names: its stage and number, and the seat's name between the dots. Null when the lead
 * titled it otherwise (Whombat then places it by its model and its order).
 */
export function roundOfTitle(
  title: string,
): { stage: CouncilRoundStage; round: number; label: string | null } | null {
  const m = /\b(look|plan|check)\s*#?\s*(\d{1,2})\s*$/i.exec(title.trim());
  if (!m) return null;
  const word = (m[1] as string).toLowerCase();
  const stage = (Object.keys(ROUND_WORDS) as CouncilRoundStage[]).find((s) => ROUND_WORDS[s] === word);
  const round = Number(m[2]);
  if (!stage || round < 1 || round > 10) return null;
  const parts = title.split('·').map((p) => p.trim());
  return { stage, round, label: parts.length >= 3 ? (parts[1] ?? null) : null };
}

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
