/**
 * The Software page (Whombat software-page.md): software being made, as one journey from left to right.
 *
 * - On top the assistant says in one line how things are, with the one thing that needs the person beside it.
 * - Above the ground the models' tokens stream into the work, a lane each. A ring on the lane moves from Writing to
 *   Checking and Joining as the work gets on, and what is finished leaves at the right: Beta, the phone apps,
 *   Production. A problem a check caught runs back amber.
 * - Under the ground are the rooms of the machines it all runs on. Tapping something shows more of it in their place.
 *
 * The moving lines are one canvas (`FlowsCanvas.tsx`); where nothing may move, the same lines stand still in SVG.
 */

import { type CSSProperties, memo, useCallback, useEffect, useMemo, useState } from 'react';
import { type LiveDot, prefersReducedMotion, RiverCanvas } from './FlowsCanvas';
import { HowItWorks } from './FlowsHow';
import { helpersOf, JoinedToday, LaneAhead, LaneNodes, LaneWords, WhombatDot } from './FlowsLanes';
import { Rooms } from './FlowsMachines';
import { OutNodes, OutWords } from './FlowsOut';
import { MakerMark, Note } from './FlowsParts';
import { type FixOf, type Story, StoryPanel } from './FlowsStory';
import f from './flows.module.css';
import {
  FLOWS_STAGE,
  flowsOf,
  GROUND_Y,
  type Guide,
  LANES,
  LEFT,
  lanesOf,
  MAKER_COLOUR,
  MAKER_NAME,
  MAKERS,
  modelsY,
  PORT_X,
  portHeight,
  r1,
  STOP_X,
  type Stream,
  spotlightNodes,
  tokenStreamsOf,
  WRITE_X,
  weekOf,
  workLinesOf,
  ZONE_Y,
} from './flowsLayout';
import {
  type FlowWords,
  headline,
  type Need,
  needsOf,
  newsText,
  parse,
  shortCount,
  type Words,
  whole,
} from './flowsText';
import { cx, Face, useEnv, useScreenWords } from './parts';
import type { DeskFlowMaker, DeskFlowMakerId, DeskFlowsView } from './types';
import { withChanges } from './wayText';
import { agoText, fillWords, screenNumberText } from './words';

/** What was tapped: a node of the journey, or what needs the person. */
type Tapped = { node: string } | 'needs' | null;

/** A tapped thing's story leaves by itself: the page stays up for days, and nobody may come back to close it. */
const STORY_MS = 60_000;

/**
 * What the assistant was asked to fix, and when: until its thread shows on the page (or this long, when none came) the
 * need says it is on it. Kept while the screen's page lives, also when another page of it is in front.
 */
const ASKED = new Map<string, number>();
const ASKED_MS = 15 * 60_000;

export const FlowsView = memo(function FlowsView({
  v: given,
  pw,
  ph,
}: {
  v: DeskFlowsView;
  pw: number;
  ph: number;
}) {
  const env = useEnv();
  const words = useScreenWords();
  const fw = words.flows;
  const { editing } = env;
  const v = useMemo(() => ({ ...given, ship: withChanges(given.ship) }), [given]);
  const now = Number.isFinite(parse(v.at)) ? parse(v.at) : Date.now();

  const [tapped, setTapped] = useState<Tapped>(null);
  const [how, setHow] = useState(false);
  const [live, setLive] = useState(false);
  // The canvas takes over on the page itself; drawn as HTML alone, reduced or edited, the still lines show.
  useEffect(() => setLive(!editing && !prefersReducedMotion()), [editing]);
  useEffect(() => {
    if (!editing) return;
    setTapped(null);
    setHow(false);
  }, [editing]);
  const close = useCallback(() => {
    setTapped(null);
    setHow(false);
  }, []);
  const open = tapped !== null || how;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another tap starts the minute again
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const timer = window.setTimeout(close, STORY_MS);
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, tapped, how, close]);

  const missing = new Set(v.missing ?? []);
  const down = new Set(v.down ?? []);
  const makers = useMemo(() => new Map(v.makers.map((m) => [m.id, m])), [v.makers]);
  const machines = useMemo(() => (v.machines ?? []).slice(0, 2), [v.machines]);
  const flows = useMemo(() => flowsOf(v), [v]);
  const { lanes, more } = useMemo(() => lanesOf(v, flows), [v, flows]);
  const models = useMemo(() => modelsY(lanes, flows), [lanes, flows]);
  const tokens = useMemo(() => tokenStreamsOf(flows, models, lanes), [flows, models, lanes]);
  const work = useMemo(() => workLinesOf(lanes, v.ship, machines), [lanes, v.ship, machines]);
  const [asked, setAsked] = useState(ASKED.size);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asking the assistant changes what is said of a need
  const needs = useMemo(
    () =>
      needsOf(v, fw, { timeZone: env.timeZone, locale: env.locale }).map(
        (n): Need =>
          n.ask && Date.now() - (ASKED.get(n.ask.once) ?? Number.NEGATIVE_INFINITY) < ASKED_MS
            ? {
                ...n,
                tone: 'calm',
                about: fillWords(fw.need.asked, { assistant: env.assistant }),
                ask: undefined,
              }
            : n,
      ),
    [v, fw, env.timeZone, env.locale, env.assistant, asked],
  );
  const fixOf = (need: Need) => {
    const { ask } = need;
    const onAsk = env.onAskAssistant;
    if (!ask || !onAsk || editing) return undefined;
    return () => {
      ASKED.set(ask.once, Date.now());
      setAsked((n) => n + 1);
      setTapped(null);
      onAsk(ask.text);
    };
  };

  const lane = tapped && tapped !== 'needs' ? lanes.find((l) => l.key === tapped.node) : undefined;
  const maker =
    tapped && tapped !== 'needs' ? v.makers.find((m) => `maker:${m.id}` === tapped.node) : undefined;
  const story: Story | null = lane
    ? { kind: 'lane', lane }
    : maker
      ? { kind: 'maker', maker }
      : tapped === 'needs' && needs.length > 0
        ? { kind: 'needs', needs }
        : null;

  const node = lane?.key ?? (maker && `maker:${maker.id}`);
  const activeNodes = useMemo(() => {
    if (!node) return null;
    const edges = [...tokens, ...work.streams].map((s): [string, string] =>
      // A caught problem comes back to its lane: the lane is still what it hangs on.
      s.kind === 'fix' ? [s.to, s.from] : [s.from, s.to],
    );
    return spotlightNodes(node, edges);
  }, [node, tokens, work]);
  const dim = (key: string) => !!activeNodes && !activeNodes.has(key);

  // The roots go down to the machines' rooms: not while something else is told there.
  const hasStory = !!story;
  const streams = useMemo(
    () => [...tokens, ...work.streams.filter((s) => !hasStory || s.kind !== 'root')],
    [tokens, work, hasStory],
  );
  const dots = useMemo<LiveDot[]>(
    () =>
      lanes.flatMap((l): LiveDot[] => {
        const base = { key: l.key, node: l.key, x: WRITE_X, y: l.y, who: l.who ?? 'other' };
        if (l.thread?.state === 'waiting') return [{ ...base, kind: 'waits', n: 0 }];
        const n = helpersOf(l);
        return n ? [{ ...base, kind: 'helpers', n }] : [];
      }),
    [lanes],
  );

  const tap = (next: string) =>
    setTapped((was) => (was && was !== 'needs' && was.node === next ? null : { node: next }));
  const scale = Math.min(pw / FLOWS_STAGE.width, ph / FLOWS_STAGE.height);
  const stage: CSSProperties = {
    width: FLOWS_STAGE.width,
    height: FLOWS_STAGE.height,
    transform: `translate(${(pw - FLOWS_STAGE.width * scale) / 2}px, ${(ph - FLOWS_STAGE.height * scale) / 2}px) scale(${scale})`,
  };
  const noBuilds = !v.ship;

  return (
    <div
      className={f.page}
      data-flows=""
      data-still={editing ? '' : undefined}
      data-canvas-live={live || undefined}
      data-alert={needs.some((n) => n.tone === 'bad') ? 'bad' : undefined}
    >
      <div className={f.stage} style={stage}>
        <div className={f.backdrop} aria-hidden="true">
          <Lights v={v} models={models} />
          <Ground />
        </div>
        <Top
          v={v}
          needs={needs}
          fixOf={fixOf}
          onNeeds={editing ? undefined : () => setTapped('needs')}
          words={words}
          now={now}
        />

        <Zones
          v={v}
          more={more}
          finished={lanes.length > 0 && lanes.every((l) => l.done)}
          down={down}
          onHow={editing || noBuilds ? undefined : () => setHow(true)}
          fw={fw}
        />

        {v.makers.length > 0 ? (
          MAKERS.map((id) => (
            <Model
              key={id}
              who={id}
              m={makers.get(id)}
              y={models[id]}
              flows={tokens.filter((s) => s.colour === id).length}
              dim={dim(`maker:${id}`)}
              onSelect={editing || !makers.has(id) ? undefined : () => tap(`maker:${id}`)}
              fw={fw}
            />
          ))
        ) : (
          <Note
            text={missing.has('models') ? fw.missing.models : fw.down.models}
            down={!missing.has('models')}
            style={{ left: LEFT, top: LANES.y + 12, width: 216, height: LANES.h - 24 }}
          />
        )}

        {lanes.length === 0 && (
          <Note
            text={missing.has('code') ? fw.missing.code : down.has('code') ? fw.down.code : fw.noThreads}
            down={!missing.has('code') && down.has('code')}
            quiet={!missing.has('code') && !down.has('code')}
            style={{ left: WRITE_X, top: LANES.y + 12, width: 440, height: LANES.h - 24 }}
          />
        )}

        <svg
          className={f.wires}
          viewBox={`0 0 ${FLOWS_STAGE.width} ${FLOWS_STAGE.height}`}
          width={FLOWS_STAGE.width}
          height={FLOWS_STAGE.height}
          aria-hidden="true"
        >
          <Guides guides={work.guides.filter((g) => !hasStory || g.kind !== 'root')} dim={dim} />
          <StillLines streams={streams} />
        </svg>
        <RiverCanvas
          streams={streams}
          dots={dots}
          activeNodes={activeNodes}
          still={!live}
          className={f.canvas}
        />
        <svg
          className={f.nodes}
          viewBox={`0 0 ${FLOWS_STAGE.width} ${FLOWS_STAGE.height}`}
          width={FLOWS_STAGE.width}
          height={FLOWS_STAGE.height}
          aria-hidden="true"
        >
          <LaneNodes lanes={lanes} dimmed={dim} live={live} />
          {v.ship && <OutNodes ship={v.ship} dim={dim('beta')} />}
        </svg>

        {lanes.map((l) => (
          <LaneWords
            key={l.key}
            lane={l}
            v={v}
            dim={dim(l.key)}
            selected={l.key === lane?.key}
            onSelect={editing || l.done || l.key === 'whombat' ? undefined : () => tap(l.key)}
            words={words}
            now={now}
          />
        ))}
        {lanes.map((l) =>
          l.key === 'whombat' ? (
            <WhombatDot key={l.key} y={l.y} dim={dim(l.key)} />
          ) : (
            l.change && <LaneAhead key={l.key} lane={l} at={v.at} dim={dim(l.key)} words={words} />
          ),
        )}

        {v.ship && !v.locked && <JoinedToday v={v} lanes={lanes} words={words} now={now} />}
        {v.ship ? (
          <OutWords ship={v.ship} at={v.at} dim={dim} fw={fw} />
        ) : (
          <Note
            text={missing.has('builds') ? fw.missing.builds : fw.down.builds}
            down={!missing.has('builds')}
            style={{ left: 850, top: LANES.y + 12, width: 382, height: LANES.h - 24 }}
          />
        )}

        {story ? (
          <StoryPanel story={story} words={words} now={now} onClose={close} fixOf={fixOf} />
        ) : (
          <Rooms v={v} machines={machines} words={words} />
        )}
        {how && <HowItWorks v={v} words={fw} onClose={() => setHow(false)} />}
      </div>
    </div>
  );
});

/* The ground and the light ----------------------------------------------------------------------------------------- */

const HILLS = `M0 ${GROUND_Y + 5}C116 ${GROUND_Y - 8} 203 ${GROUND_Y + 2} 320 ${GROUND_Y}S543 ${GROUND_Y + 11} 678 ${GROUND_Y + 4}S930 ${GROUND_Y - 9} 1056 ${GROUND_Y}S1192 ${GROUND_Y + 7} 1240 ${GROUND_Y}`;

function Ground() {
  return (
    <svg className={f.ground} viewBox={`0 0 ${FLOWS_STAGE.width} ${FLOWS_STAGE.height}`} role="presentation">
      <path className={f.earth} d={`${HILLS}V${FLOWS_STAGE.height}H0Z`} />
      <path className={f.horizon} d={HILLS} />
    </svg>
  );
}

/** A soft pool of light behind each model that answers. */
function Lights({ v, models }: { v: DeskFlowsView; models: Readonly<Record<DeskFlowMakerId, number>> }) {
  return (
    <>
      {v.makers
        .filter((m) => (m.rate ?? 0) >= 0.5)
        .map((m) => (
          <span
            key={m.id}
            className={f.light}
            style={
              {
                top: models[m.id],
                '--flow': MAKER_COLOUR[m.id],
                '--size': `${Math.round(2 * Math.min(210, 90 + 18 * Math.log2(Math.max(1, m.rate ?? 1))))}px`,
              } as CSSProperties
            }
          />
        ))}
    </>
  );
}

/* The top --------------------------------------------------------------------------------------------------------- */

function Top({
  v,
  needs,
  onNeeds,
  fixOf,
  words,
  now,
}: {
  v: DeskFlowsView;
  needs: readonly Need[];
  onNeeds?: (() => void) | undefined;
  fixOf: FixOf;
  words: Words;
  now: number;
}) {
  const env = useEnv();
  const fw = words.flows;
  const need = needs[0];
  const fix = need && fixOf(need);
  const say = headline(v, fw, env.assistant);
  const waits = v.threads.some((t) => t.state === 'waiting');
  const busy =
    v.threads.length > 0 ||
    (v.more ?? 0) > 0 ||
    !!v.whombat?.active ||
    (v.ship?.changes ?? []).some((c) => c.state === 'running') ||
    v.ship?.release.candidate?.state === 'running';
  const mood = waits
    ? 'needs'
    : v.ship?.release.candidate?.state === 'failed'
      ? 'sorry'
      : busy
        ? 'working'
        : 'asleep';
  const newsAt = parse(v.news?.at);
  const news = v.news && newsText(v.news, fw, env.locale);
  const ago = Number.isFinite(newsAt)
    ? now - newsAt < 60_000
      ? fw.justNow
      : fillWords(fw.ago, { ago: agoText(newsAt, now, env.locale) })
    : '';
  const done = v.done ?? 0;
  const under = news
    ? `${ago ? `${ago.charAt(0).toUpperCase()}${ago.slice(1)}: ` : ''}${news}`
    : done
      ? done === 1
        ? fw.head.finishedOne
        : fillWords(fw.head.finishedMany, { n: done })
      : '';
  return (
    <>
      <span className={f.dusty} data-mood={mood}>
        {env.renderFigure ? env.renderFigure(78, mood) : <Face size={64} />}
      </span>
      <div className={f.say}>
        <b>{say}</b>
        <span data-news={v.news?.kind}>{under}</span>
      </div>
      {need && (
        <div className={f.need} data-tone={need.tone} data-need={need.key}>
          {/* With something to press for it, the words themselves open the rest. */}
          {onNeeds && fix && (
            <button type="button" className={f.hit} aria-label={need.title} onClick={onNeeds} />
          )}
          <div>
            <b>{need.title}</b>
            <span>
              {[need.about, needs.length > 1 ? fillWords(fw.need.more, { n: needs.length - 1 }) : '']
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
          {onNeeds && (
            <button type="button" className={f.needDo} onClick={fix ?? onNeeds}>
              {fix ? fillWords(fw.need.fix, { assistant: env.assistant }) : fw.need.show}
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** The stops above the lanes, each with today's number. */
function Zones({
  v,
  more,
  finished,
  down,
  onHow,
  fw,
}: {
  v: DeskFlowsView;
  more: number;
  finished: boolean;
  down: ReadonlySet<string>;
  onHow?: (() => void) | undefined;
  fw: FlowWords;
}) {
  const today = v.ship?.today;
  const z = fw.zone;
  const hidden = (v.more ?? 0) + more;
  const zone = (
    x: number,
    end: number,
    name: string,
    parts: (string | undefined | false)[],
    warn?: string,
  ) => (
    <div key={name} className={f.zone} style={{ left: x, top: ZONE_Y, maxWidth: end - x - 8 }}>
      <b>{name}</b>
      {warn ? <span className={f.warnText}>{warn}</span> : parts.filter(Boolean).join(', ')}
    </div>
  );
  const day = (n: number | undefined) => (n ? fillWords(z.today, { n }) : undefined);
  const stops = !!v.ship && !finished;
  return (
    <>
      {v.makers.length > 0 && down.has('models') && (
        <div className={cx(f.zone, f.warnText)} style={{ left: LEFT, top: ZONE_Y }}>
          {fw.down.models}
        </div>
      )}
      {(v.threads.length > 0 || !(v.missing ?? []).includes('code')) &&
        zone(
          STOP_X.write,
          stops ? STOP_X.check - 14 : STOP_X.out,
          finished ? z.finished : z.writing,
          finished
            ? []
            : [
                hidden > 0 && fillWords(z.more, { n: hidden }),
                !!v.done && fillWords(z.finishedToday, { n: v.done }),
              ],
          down.has('code') && v.threads.length > 0 ? fw.down.code : undefined,
        )}
      {stops && (
        <>
          {zone(
            STOP_X.check,
            down.has('builds') ? STOP_X.out : STOP_X.join - 14,
            z.checking,
            [day(today?.checked), today?.caught ? fillWords(z.caught, { n: today.caught }) : undefined],
            down.has('builds') ? fw.down.builds : undefined,
          )}
          {!down.has('builds') && zone(STOP_X.join, STOP_X.out - 14, z.joining, [day(today?.joined)])}
        </>
      )}
      {v.ship && zone(STOP_X.out, 1144, z.out, [day(today?.released)])}
      {stops &&
        [STOP_X.check, STOP_X.join, STOP_X.out].map((x) => (
          <span key={x} className={f.divide} style={{ left: x - 18, top: ZONE_Y + 2, height: 424 }} />
        ))}
      {onHow && (
        <button type="button" className={f.how} style={{ top: ZONE_Y - 12 }} onClick={onHow} data-how="">
          {fw.way.how}
        </button>
      )}
    </>
  );
}

/* A model --------------------------------------------------------------------------------------------------------- */

const RING_R = 29;
const RING = 2 * Math.PI * RING_R;

/** A model: its mark in a ring as full as its week, its tokens a second, and the port its streams leave by. */
function Model({
  who,
  m,
  y,
  flows,
  dim,
  onSelect,
  fw,
}: {
  who: DeskFlowMakerId;
  m: DeskFlowMaker | undefined;
  y: number;
  flows: number;
  dim: boolean;
  onSelect?: (() => void) | undefined;
  fw: FlowWords;
}) {
  const { locale } = useEnv();
  const name = m?.name ?? MAKER_NAME[who];
  const week = weekOf(m);
  const rate = m?.rate ?? 0;
  const on = rate >= 0.5;
  const share = week ? Math.max(0, Math.min(1, week.left / (week.of * 100))) : 0;
  // One subscription nearly used up hides in what is left of them all together.
  const nearly =
    week?.tone === undefined
      ? (m?.limits ?? []).find((l) => (m?.limits?.length ?? 0) > 1 && (l.tone === 'warn' || l.tone === 'bad'))
      : undefined;
  const left = week && fillWords(fw.weekLeft, { pct: screenNumberText(week.left, locale) });
  return (
    <div
      className={f.model}
      style={{ left: LEFT, top: y, '--flow': MAKER_COLOUR[who] } as CSSProperties}
      data-maker={who}
      data-live={flows > 0 || undefined}
      data-idle={(!on && flows === 0) || undefined}
      data-tone={week?.tone}
      data-dim={dim || undefined}
    >
      {onSelect && <button type="button" className={f.hit} aria-label={name} onClick={onSelect} />}
      <span
        className={f.ring}
        role="img"
        aria-label={
          week
            ? fillWords(fw.weekLeftOf, {
                pct: screenNumberText(week.left, locale),
                max: screenNumberText(week.of * 100, locale),
              })
            : name
        }
      >
        <svg viewBox="0 0 64 64" aria-hidden="true">
          <circle className={f.ringTrack} cx="32" cy="32" r={RING_R} />
          {week && (
            <circle
              className={f.ringLeft}
              cx="32"
              cy="32"
              r={RING_R}
              strokeDasharray={`${r1(RING * share)} ${r1(RING)}`}
              transform="rotate(-90 32 32)"
            />
          )}
        </svg>
        <MakerMark who={who} name={name} size={30} />
        {nearly && (
          <i
            className={f.nearly}
            role="img"
            aria-label={fillWords(fw.nearlyOut, {
              label: nearly.label,
              pct: screenNumberText(Math.max(0, 100 - Math.round(nearly.pct)), locale),
            })}
          >
            !
          </i>
        )}
      </span>
      <span className={f.modelWords}>
        {on ? (
          <b>
            {rate >= 10_000 ? shortCount(rate, locale) : whole(rate, locale)}
            <small>{fw.totalUnit}</small>
          </b>
        ) : (
          <b>{name}</b>
        )}
        <span>{on ? [name, left].filter(Boolean).join(' · ') : (left ?? fw.quiet)}</span>
      </span>
      {flows > 0 && (
        <i className={f.port} style={{ left: PORT_X - LEFT, height: portHeight(flows) }} aria-hidden="true" />
      )}
    </div>
  );
}

/* The lines standing still ---------------------------------------------------------------------------------------- */

function Guides({ guides, dim }: { guides: readonly Guide[]; dim: (node: string) => boolean }) {
  return (
    <>
      {guides.map((g) => (
        <path
          key={g.key}
          className={g.kind === 'root' ? f.root : f.ahead}
          d={g.d}
          data-guide={g.kind}
          opacity={dim(g.node) ? 0.25 : undefined}
        />
      ))}
    </>
  );
}

/** Each line at rest, with a dash along it that steps where the screen asks for less motion. */
function StillLines({ streams }: { streams: readonly Stream[] }) {
  return (
    <g className={f.still}>
      {streams.map((s) => (
        <g
          key={s.key}
          data-stream={s.kind}
          data-from={s.from}
          data-to={s.to}
          style={
            {
              '--flow':
                s.colour === 'ok' || s.colour === 'warn' ? `var(--${s.colour})` : MAKER_COLOUR[s.colour],
            } as CSSProperties
          }
        >
          <path className={cx(f.track, s.kind === 'wait' && f.trackWaits)} d={s.d} />
          {s.kind !== 'root' && (
            <path
              className={f.dash}
              d={s.d}
              pathLength={100}
              strokeDashoffset={Math.round(12 - 112 * s.phase)}
              style={{ animationDelay: `${-Math.round(s.phase * 180) / 100}s` }}
            />
          )}
        </g>
      ))}
    </g>
  );
}
