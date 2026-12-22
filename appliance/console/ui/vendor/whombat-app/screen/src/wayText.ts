/**
 * The changes on their way in words (FlowsLanes.tsx): where each one is between its checks and a release. Amber is a
 * finished change that joining stopped, or a turn waited; red is only what reached people or stopped a release.
 */

import { branch, type FlowWords, parse } from './flowsText';
import type { DeskFlowChange, DeskFlowJob, DeskFlowShip } from './types';
import { clockText, fillWords } from './words';

const STOP_AT: Record<DeskFlowChange['stop'], number> = { check: 0, join: 1, release: 2, out: 3 };
/** At the same stop, a change being fixed first: it is what someone may want to see. */
const STATE_RANK: Record<DeskFlowChange['state'], number> = { fixing: 0, running: 1, waiting: 2, passed: 3 };

/** Back with its agent, from a check or from joining; a stopped release is the release's own, the change is fine. */
export const sentBack = (c: DeskFlowChange | undefined) =>
  c?.state === 'fixing' && (c.stop === 'check' || c.stop === 'join');

/**
 * A problem caught: a change its agent called finished, stopped on its way into the main version. A check that fails
 * before that is part of the work (agents check halfway too), and says so calmly.
 */
export const problemCaught = (c: DeskFlowChange | undefined) => sentBack(c) && c?.stop === 'join';

/** Still on its way: not out yet. */
export const onItsWay = (c: DeskFlowChange) => c.stop !== 'out';

/** Those on their way first, the furthest along first; then those out, the newest first. */
export function changesInOrder(changes: readonly DeskFlowChange[]): DeskFlowChange[] {
  return [...changes].sort((a, b) => {
    const wa = onItsWay(a);
    const wb = onItsWay(b);
    if (wa !== wb) return wa ? -1 : 1;
    if (wa) return STOP_AT[b.stop] - STOP_AT[a.stop] || STATE_RANK[a.state] - STATE_RANK[b.state];
    return (parse(b.at) || 0) - (parse(a.at) || 0);
  });
}

/** More parts than this are a share of the whole, not parts people count. */
export const PARTS_MAX = 12;

/** What a change does now, in a few words, for its lane. */
export function changeSay(
  c: DeskFlowChange,
  fw: FlowWords,
  opts: { timeZone?: string | undefined; locale?: string | undefined },
): string {
  const w = fw.change;
  if (sentBack(c)) return problemCaught(c) ? w.chipFixing : c.cause === 'machine' ? w.machine : w.notYet;
  switch (c.stop) {
    case 'check':
      if (c.state === 'waiting') return w.checkWaits;
      if (c.state === 'passed') return w.checked;
      return c.of && c.of <= PARTS_MAX && c.done !== undefined
        ? fillWords(w.parts, { done: c.done, of: c.of })
        : w.checking;
    case 'join': {
      if (c.state === 'running') return w.joining;
      if (c.state === 'waiting')
        return c.ahead ? `${w.joinWaits} · ${fillWords(w.ahead, { n: c.ahead })}` : w.joinWaits;
      const at = parse(c.at);
      return Number.isFinite(at)
        ? fillWords(w.joinedAt, { clock: clockText(at, opts.timeZone, opts.locale) })
        : w.right.joined;
    }
    case 'release':
      return c.state === 'running' ? w.releasing : w.releaseWaits;
    case 'out':
      return '';
  }
}

/**
 * The changes on their way: the feed's, else (a builds feed that doesn't name them) read from its tests and its land,
 * each called by its branch.
 */
export function withChanges(ship: DeskFlowShip | undefined): DeskFlowShip | undefined {
  if (!ship) return ship;
  if (ship.changes) {
    // A change without its own time left takes that of the run that carries its name.
    const runs = [...ship.tests, ...(ship.land.now ? [ship.land.now] : [])];
    const etaOf = (c: DeskFlowChange) =>
      runs.find((r) => r.state === 'running' && r.what && (r.what === c.title || r.what === c.branch))?.etaS;
    return {
      ...ship,
      changes: ship.changes.map((c) =>
        c.state === 'running' && c.etaS === undefined && c.stop !== 'release' ? { ...c, etaS: etaOf(c) } : c,
      ),
    };
  }
  const out: DeskFlowChange[] = [];
  const add = (job: DeskFlowJob, stop: 'check' | 'join', state: DeskFlowChange['state']) => {
    const title = job.what && branch(job.what);
    if (title && out.some((c) => c.title === title)) return;
    out.push({
      id: `${stop}:${job.what ?? job.label}`,
      ...(title ? { title } : {}),
      stop,
      state,
      ...(job.progress !== undefined ? { done: Math.round(job.progress), of: 100 } : {}),
      ...(job.etaS !== undefined ? { etaS: job.etaS } : {}),
      where: job.label,
      at: job.at,
    });
  };
  const land = ship.land.now;
  if (land?.state === 'running') add(land, 'join', 'running');
  for (const t of ship.tests) {
    if (t.state === 'running') add(t, 'check', 'running');
    if (t.state === 'failed') add(t, 'check', 'fixing');
  }
  for (const what of ship.land.queue) add({ label: 'land', what, state: 'queued' }, 'join', 'waiting');
  return { ...ship, changes: out };
}

/** The changes the next Whombat release is being built with, or that wait for it. */
export const inRelease = (ship: DeskFlowShip): DeskFlowChange[] =>
  (ship.changes ?? []).filter((c) => c.stop === 'release' && c.ships !== false);
