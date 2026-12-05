/**
 * The Software page's “On its way” column in words (FlowsWay.tsx): where each change is between its checks and a
 * release, how the next Whombat release is getting on, and the day's safety net. Amber is a problem caught before it
 * reached anyone, or a turn waited; red only what reached people or stopped a release.
 */

import { type FlowWords, jobEtaS, parse } from './flowsText';
import { screenFormatLocale } from './i18n/catalog';
import type { DeskFlowChange, DeskFlowJob, DeskFlowShip } from './types';
import { clockText, fillWords } from './words';

export type WayTone = 'live' | 'fix' | 'wait' | 'done' | 'bad' | 'idle';

/** The journey's three stops a change passes before it is out; `out` is past the last one. */
export const WAY_STOPS = ['check', 'join', 'release'] as const;
const STOP_AT: Record<DeskFlowChange['stop'], number> = { check: 0, join: 1, release: 2, out: 3 };
/** At the same stop, a change being fixed first: it is what someone may want to see. */
const STATE_RANK: Record<DeskFlowChange['state'], number> = { fixing: 0, running: 1, waiting: 2, passed: 3 };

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

/** How a change looks: its tone, its stop, how far that stop is, and what it does now in a few words. */
export interface ChangeLook {
  tone: WayTone;
  /** 0 checking, 1 joining, 2 in the next release, 3 out. */
  stop: number;
  /** How far the current stop is, 0–100; undefined while unknown (a sliding bar when it runs). */
  pct?: number | undefined;
  say: string;
  /** The thread card's chip: the same, shorter where it can be. */
  chip: string;
  right?: string | undefined;
  /** Seconds left, counted down by the screen. */
  etaS?: number | undefined;
  where?: string | undefined;
}

const TONE: Record<DeskFlowChange['state'], WayTone> = {
  running: 'live',
  waiting: 'wait',
  fixing: 'fix',
  passed: 'done',
};

const partsPct = (c: DeskFlowChange) =>
  c.of && c.done !== undefined ? Math.max(0, Math.min(100, Math.round((c.done / c.of) * 100))) : undefined;

export function changeLook(
  c: DeskFlowChange,
  fw: FlowWords,
  opts: {
    now: number;
    candidate?: DeskFlowJob | undefined;
    timeZone?: string | undefined;
    locale?: string | undefined;
  },
): ChangeLook {
  const w = fw.change;
  const r = w.right;
  const clock = (iso: string | undefined) => {
    const at = parse(iso);
    return Number.isFinite(at) ? clockText(at, opts.timeZone, opts.locale) : '';
  };
  const stop = STOP_AT[c.stop];
  const tone = c.stop === 'out' ? 'done' : TONE[c.state];
  const where = c.where ? fillWords(w.on, { where: c.where }) : undefined;
  const pct = partsPct(c);
  const parts = c.of && c.done !== undefined ? fillWords(w.parts, { done: c.done, of: c.of }) : undefined;
  const look = (say: string, more: Partial<ChangeLook> = {}): ChangeLook => ({
    tone,
    stop,
    say,
    chip: say,
    ...more,
  });

  switch (c.stop) {
    case 'check':
      switch (c.state) {
        case 'running':
          return look(parts ? `${w.checking} · ${parts}` : w.checking, { pct, etaS: c.etaS, where });
        case 'waiting':
          return look(w.checkWaits, { pct: 0, right: r.waiting });
        case 'fixing':
          return look(w.fixing, { pct: pct ?? 100, right: r.fixing, chip: w.chipFixing });
        case 'passed':
          return look(w.checked, { pct: 100, right: r.passed });
      }
      break;
    case 'join':
      switch (c.state) {
        case 'running':
          return look(w.joining, { pct, etaS: c.etaS, where });
        case 'waiting': {
          const say = c.ahead ? `${w.joinWaits} · ${fillWords(w.ahead, { n: c.ahead })}` : w.joinWaits;
          return look(say, { pct: 0, right: r.waiting, chip: w.joinWaits });
        }
        case 'fixing':
          return look(w.joinFixing, { pct: pct ?? 100, right: r.fixing, chip: w.chipFixing });
        case 'passed':
          return look(fillWords(w.joinedAt, { clock: clock(c.at) }), { pct: 100, right: r.joined });
      }
      break;
    case 'release': {
      if (c.state === 'running') {
        const cand = opts.candidate?.state === 'running' ? opts.candidate : undefined;
        const etaS = cand ? jobEtaS(cand, opts.now) : undefined;
        return look(w.releasing, {
          pct: cand?.progress,
          etaS,
          right: etaS === undefined ? r.building : undefined,
        });
      }
      // Waiting for a release, or one that stopped (the release card says so): the change itself is fine.
      return { ...look(w.releaseWaits, { pct: 0, right: r.waiting }), tone: 'wait' };
    }
    case 'out':
      return c.ships === false
        ? look(fillWords(w.joinedAt, { clock: clock(c.at) }), { pct: 100, right: r.joined })
        : look(fillWords(w.inBeta, { clock: clock(c.at) }), { pct: 100, right: r.inBeta });
  }
  return look(w.checking);
}

/** The column's heading: how many changes are on their way, and how many of them are being fixed or wait. */
export function wayHeading(changes: readonly DeskFlowChange[], fw: FlowWords): string {
  const w = fw.way;
  const going = changes.filter(onItsWay);
  if (!going.length) return w.nothing;
  const head = going.length === 1 ? w.one : fillWords(w.many, { n: going.length });
  const fixing = going.filter((c) => c.state === 'fixing').length;
  if (fixing) return `${head} · ${fillWords(w.fixing, { n: fixing })}`;
  const waiting = going.filter((c) => c.state === 'waiting').length;
  if (waiting) return `${head} · ${fillWords(w.waiting, { n: waiting })}`;
  return head;
}

const dates = new Map<string, Intl.DateTimeFormat>();

/**
 * A release as people say it: “whombat-20261205.10” → “5 Dec · no. 10”. Anything else (a version, a tag of another
 * shape) as it is.
 */
export function releaseName(version: string | undefined, fw: FlowWords, locale: string | undefined): string {
  if (!version) return '–';
  const m = /^whombat-(\d{4})(\d{2})(\d{2})\.(\d+)$/.exec(version);
  if (!m) return version;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  if (!Number.isFinite(ms)) return version;
  const tag = screenFormatLocale(locale);
  let format = dates.get(tag);
  if (!format) {
    format = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', timeZone: 'UTC' });
    dates.set(tag, format);
  }
  return fillWords(fw.release.name, { date: format.format(ms).replace(/\.$/, ''), n: Number(m[4]) });
}

/** How the next Whombat release is getting on, for its card. */
export interface ReleaseLook {
  tone: WayTone;
  title: string;
  say: string;
  right?: string | undefined;
  etaS?: number | undefined;
  pct?: number | undefined;
}

export function releaseLook(
  ship: DeskFlowShip,
  fw: FlowWords,
  opts: { now: number; timeZone?: string | undefined; locale?: string | undefined },
): ReleaseLook {
  const w = fw.release;
  const cand = ship.release.candidate;
  const changes = ship.changes ?? [];
  const at = parse(cand?.at);
  const clock = Number.isFinite(at) ? clockText(at, opts.timeZone, opts.locale) : undefined;
  if (cand?.state === 'failed')
    return {
      tone: 'bad',
      title: w.stoppedTitle,
      say: w.stopped,
      right: clock ? fillWords(w.at, { clock }) : undefined,
      pct: cand.progress,
    };
  if (cand?.state === 'running') {
    const n = changes.filter((c) => c.stop === 'release' && c.state === 'running').length;
    const etaS = jobEtaS(cand, opts.now);
    return {
      tone: 'live',
      title: w.next,
      say: n === 1 ? w.buildingOne : n > 1 ? fillWords(w.buildingMany, { n }) : w.building,
      etaS,
      right: etaS === undefined && cand.progress !== undefined ? `${Math.round(cand.progress)} %` : undefined,
      pct: cand.progress,
    };
  }
  if (cand?.state === 'queued' || cand?.state === 'waiting')
    return { tone: 'wait', title: w.next, say: w.queued, right: fw.change.right.waiting };
  const ready = changes.filter((c) => c.stop === 'release' && c.ships !== false).length;
  if (ready)
    return {
      tone: 'wait',
      title: w.next,
      say: ready === 1 ? w.readyOne : fillWords(w.readyMany, { n: ready }),
    };
  const beta = ship.release.beta;
  const betaAt = parse(beta?.at);
  if (cand?.state === 'passed' && beta && Number.isFinite(betaAt))
    return {
      tone: 'done',
      title: w.latest,
      say: fillWords(w.inBeta, { clock: clockText(betaAt, opts.timeZone, opts.locale) }),
      right: releaseName(beta.version, fw, opts.locale),
    };
  return { tone: 'idle', title: w.none, say: w.allIn };
}

/** What the page calls a problem that needs people: a stopped release, last night's failed check, an app that failed. */
export function wayAlert(ship: DeskFlowShip | undefined): boolean {
  if (!ship) return false;
  return (
    ship.release.candidate?.state === 'failed' ||
    ship.night?.state === 'failed' ||
    ship.apps.some((a) => a.job.state === 'failed')
  );
}

/** A phone app's tone. */
export function appTone(job: DeskFlowJob): WayTone {
  switch (job.state) {
    case 'running':
      return 'live';
    case 'failed':
      return 'bad';
    case 'passed':
      return 'done';
    case 'waiting':
    case 'queued':
      return 'wait';
    default:
      return 'idle';
  }
}
