/**
 * The Software page's lanes (FlowsView.tsx): one for each piece of work, its dot where the models' streams arrive, its
 * name on the line of its journey, and a ring under Checking or Joining that fills as its parts pass.
 */

import { type CSSProperties, Fragment } from 'react';
import { ORBIT_R } from './FlowsCanvas';
import { SeatFaces } from './FlowsCouncil';
import { colourOf, LiveEta } from './FlowsParts';
import f from './flows.module.css';
import {
  councilStateOf,
  END_X,
  FLOWS_STAGE,
  gateX,
  LANES,
  type Lane,
  STOP_X,
  WORDS_X,
  WRITE_X,
} from './flowsLayout';
import { elapsed, parse, type Words } from './flowsText';
import { cx, Face, useEnv } from './parts';
import type { DeskFlowsView } from './types';
import { changeSay, changesInOrder, PARTS_MAX, problemCaught, sentBack } from './wayText';
import { clockText, fillWords } from './words';

const WORDS_W = 454;
/** A thread that waits this long for a command it left running may be stuck. */
const LONG_WAIT_MS = 30 * 60_000;

export function LaneWords({
  lane,
  v,
  dim,
  selected,
  onSelect,
  words,
  now,
}: {
  lane: Lane;
  v: DeskFlowsView;
  dim: boolean;
  selected: boolean;
  onSelect?: (() => void) | undefined;
  words: Words;
  now: number;
}) {
  const env = useEnv();
  const fw = words.flows;
  const { thread: t, change: c, council } = lane;
  const fixing = problemCaught(c);
  const lined = !!c && (fixing || lane.stop !== 'write');
  const width =
    c && fixing
      ? gateX(c) - WORDS_X - 10
      : lane.ringX !== undefined
        ? lane.ringX - WORDS_X - 22
        : lane.stop === 'release'
          ? 520
          : WORDS_W;

  const title = t
    ? t.title
    : c
      ? (c.title ?? fw.change.hidden)
      : council
        ? council.topic
        : lane.done
          ? lane.done.title
          : env.assistant;

  const say = c && lane.stop !== 'write' ? changeSay(c, fw, env) : fixing && c ? changeSay(c, fw, env) : '';
  const parts: (string | undefined)[] = [];
  let lead: string;
  let more: string | undefined;
  if (council) {
    const state = councilStateOf(council);
    const round = council.round
      ? council.rounds
        ? fillWords(fw.round, { i: council.round, n: council.rounds })
        : fillWords(fw.roundOnly, { i: council.round })
      : undefined;
    lead = round ? `${fw.council}, ${round.charAt(0).toLowerCase()}${round.slice(1)}` : fw.council;
    if (state.wrapping) parts.push(state.allAgreed ? fw.allAgreed : fw.wrapping);
    parts.push(t?.project ?? council.project);
  } else if (t) {
    const doing = t.state === 'working' ? t.doing : undefined;
    // A command in its own words says more than that one runs; one it waits for says so.
    const own = doing === 'command' ? t.step : undefined;
    lead =
      t.state === 'waiting'
        ? fw.thread.waiting
        : say ||
          (t.held
            ? t.step
              ? fillWords(fw.lane.waitsFor, { what: t.step })
              : fw.lane.waitsPlain
            : (own ?? (doing ? fw.doing[doing] : fw.thread[t.state])));
    if (t.state === 'working' && !say && !own && !t.held) {
      // A check that didn't pass halfway through the work is part of it: said in the line, never as an alarm.
      const back = !sentBack(c) ? undefined : c?.cause === 'machine' ? fw.lane.machine : fw.lane.notYet;
      more = c?.cause === 'machine' ? back : (t.step ?? back);
    }
    parts.push(t.project);
  } else if (c) {
    lead = say || changeSay(c, fw, env);
    parts.push(c.project);
  } else if (lane.done) {
    const at = parse(lane.done.at);
    lead = Number.isFinite(at)
      ? fillWords(fw.lane.finishedAt, { clock: clockText(at, env.timeZone, env.locale) })
      : fw.lane.finished;
  } else {
    lead = v.whombat?.what ?? fw.whombat.line;
  }
  // How long it has been at it; one that waits says how long it waits, in amber once that is long.
  const since = t?.held && t.state === 'working' ? t.doingSince : t?.since;
  const waited = t?.held ? now - parse(t.doingSince) : 0;
  const time = parse(since) <= now - 60_000 ? elapsed(since, now, words, env.locale) : undefined;

  const body = (
    <>
      <span className={f.laneTitle}>{title}</span>
      <span className={f.laneMeta}>
        {council && <SeatFaces council={council} />}
        <span className={f.laneSay}>
          <b>{lead}</b>
          {more && ` · ${more}`}
        </span>
        <span className={f.laneFacts}>
          {parts.filter(Boolean).map((p) => (
            <Fragment key={p}> · {p}</Fragment>
          ))}
          {time && (
            <>
              {' · '}
              <span className={waited >= LONG_WAIT_MS ? f.warnText : undefined}>{time}</span>
            </>
          )}
        </span>
      </span>
    </>
  );
  const props = {
    className: cx(f.lane, lined && f.laneLined, !!council && f.laneCouncil),
    // Before a ring at Joining the time left stands on the name's line.
    style: {
      left: WORDS_X,
      top: lane.y,
      width,
      '--name': lane.stop === 'join' ? `${width - 112}px` : '100%',
    } as CSSProperties,
    'data-lane': lane.key,
    'data-thread': t?.id,
    'data-state': t?.state,
    'data-tone': t?.state === 'waiting' || fixing || c?.state === 'waiting' ? 'warn' : undefined,
    'data-done': lane.done ? '' : undefined,
    'data-dim': dim || undefined,
  };
  return onSelect ? (
    <button type="button" {...props} aria-pressed={selected} onClick={onSelect}>
      {body}
    </button>
  ) : (
    <div {...props}>{body}</div>
  );
}

/** What stands on a lane's line past its words: the time left, a caught problem, where work without a release goes. */
export function LaneAhead({
  lane,
  at,
  dim,
  words,
}: {
  lane: Lane;
  at: string | undefined;
  dim: boolean;
  words: Words;
}) {
  const env = useEnv();
  const fw = words.flows;
  const c = lane.change;
  if (!c) return null;
  // The way on from Joining turns off to the release right behind the ring: there its words stand before it.
  const ring = lane.ringX ?? 0;
  const beside: CSSProperties =
    lane.stop === 'join' ? { right: FLOWS_STAGE.width - ring + 24 } : { left: ring + 22 };
  const mark = (place: CSSProperties, tone: 'ok' | 'warn', body: React.ReactNode) => (
    <span
      className={f.eta}
      style={{ ...place, top: lane.y - 15 }}
      data-tone={tone}
      data-dim={dim || undefined}
    >
      {body}
    </span>
  );
  if (problemCaught(c)) return mark({ left: gateX(c) + 20 }, 'warn', fw.lane.caught);
  if (lane.ringX === undefined) return null;
  return (
    <>
      {c.state === 'waiting'
        ? mark(beside, 'warn', fw.change.right.waiting)
        : c.state === 'running' &&
          c.etaS !== undefined &&
          mark(beside, 'ok', <LiveEta baseS={c.etaS} at={at} still={env.editing} words={fw} />)}
      {c.ships === false && lane.stop === 'check' && c.project && (
        <span
          className={f.then}
          style={{ right: FLOWS_STAGE.width - END_X - 62, top: lane.y + 17 }}
          data-dim={dim || undefined}
        >
          {fillWords(fw.lane.onward, { project: c.project })}
        </span>
      )}
    </>
  );
}

const RING_R = 12.5;
const RING = 2 * Math.PI * RING_R;

/** The lanes' dots and rings. */
export function LaneNodes({
  lanes,
  dimmed,
  live,
}: {
  lanes: readonly Lane[];
  dimmed: (key: string) => boolean;
  /** The canvas draws the helpers circling; without it they stand still here. */
  live: boolean;
}) {
  return (
    <>
      {lanes.map((lane) => {
        const c = lane.change;
        const waits = lane.thread?.state === 'waiting';
        const warn = waits || problemCaught(c);
        const colour = warn ? 'var(--warn)' : lane.done ? 'var(--mut)' : colourOf(lane.who);
        const helpers = live ? 0 : helpersOf(lane);
        return (
          <g key={lane.key} opacity={dimmed(lane.key) ? 0.28 : 1} data-node={lane.key}>
            {lane.key === 'whombat' ? null : (
              <>
                <circle cx={WRITE_X} cy={lane.y} r="10" fill="var(--bg)" />
                <circle
                  cx={WRITE_X}
                  cy={lane.y}
                  r={lane.done ? 6 : 9}
                  fill="none"
                  stroke={colour}
                  strokeWidth={lane.done ? 1.5 : 2.5}
                  opacity={lane.done ? 0.6 : 1}
                />
                {!waits && !lane.done && <circle cx={WRITE_X} cy={lane.y} r="4.5" fill={colour} />}
              </>
            )}
            {Array.from({ length: helpers }, (_, i) => (i / helpers) * Math.PI * 2 - Math.PI / 4).map((a) => (
              <circle
                key={a}
                cx={WRITE_X + Math.cos(a) * ORBIT_R}
                cy={lane.y + Math.sin(a) * ORBIT_R}
                r="2.6"
                fill={colour}
              />
            ))}
            {c && problemCaught(c) && (
              <path
                d={`M${gateX(c) - 5} ${lane.y - 5}l10 10m0 -10l-10 10`}
                stroke="var(--warn)"
                strokeWidth="2.5"
                strokeLinecap="round"
              />
            )}
            {lane.ringX !== undefined && c && <PartsRing lane={lane} x={lane.ringX} />}
            {lane.ringX !== undefined && c?.ships === false && (
              <circle
                cx={Math.max(END_X, lane.ringX + 32)}
                cy={lane.y}
                r="5"
                fill="var(--bg)"
                stroke="var(--ok)"
                strokeWidth="2"
                opacity="0.65"
              />
            )}
          </g>
        );
      })}
    </>
  );
}

export const helpersOf = (lane: Lane) =>
  lane.council || lane.thread?.state === 'waiting' ? 0 : Math.min(6, lane.thread?.helpers ?? 0);

/** A ring in as many parts as the check has: those that passed full, the one at work now breathing. */
function PartsRing({ lane, x }: { lane: Lane; x: number }) {
  const c = lane.change;
  if (!c) return null;
  const tone = c.state === 'waiting' ? 'var(--warn)' : 'var(--ok)';
  const whole = !c.of || c.of > PARTS_MAX;
  const of = whole ? 1 : (c.of ?? 1);
  const done = c.state === 'passed' ? of : (c.done ?? 0);
  const step = RING / of;
  const gap = of > 1 ? 3.4 : 0;
  const arc = (i: number, length: number, props: { opacity?: number; className?: string | undefined }) => (
    <circle
      key={`${i}:${props.opacity ?? 1}`}
      cx={x}
      cy={lane.y}
      r={RING_R}
      fill="none"
      stroke={tone}
      strokeWidth="4"
      strokeDasharray={`${Math.max(0, length - gap)} ${RING}`}
      strokeDashoffset={-(i * step + gap / 2)}
      transform={`rotate(-90 ${x} ${lane.y})`}
      {...props}
    />
  );
  return (
    <g data-ring={lane.stop} data-parts={whole ? undefined : of}>
      <circle cx={x} cy={lane.y} r="15" fill="var(--bg)" />
      {Array.from({ length: of }, (_, i) => arc(i, step, { opacity: 0.22 }))}
      {whole
        ? c.of && arc(0, (RING * done) / c.of, {})
        : Array.from({ length: Math.min(of, done) }, (_, i) => arc(i, step, {}))}
      {c.state === 'running' && !whole && done < of && arc(done, step, { className: f.breathe })}
    </g>
  );
}

/** Whombat's own lane has the assistant's face for a dot. */
export function WhombatDot({ y, dim }: { y: number; dim: boolean }) {
  return (
    <span className={f.whombatDot} style={{ left: WRITE_X, top: y }} data-dim={dim || undefined}>
      <Face size={26} />
    </span>
  );
}

/** The most of what joined today that has room under Joining. */
const JOINED_MAX = 5;
const JOINED_PITCH = 66;

/**
 * What joined today by name, the newest first, under *Joining*, while nothing is on its way there: a day's work keeps
 * the middle of the page company when everything is still being written.
 */
export function JoinedToday({
  v,
  lanes,
  words,
  now,
}: {
  v: DeskFlowsView;
  lanes: readonly Lane[];
  words: Words;
  now: number;
}) {
  const env = useEnv();
  if (lanes.some((l) => l.ringX !== undefined || l.stop === 'release')) return null;
  const today = dayText(now, env.timeZone);
  const joined = changesInOrder(v.ship?.changes ?? []).filter(
    (c) =>
      c.stop === 'out' &&
      c.title &&
      Number.isFinite(parse(c.at)) &&
      dayText(parse(c.at), env.timeZone) === today,
  );
  if (!joined.length) return null;
  return (
    <ul
      className={f.joined}
      aria-label={words.flows.zone.joined}
      style={{ left: STOP_X.join, top: LANES.y + 6, width: STOP_X.out - STOP_X.join - 26 }}
    >
      {joined.slice(0, JOINED_MAX).map((c) => (
        <li key={c.id} style={{ height: JOINED_PITCH }}>
          <b>{c.title}</b>
          <span>
            {[clockText(parse(c.at), env.timeZone, env.locale), c.project].filter(Boolean).join(' · ')}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A moment's day where the screen is, to compare. */
const dayText = (ms: number, timeZone: string | undefined) =>
  new Date(ms).toLocaleDateString('en-CA', timeZone ? { timeZone } : undefined);
