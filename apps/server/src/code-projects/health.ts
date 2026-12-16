import type { CodeProjectWork, CodeToday, ProjectGoal, ProjectHealth } from '@whombat/core';
import type { Db } from '../db/client';
import { roadmapStates } from '../projects/board-reads';
import { isCardStalled, isThreadStalled } from './insights';
import type { CodeProjectRow } from './store';

/** Don't fetch every project page just to find blocked ideas, or treat a long-finished idea as blocked. */
export async function waitingProjects(
  db: Db,
  burrowId: string,
  personId: string,
  rows: readonly CodeProjectRow[],
) {
  const relevant = rows.flatMap((row) =>
    (row.management?.items ?? []).flatMap((item) =>
      (item.lane === 'next' || item.lane === 'now') && item.dependsOn?.length
        ? [{ id: row.id, chat: row.chatConversationId, idea: item.projectId, needs: item.dependsOn }]
        : [],
    ),
  );
  const ids = new Set(relevant.flatMap((r) => [r.idea, ...r.needs]));
  const states = await roadmapStates(db, burrowId, personId, [...ids]);
  const waiting = new Set<string>();
  for (const { id, chat, idea, needs } of relevant) {
    const current = states.get(idea);
    if (!current || current.chat !== chat || (current.state !== 'roadmap' && current.state !== 'interview'))
      continue;
    if (
      needs.some((key) => {
        const row = states.get(key);
        return row?.chat !== chat || row.state !== 'finished';
      })
    )
      waiting.add(id);
  }
  return waiting;
}

interface HealthInput {
  goal?: ProjectGoal | null;
  today: Pick<CodeToday, 'day' | 'landed' | 'beta'>;
  now: Date;
  decisions: number;
  active: number;
  connected: boolean;
  waiting: boolean;
  work: CodeProjectWork;
}

/** Give both screens one explainable signal. Only the owner can set a deadline or confirm success. */
export function projectHealth({
  goal,
  today,
  now,
  decisions,
  active,
  connected,
  waiting,
  work,
}: HealthInput): ProjectHealth {
  if (decisions) return { status: 'blocked', reason: 'decision' };
  if (goal?.due && !goal.achieved && goal.due < today.day) return { status: 'behind', reason: 'overdue' };
  if (work.dusty.some((w) => w.state === 'paused' && w.needsYou))
    return { status: 'blocked', reason: 'paused' };
  if (
    connected &&
    (work.dusty.some((w) => isCardStalled(w, now.getTime())) ||
      [...work.handed, ...work.own].some((t) => isThreadStalled(t, now.getTime())))
  )
    return { status: 'behind', reason: 'stalled' };
  if (active || work.dusty.some((w) => w.state === 'running'))
    return { status: 'progressing', reason: 'active' };
  if (waiting) return { status: 'blocked', reason: 'dependency' };
  if (work.dusty.some((w) => w.state === 'paused')) return { status: 'blocked', reason: 'paused' };
  if (today.landed.today || today.beta?.today) return { status: 'progressing', reason: 'shipped' };
  if (!connected) return { status: 'unknown', reason: 'unreachable' };
  return { status: 'quiet', reason: 'idle' };
}
