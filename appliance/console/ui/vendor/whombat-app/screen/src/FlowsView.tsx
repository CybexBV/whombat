/**
 * The Software screen. Cards and canvases share the same rows so each animated hand-off points at its change.
 * The widget uses the screen’s existing top bar, scaling the drawing as a whole on other displays.
 */

import { type CSSProperties, memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlowRiverCanvas,
  type MomentBatch,
  prefersReducedMotion,
  SparkCanvas,
  type Spotlight,
  type WayVisuals,
} from './FlowsCanvas';
import { Council } from './FlowsCouncil';
import { Machines } from './FlowsMachines';
import { MakerMark, Note } from './FlowsParts';
import { Ship, ShipLabel, shipFailed } from './FlowsShip';
import { HowItWorks, stopsLit, threadChanges, Way, WayLabel } from './FlowsWay';
import f from './flows.module.css';
import {
  activeCouncilsOf,
  CODE_W,
  CODE_X,
  councilLeadId,
  councilStateOf,
  DASH_SECONDS,
  FLOWS_STAGE,
  type Flow,
  type FlowStream,
  type FlowTo,
  FULL_H,
  flowsOf,
  LABEL_Y,
  LEFT,
  MAIN_H,
  MAKER_COLOUR,
  MAKER_H,
  MAKER_NAME,
  MAKER_W,
  MAKERS,
  makerY,
  NOW_H,
  NOW_Y,
  PILL_W,
  PILL_X,
  pageLayout,
  RAIL_X,
  r1,
  restingBench,
  SHIP_W,
  SHIP_X,
  STAGE_W,
  seatOrder,
  spotlightNodes,
  streamsOf,
  UPPER_Y,
  type WayStream,
  wayStreamsOf,
  weekOf,
} from './flowsLayout';
import { changeBeadTone, diffWayMoments, type WayMoment } from './flowsMoments';
import {
  elapsed,
  type FlowWords,
  newsText,
  nowSentence,
  parse,
  shortCount,
  type Words,
  whole,
} from './flowsText';
import { cx, Face, keyed, Mark, useEnv, useScreenWords } from './parts';
import type {
  DeskFlowDoing,
  DeskFlowDone,
  DeskFlowMaker,
  DeskFlowMakerId,
  DeskFlowSeat,
  DeskFlowsView,
  DeskFlowThread,
  DeskFlowTrailPart,
} from './types';
import {
  appTone,
  type ChangeLook,
  changeLook,
  changesInOrder,
  outToday,
  releaseLook,
  wayAlert,
  wayHeading,
} from './wayText';
import { agoText, clockText, fillWords, screenNumberText } from './words';

const WHOMBAT = 'Whombat';

export const FlowsView = memo(function FlowsView({
  v,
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

  const [spotlight, setSpotlight] = useState<Spotlight>(null);
  const [selectedCouncilKey, setSelectedCouncilKey] = useState<string | null>(null);
  const [canvasReady, setCanvasReady] = useState(false);
  const [how, setHow] = useState(false);
  const [momentBatch, setMomentBatch] = useState<MomentBatch>({ seq: 0, items: [] });
  const [countPop, setCountPop] = useState<readonly [number, number, number, number]>([0, 0, 0, 0]);
  const prevViewRef = useRef<DeskFlowsView | null>(null);

  const now = Number.isFinite(parse(v.at)) ? parse(v.at) : Date.now();

  // With the changes on their way, only what needs people is red: a problem a check caught is amber.
  const way = v.ship?.changes ? v.ship : undefined;

  // “How it works” closes with Escape, and isn't there while the page is edited.
  useEffect(() => {
    if (!how) return;
    if (env.editing) {
      setHow(false);
      return;
    }
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHow(false);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [how, env.editing]);

  // Mark GPU canvas active on mount (client-only) so SSR/reduced-motion/editing keep static SVG guide paths visible.
  useEffect(() => {
    setCanvasReady(!env.editing && !prefersReducedMotion());
  }, [env.editing]);

  // Diff consecutive live snapshots to fire one-off transition moments (never on first mount or while editing).
  useEffect(() => {
    if (env.editing) {
      prevViewRef.current = v;
      return;
    }
    const moments = diffWayMoments(prevViewRef.current, v);
    prevViewRef.current = v;
    if (moments.length === 0) return;

    const canvasItems: Exclude<WayMoment, { kind: 'count' }>[] = [];
    const counts: Extract<WayMoment, { kind: 'count' }>[] = [];
    for (const item of moments) {
      if (item.kind === 'count') counts.push(item);
      else canvasItems.push(item);
    }
    if (canvasItems.length > 0) {
      setMomentBatch((prev) => ({ seq: prev.seq + 1, items: canvasItems }));
    }
    if (counts.length > 0) {
      setCountPop((prev) => {
        const next: [number, number, number, number] = [prev[0], prev[1], prev[2], prev[3]];
        for (const c of counts) next[c.which] += 1;
        return next;
      });
    }
  }, [v, env.editing]);

  const scale = Math.min(pw / FLOWS_STAGE.width, ph / FLOWS_STAGE.height);
  const stageStyle: CSSProperties = {
    width: FLOWS_STAGE.width,
    height: FLOWS_STAGE.height,
    transform: `translate(${(pw - FLOWS_STAGE.width * scale) / 2}px, ${(ph - FLOWS_STAGE.height * scale) / 2}px) scale(${scale})`,
  };

  const activeCouncils = useMemo(() => activeCouncilsOf(v), [v]);
  const councilIndex = useMemo(() => {
    if (activeCouncils.length === 0) return 0;
    if (!selectedCouncilKey) return 0;
    const found = activeCouncils.findIndex((c) => (c.thread ?? c.topic) === selectedCouncilKey);
    return found >= 0 ? found : 0;
  }, [activeCouncils, selectedCouncilKey]);
  const shownCouncil = activeCouncils[councilIndex];

  const missing = useMemo(() => new Set(v.missing ?? []), [v.missing]);
  const down = useMemo(() => new Set(v.down ?? []), [v.down]);
  const makersById = useMemo(() => new Map(v.makers.map((m) => [m.id, m])), [v.makers]);
  const seats = useMemo(
    () => (shownCouncil ? seatOrder(shownCouncil.seats) : restingBench(v.makers)),
    [shownCouncil, v.makers],
  );
  const flows = useMemo(() => flowsOf(v, seats, shownCouncil), [v, seats, shownCouncil]);

  const showDonePanel = !v.locked && (v.doneList?.length ?? 0) > 0 && v.threads.length <= 2;
  const showWhombat = !!v.whombat?.active || flows.some((x) => x.to === 'whombat' || x.to === 'elsewhere');
  const wentOut = useMemo(
    () => (way ? outToday(way.changes ?? [], now, env.timeZone) : []),
    [way, now, env.timeZone],
  );
  const mid = useMemo(
    () => pageLayout(v.threads, showDonePanel, way?.changes, showWhombat, wentOut.length),
    [v.threads, showDonePanel, way?.changes, showWhombat, wentOut.length],
  );
  const threadRowMap = useMemo(() => new Map(mid.threads.map((r) => [r.id, r])), [mid.threads]);

  const streams = useMemo(
    () =>
      streamsOf(
        flows,
        (who) => {
          if (!makersById.has(who)) return undefined;
          const idx = MAKERS.indexOf(who);
          return idx < 0 ? undefined : makerY(idx).cy;
        },
        (flow) => {
          if (flow.to === 'council') {
            if (!shownCouncil) return undefined;
            // At the height of the elders' heads, so the streams from the models above drop no further than needed.
            return { at: 'council', kind: 'council', y: mid.council.y + 64 };
          }
          if (flow.to === 'whombat') {
            return { at: 'whombat', kind: 'whombat', y: mid.whombat.y + mid.whombat.h / 2 };
          }
          if (flow.to === 'elsewhere') return undefined;
          const row = threadRowMap.get(flow.to.slice(4));
          return row ? { at: flow.to, kind: 'thread', y: row.y + row.h / 2 } : undefined;
        },
      ),
    [flows, makersById, shownCouncil, mid.council, mid.whombat, threadRowMap],
  );

  const inflowOf = (to: FlowTo) =>
    flows.filter((x) => x.to === to).sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0));
  const whombatIn = inflowOf('whombat');
  const elsewhereIn = inflowOf('elsewhere');
  const councilIn = inflowOf('council');

  const totalRate = v.makers.reduce((sum, m) => sum + (m.rate ?? 0), 0);
  const measured = v.makers.some((m) => m.rate !== undefined);
  const noThreads = v.threads.length === 0;
  const hasMakers = v.makers.length > 0;
  const failedBuild = way ? wayAlert(way) : shipFailed(v.ship);
  const journey = way ? mid.journey : undefined;
  const pills = journey?.pills ?? [];
  // A finished job can still be in the feed after it leaves the visible rows.
  useEffect(() => {
    if (!spotlight) return;
    if (
      (spotlight.type === 'thread' && !threadRowMap.has(spotlight.id)) ||
      (spotlight.type === 'change' && !pills.some(({ change }) => change.id === spotlight.id)) ||
      (spotlight.type === 'whombat' && !showWhombat) ||
      (spotlight.type === 'maker' && !hasMakers) ||
      ((spotlight.type === 'release' || spotlight.type === 'app') && !way)
    )
      setSpotlight(null);
  }, [spotlight, threadRowMap, pills, showWhombat, hasMakers, way]);
  const wayVisuals = useMemo<WayVisuals | null>(() => {
    if (!way || !journey) return null;
    const cand = way.release.candidate;
    const rel = releaseLook(way, fw, { now, timeZone: env.timeZone, locale: env.locale });
    const relPct = rel.pct ?? (rel.tone === 'done' ? 100 : undefined);
    const relRunning = cand?.state === 'running';
    const relTone: WayVisuals['release']['tone'] = rel.tone === 'fix' ? 'wait' : rel.tone;
    const cargo = (way.changes ?? [])
      .filter((c) => c.stop === 'release' && c.ships !== false)
      .slice(0, 4)
      .map((c) => changeBeadTone(c, v.threads));
    const lit = stopsLit(way);
    const stops = journey.stops;
    return {
      pills: journey.pills.map(({ change: c, y, h }) => ({
        id: c.id,
        box: { x: PILL_X, y, w: PILL_W, h },
        bar: { x: PILL_X + 12, y: y + h - 4, w: PILL_W - 24, h: 2 },
        stop: c.stop,
        state: c.state,
        done: c.done,
        of: c.of,
        who: changeBeadTone(c, v.threads),
      })),
      track: {
        x: RAIL_X,
        stops: [stops.check, stops.join, stops.release, stops.out],
        lit: [lit.join, lit.release, lit.out],
      },
      release: {
        tone: relTone,
        pct: relPct,
        running: relRunning,
        cargo,
        bar: journey.releaseBar,
        box: journey.release,
      },
      apps: (['android', 'ios'] as const).map((platform) => {
        const app = way.apps.find((a) => a.platform === platform);
        const rawTone = app ? appTone(app.job) : 'idle';
        const tone: WayVisuals['apps'][number]['tone'] = rawTone === 'fix' ? 'wait' : rawTone;
        const running = app?.job.state === 'running';
        const pct = !app
          ? 0
          : app.job.state === 'passed'
            ? 100
            : Math.max(0, Math.min(100, app.job.progress ?? (running ? 38 : 0)));
        const { box, bar } = journey.apps[platform];
        return { platform, tone, pct, running, box, bar };
      }),
      beta: {
        dot: journey.betaDot,
        box: { x: journey.out.x, y: journey.out.y, w: journey.out.w / 2, h: 20 },
      },
    };
  }, [way, journey, fw, now, env.timeZone, env.locale, v.threads]);
  const wayStreams = useMemo(
    () =>
      wayStreamsOf({
        threadRows: threadRowMap,
        way,
        journey,
      }),
    [threadRowMap, way, journey],
  );
  const { shownCouncilLeadId, councilLinks } = useMemo(() => {
    const links = new Map<string, ThreadCouncilLink>();
    let shownId: string | undefined;
    for (let i = 0; i < activeCouncils.length; i++) {
      const c = activeCouncils[i];
      if (!c) continue;
      const leadId = councilLeadId(c, v.threads);
      if (!leadId) continue;
      if (i === councilIndex) {
        shownId = leadId;
        const st = councilStateOf(c);
        links.set(leadId, {
          shown: true,
          tone: st.tone,
          wrapping: st.wrapping,
          round: c.round,
          index: i,
          count: activeCouncils.length,
          seats: seatOrder(c.seats),
        });
      } else if (!links.has(leadId)) {
        links.set(leadId, { shown: false, index: i, count: activeCouncils.length });
      }
    }
    return { shownCouncilLeadId: shownId, councilLinks: links };
  }, [activeCouncils, councilIndex, v.threads]);
  const threadOut = useMemo(() => {
    const map = new Map<string, 'ok' | 'fix' | 'wait'>();
    for (const s of wayStreams) {
      const rowNode = s.nodes.find((n) => n.startsWith('row:'));
      if (!rowNode) continue;
      const id = rowNode.slice(4);
      if (s.kind === 'fix') {
        map.set(id, 'fix');
      } else if (s.kind === 'wait') {
        map.set(id, 'wait');
      } else if (s.kind === 'check' || s.kind === 'join') {
        map.set(id, 'ok');
      }
    }
    return map;
  }, [wayStreams]);
  const chips = useMemo(
    () =>
      way
        ? threadChanges(way, fw, { now, timeZone: env.timeZone, locale: env.locale })
        : new Map<string, ChangeLook>(),
    [way, fw, now, env.timeZone, env.locale],
  );
  const busy = v.threads.some((t) => t.state !== 'waiting') || !!v.council || totalRate >= 0.5;

  const toggleSpotlight = (next: Exclude<Spotlight, null>) => {
    if (env.editing) return;
    setSpotlight((prev) => {
      if (!prev || prev.type !== next.type) return next;
      if ('id' in prev && 'id' in next && prev.id !== next.id) return next;
      if ('platform' in prev && 'platform' in next && prev.platform !== next.platform) return next;
      return null;
    });
  };

  const selectThread = (threadId: string) => {
    const owned = activeCouncils.find((c) => c.thread === threadId);
    if (owned) setSelectedCouncilKey(owned.thread ?? owned.topic);
    toggleSpotlight({ type: 'thread', id: threadId });
  };

  const nextCouncil = () => {
    if (env.editing || activeCouncils.length < 2) return;
    const next = activeCouncils[(councilIndex + 1) % activeCouncils.length];
    if (next) setSelectedCouncilKey(next.thread ?? next.topic);
  };

  // End-to-end directional tap tracing across makers, threads, Whombat, council, changes, release and phone apps.
  const activeNodes = useMemo(() => {
    if (!spotlight) return null;
    const start =
      spotlight.type === 'maker'
        ? `maker:${spotlight.id}`
        : spotlight.type === 'thread'
          ? `row:${spotlight.id}`
          : spotlight.type === 'change'
            ? `change:${spotlight.id}`
            : spotlight.type === 'app'
              ? `app:${spotlight.platform}`
              : spotlight.type;
    const edges: [string, string][] = [];
    for (const s of streams) edges.push([`maker:${s.who}`, s.at]);
    if (shownCouncilLeadId && threadRowMap.has(shownCouncilLeadId)) {
      edges.push([`row:${shownCouncilLeadId}`, 'council']);
    }
    for (const s of wayStreams) {
      if (s.kind === 'release' || s.kind === 'app') continue;
      const from = s.nodes[0];
      const to = s.nodes[1];
      if (from && to) edges.push([from, to]);
    }
    if (way) {
      for (const c of way.changes ?? []) {
        if (c.thread && threadRowMap.has(c.thread)) edges.push([`row:${c.thread}`, `change:${c.id}`]);
        if (c.stop === 'release' && c.ships !== false) edges.push([`change:${c.id}`, 'release']);
      }
      // The release goes out to the phones too.
      edges.push(['release', 'app:android'], ['release', 'app:ios']);
    }
    return spotlightNodes(start, edges);
  }, [spotlight, streams, wayStreams, way, threadRowMap, shownCouncilLeadId]);

  const ambientStyle: CSSProperties = {
    '--glow-claude': (makersById.get('claude')?.rate ?? 0) >= 0.5 ? '0.13' : '0.02',
    '--glow-openai': (makersById.get('openai')?.rate ?? 0) >= 0.5 ? '0.10' : '0.015',
    '--glow-gemini': (makersById.get('gemini')?.rate ?? 0) >= 0.5 ? '0.12' : '0.015',
    '--glow-council': v.council ? '0.11' : '0.025',
    '--glow-way': wayStreams.some((s) => s.tone === 'ok') ? '0.065' : '0.015',
  } as CSSProperties;

  return (
    <div
      className={f.page}
      data-flows=""
      data-still={env.editing ? '' : undefined}
      data-canvas-live={canvasReady || undefined}
      data-alert={failedBuild ? 'bad' : undefined}
      data-calm={!busy ? 'true' : undefined}
    >
      <div className={f.stage} style={{ ...stageStyle, ...ambientStyle }}>
        <div className={f.ambientBg} aria-hidden="true" />
        <div className={f.ambientGrid} aria-hidden="true" />

        {/* 1. Top live pulse strip */}
        <PulseStrip
          v={v}
          way={way}
          councilTopic={shownCouncil?.topic}
          spotlight={spotlight}
          onClear={() => setSpotlight(null)}
          failed={failedBuild}
          words={words}
          now={now}
          locale={env.locale}
        />

        {/* 2. Left column: AI Models */}
        <div className={f.label} style={{ left: LEFT, top: LABEL_Y, width: MAKER_W }}>
          {fw.models}
          {hasMakers && down.has('models') ? (
            <em className={f.downText}>{fw.down.models}</em>
          ) : measured ? (
            <em className={f.labelRight}>
              {whole(totalRate, env.locale)} {fw.totalUnit}
            </em>
          ) : null}
        </div>
        {hasMakers ? (
          MAKERS.map((id, i) => {
            const maker = makersById.get(id);
            const live = streams.some((s) => s.who === id);
            const dim = activeNodes ? !activeNodes.has(`maker:${id}`) : false;
            return (
              <MakerCard
                key={id}
                who={id}
                m={maker}
                threads={v.threads.filter((t) => t.who === id)}
                top={makerY(i).y}
                height={MAKER_H}
                live={live}
                dim={dim}
                still={env.editing}
                onSelect={env.editing ? undefined : () => toggleSpotlight({ type: 'maker', id })}
                words={fw}
                locale={env.locale}
              />
            );
          })
        ) : (
          <Note
            text={missing.has('models') ? fw.missing.models : fw.down.models}
            down={!missing.has('models')}
            style={{ left: LEFT, top: UPPER_Y, width: MAKER_W, height: MAIN_H }}
          />
        )}

        {/* 3. Middle column: T3 Code + Whombat + Council Chamber (+ calm Done Today) */}
        <div className={f.label} style={{ left: CODE_X, top: LABEL_Y, width: CODE_W }}>
          <Mark mark="t3code" name="T3 Code" size={14} />
          T3 Code
          {!noThreads && (
            <em className={cx(f.labelRight, down.has('code') && f.downText)}>
              {down.has('code')
                ? fw.down.code
                : codeLine(v, Math.max(0, v.threads.length - mid.threads.length), fw)}
            </em>
          )}
        </div>

        {mid.threads.map((placed) => {
          const thread = v.threads.find((t) => t.id === placed.id);
          if (!thread) return null;
          return (
            <ThreadRow
              key={thread.id}
              t={thread}
              top={placed.y}
              height={placed.h}
              compact={mid.compact}
              inflow={inflowOf(`row:${thread.id}`)}
              outTone={threadOut.get(thread.id)}
              councilLink={councilLinks.get(thread.id)}
              dim={activeNodes ? !activeNodes.has(`row:${thread.id}`) : false}
              locked={v.locked === true}
              change={chips.get(thread.id)}
              onSelect={env.editing ? undefined : () => selectThread(thread.id)}
              words={words}
              now={now}
              locale={env.locale}
              assistant={env.assistant}
            />
          );
        })}

        {mid.note && (
          <Note
            text={missing.has('code') ? fw.missing.code : down.has('code') ? fw.down.code : fw.noThreads}
            sub={
              !missing.has('code') && !down.has('code') && v.done && !mid.done
                ? fillWords(fw.doneToday, { n: v.done })
                : undefined
            }
            down={!missing.has('code') && down.has('code')}
            quiet={!missing.has('code') && !down.has('code')}
            style={{ left: CODE_X, top: mid.note.y, width: CODE_W, height: mid.note.h }}
          />
        )}

        {showWhombat && (
          <WhombatCard
            v={v}
            whombatIn={whombatIn}
            elsewhereIn={elsewhereIn}
            box={mid.whombat}
            dim={activeNodes ? !activeNodes.has('whombat') : false}
            onSelect={env.editing ? undefined : () => toggleSpotlight({ type: 'whombat' })}
            words={fw}
            locale={env.locale}
          />
        )}

        <Council
          v={v}
          council={shownCouncil}
          councilIndex={councilIndex}
          councilCount={activeCouncils.length}
          onNextCouncil={env.editing ? undefined : nextCouncil}
          seats={seats}
          inflow={councilIn}
          box={mid.council}
          dim={activeNodes ? !activeNodes.has('council') : false}
          onSelect={env.editing ? undefined : () => toggleSpotlight({ type: 'council' })}
          words={words}
          now={now}
          locale={env.locale}
        />

        {mid.done && v.doneList && (
          <DonePanel
            items={v.doneList}
            totalDone={v.done ?? v.doneList.length}
            box={mid.done}
            width={CODE_W}
            dim={activeNodes !== null}
            words={fw}
            timeZone={env.timeZone}
            locale={env.locale}
          />
        )}

        {/* 4. Right column: the changes on their way, or Testing & Building from an older builds feed */}
        {way ? (
          <WayLabel
            ship={way}
            journey={journey}
            words={fw}
            down={down.has('builds')}
            onHow={env.editing ? undefined : () => setHow(true)}
          />
        ) : (
          <ShipLabel v={v} words={fw} down={down.has('builds')} />
        )}
        {way && journey ? (
          <Way
            ship={way}
            journey={journey}
            wentOut={wentOut}
            threads={v.threads}
            wayStreams={wayStreams}
            countPop={countPop}
            activeNodes={activeNodes}
            onSpotlight={env.editing ? undefined : toggleSpotlight}
            words={words}
            now={now}
            at={v.at}
            still={env.editing}
            locale={env.locale}
            timeZone={env.timeZone}
          />
        ) : missing.has('builds') && !v.ship ? (
          <Note
            text={fw.missing.builds}
            style={{ left: SHIP_X, top: UPPER_Y, width: SHIP_W, height: FULL_H }}
          />
        ) : (
          <Ship
            ship={v.ship}
            words={words}
            now={now}
            at={v.at}
            still={env.editing}
            locale={env.locale}
            timeZone={env.timeZone}
          />
        )}

        {/* Machine summaries */}
        <Machines v={v} words={words} still={env.editing} locale={env.locale} />

        {/* 6. Flow Rivers: static SVG fallback (SSR & reduced-motion) + 60 fps HiDPI GPU `<canvas>` overlays */}
        <svg
          className={f.wires}
          width={FLOWS_STAGE.width}
          height={FLOWS_STAGE.height}
          viewBox={`0 0 ${FLOWS_STAGE.width} ${FLOWS_STAGE.height}`}
          aria-hidden="true"
        >
          <StaticStreams streams={streams} />
          <StaticWayStreams streams={wayStreams} />
        </svg>
        <FlowRiverCanvas
          streams={streams}
          wayStreams={wayStreams}
          wayVisuals={wayVisuals}
          momentBatch={momentBatch}
          spotlight={spotlight}
          activeNodes={activeNodes}
          still={env.editing}
          className={f.flowCanvas}
        />
        {how && <HowItWorks v={v} words={fw} onClose={() => setHow(false)} />}
      </div>
    </div>
  );
});

function StaticStreams({ streams }: { streams: readonly FlowStream[] }) {
  return (
    <>
      {MAKERS.map((who) => {
        const mine = streams.filter((s) => s.who === who);
        if (mine.length === 0) return null;
        return (
          <g key={who} data-maker={who} style={{ '--flow': MAKER_COLOUR[who] } as CSSProperties}>
            {mine.map((s) => (
              <g key={s.key} className={f.ribbon} data-from={s.who} data-to={s.at}>
                <path d={s.d} className={f.track} pathLength={1} />
                <path
                  d={s.d}
                  className={f.dash}
                  pathLength={100}
                  strokeDashoffset={Math.round(12 - 112 * s.phase)}
                  style={{ animationDelay: `${-Math.round(s.phase * DASH_SECONDS * 100) / 100}s` }}
                />
                <circle cx={s.p3.x} cy={s.p3.y} r="2.8" className={f.inletDot} />
              </g>
            ))}
          </g>
        );
      })}
    </>
  );
}

function StaticWayStreams({ streams }: { streams: readonly WayStream[] }) {
  if (streams.length === 0) return null;
  return (
    <g data-way-streams="">
      {streams.map((s) => {
        return (
          <g
            key={s.key}
            className={f.ribbon}
            data-way-stream={s.kind}
            data-way-tone={s.tone}
            style={{ '--flow': s.tone === 'ok' ? 'var(--ok)' : 'var(--warn)' } as CSSProperties}
          >
            <path d={s.d} className={cx(f.track, s.dashed && f.trackDashed)} pathLength={1} />
            <path
              d={s.d}
              className={cx(f.dash, s.short && f.dashShort)}
              pathLength={100}
              strokeDashoffset={Math.round(12 - 112 * s.phase)}
              style={{ animationDelay: `${-Math.round(s.phase * DASH_SECONDS * 100) / 100}s` }}
            />
            <circle cx={s.p3.x} cy={s.p3.y} r={s.short ? '2.2' : '2.8'} className={f.inletDot} />
          </g>
        );
      })}
    </g>
  );
}

function PulseStrip({
  v,
  way,
  councilTopic,
  spotlight,
  onClear,
  failed,
  words,
  now,
  locale,
}: {
  v: DeskFlowsView;
  way: DeskFlowsView['ship'];
  councilTopic?: string | undefined;
  spotlight: Spotlight;
  onClear: () => void;
  failed: boolean;
  words: Words;
  now: number;
  locale: string | undefined;
}) {
  const fw = words.flows;
  const say = nowSentence(v, fw);
  const env = useEnv();
  const news = v.news;
  const at = parse(news?.at);
  const ago = Number.isFinite(at)
    ? now - at < 60000
      ? fw.justNow
      : fillWords(fw.ago, { ago: agoText(at, now, locale) })
    : '';
  const newsTone = news?.kind === 'failed' ? (way ? 'warn' : 'bad') : news?.kind === 'waits' ? 'warn' : 'ok';
  const count = v.threads.filter((t) => t.state !== 'waiting').length + (v.more ?? 0);
  const waits = v.threads.filter((t) => t.state === 'waiting').length;
  const work = count === 1 ? fw.threadsOne : count ? fillWords(fw.threadsMany, { n: count }) : fw.noThreads;
  const focus = spotlight?.type === 'thread' ? v.threads.find((t) => t.id === spotlight.id) : undefined;
  const change = changesInOrder(way?.changes ?? []).find((c) =>
    spotlight?.type === 'change' ? c.id === spotlight.id : focus && c.thread === focus.id,
  );
  const maker = spotlight?.type === 'maker' ? v.makers.find((m) => m.id === spotlight.id) : undefined;
  const app =
    spotlight?.type === 'app' ? way?.apps.find((a) => a.platform === spotlight.platform) : undefined;
  const release =
    spotlight?.type === 'release' && way
      ? releaseLook(way, fw, { now, timeZone: env.timeZone, locale })
      : undefined;
  const heading =
    (!v.locked && (focus?.title || change?.title)) ||
    maker?.name ||
    release?.title ||
    (app && fw.apps[app.platform]) ||
    (spotlight?.type === 'whombat' && WHOMBAT) ||
    (spotlight?.type === 'council' && fw.council) ||
    work;
  const summary =
    change &&
    changeLook(change, fw, { now, candidate: way?.release.candidate, timeZone: env.timeZone, locale });
  const details = [
    focus?.step,
    change?.title && change.title !== heading ? change.title : undefined,
    summary?.say,
    summary?.where,
    focus?.model,
    maker?.models,
    release?.say,
    app?.version,
    app?.job.step,
    app?.to,
    spotlight?.type === 'whombat' && v.whombat?.what,
    spotlight?.type === 'council' && councilTopic,
  ]
    .filter(Boolean)
    .join(' · ');
  const waiting = waits === 1 ? fw.say.waitsOne : waits ? fillWords(fw.say.waitsMany, { n: waits }) : '';
  const by = startedLine(v.threads, fw, env.assistant);
  return (
    <div className={f.pulse} style={{ left: LEFT, top: NOW_Y, width: way ? 710 : STAGE_W, height: NOW_H }}>
      <span className={f.face}>
        <Face size={56} />
      </span>
      <div className={f.summary} title={say}>
        <div className={f.headline}>
          <b>{heading}</b>
          {waiting && !spotlight && <span>{waiting}</span>}
          {spotlight && (
            <button type="button" className={f.clear} onClick={onClear} aria-label={words.back}>
              ×
            </button>
          )}
        </div>
        <div className={f.subline}>
          {details && !v.locked ? (
            <span>{details}</span>
          ) : (
            <>
              {way && (
                <span className={f.overview} data-alert={failed || undefined}>
                  {wayHeading(way.changes ?? [], fw)}
                </span>
              )}
              {news ? (
                <span className={f.news} data-news={news.kind} data-tone={newsTone}>
                  <span>{newsText(news, fw, locale)}</span>
                  {ago && <time dateTime={news.at}>{ago}</time>}
                </span>
              ) : (
                <span>{way ? by : say}</span>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function MakerCard({
  who,
  m,
  threads,
  top,
  height,
  live,
  dim,
  still,
  onSelect,
  words,
  locale,
}: {
  who: DeskFlowMakerId;
  m: DeskFlowMaker | undefined;
  threads: readonly DeskFlowThread[];
  top: number;
  height: number;
  live: boolean;
  dim: boolean;
  still: boolean;
  onSelect?: (() => void) | undefined;
  words: FlowWords;
  locale: string | undefined;
}) {
  const name = m?.name ?? MAKER_NAME[who];
  const models =
    m?.models ?? [...new Set(threads.map((t) => t.model).filter((x): x is string => !!x))].join(' · ');
  const week = weekOf(m);
  const spark = m?.minutes;
  const busy = m?.busy ?? 0;
  const idle = !live && !busy && (m?.rate ?? 0) < 0.5 && threads.length === 0;

  return (
    <div
      className={cx(f.card, f.maker, onSelect && f.interactive)}
      style={
        {
          left: LEFT,
          top,
          width: MAKER_W,
          height,
          '--flow': MAKER_COLOUR[who],
        } as CSSProperties
      }
      data-maker={who}
      data-live={live || undefined}
      data-idle={idle || undefined}
      data-dim={dim || undefined}
    >
      {onSelect && (
        <button
          type="button"
          className={f.hit}
          aria-label={name}
          aria-description={models}
          onClick={onSelect}
        />
      )}
      <div className={f.makerHead}>
        <MakerMark who={who} name={name} size={18} />
        <span className={f.makerName}>{name}</span>
        {m && (
          <span className={f.busyBadge}>{busy ? fillWords(words.answering, { n: busy }) : words.quiet}</span>
        )}
      </div>
      <div className={f.measure}>
        <div className={f.rate}>
          {m?.rate !== undefined ? (
            <>
              <b className={f.rateNum}>{whole(m.rate, locale)}</b>
              <span>{words.totalUnit}</span>
            </>
          ) : (
            <b className={cx(f.rateNum, f.rateNone)}>–</b>
          )}
        </div>
        <div className={f.sparkBox}>
          {spark && spark.length > 1 && (
            <SparkCanvas values={spark} who={who} live={live} still={still} className={f.sparkCanvas} />
          )}
        </div>
      </div>
      {week && (
        <div className={f.week}>
          <span
            className={f.weekBar}
            role="img"
            aria-label={fillWords(words.weekLeftOf, {
              pct: screenNumberText(week.left, locale),
              max: screenNumberText(week.of * 100, locale),
            })}
            data-tone={week.tone}
          >
            <i style={{ width: `${r1(Math.max(0, Math.min(100, week.left / week.of)))}%` }} />
          </span>
          <span
            className={cx(f.weekPct, week.tone === 'warn' && f.warnText, week.tone === 'bad' && f.badText)}
            aria-hidden="true"
          >
            {fillWords(words.weekLeft, { pct: screenNumberText(week.left, locale) })}
          </span>
        </div>
      )}
    </div>
  );
}

type ThreadCouncilLink =
  | {
      shown: true;
      tone: 'ok' | 'warn';
      wrapping: boolean;
      round?: number | undefined;
      index: number;
      count: number;
      seats: readonly DeskFlowSeat[];
    }
  | {
      shown: false;
      index: number;
      count: number;
    };

// Only the colour cues the activity trail. The symbol and name keep the current activity readable together.
const ACTIVITY_ICON: Record<DeskFlowDoing, string> = {
  reading: 'M3 5q4-2 9 1 5-3 9-1v14q-4-2-9 1-5-3-9-1zM12 6v14',
  thinking: 'M8 16a7 7 0 1 1 8 0l-1 2H9zM10 21h4',
  editing: 'm4 16 12-12a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L8 20l-5 1zM14 6l4 4',
  testing: 'M9 3h6M10 3v6L3 20h18L14 9V3M7 14h10',
  fixing: 'M14 5a6 6 0 0 0-3 7l-7 6a2 2 0 1 0 3 3l6-7a6 6 0 0 0 7-8l-4 4-3-3 4-4z',
  building: 'm12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10M8 5l9 5',
  shipping: 'M12 16V3m-6 6 6-6 6 6M4 15v5h16v-5',
  helpers: 'M4 20v-2a5 5 0 0 1 10 0v2M6 7a3 3 0 1 0 6 0 3 3 0 0 0-6 0M16 5a3 3 0 0 1 0 6m1 3q4 1 4 6',
  command: 'm5 5 7 7-7 7m8 0h7',
};

function ThreadRow({
  t,
  top,
  height,
  compact,
  inflow,
  outTone,
  councilLink,
  dim,
  locked,
  change,
  onSelect,
  words,
  now,
  locale,
  assistant,
}: {
  t: DeskFlowThread;
  top: number;
  height: number;
  compact: boolean;
  inflow: readonly Flow[];
  outTone?: 'ok' | 'fix' | 'wait' | undefined;
  /** Live council link when this thread leads an active council (warm glow + seat dots when shown in the chamber). */
  councilLink?: ThreadCouncilLink | undefined;
  dim: boolean;
  locked: boolean;
  /** How the change it works on is getting on, when the builds say. */
  change?: ChangeLook | undefined;
  onSelect?: (() => void) | undefined;
  words: Words;
  now: number;
  locale: string | undefined;
  assistant: string;
}) {
  const fw = words.flows;
  const since = parse(t.since) <= now - 60_000 ? elapsed(t.since, now, words, locale) : undefined;
  // What it is busy with says more than “Working”; waiting for the person, starting and leading a council say theirs.
  const doing = t.state === 'working' && !councilLink ? t.doing : undefined;
  const helpers = Math.min(6, t.helpers ?? 0);
  const fed = inflow.find((x) => x.who === t.who)?.who ?? inflow[0]?.who;
  const shownCouncil = councilLink?.shown ? councilLink : undefined;
  const pillText = shownCouncil
    ? shownCouncil.count > 1
      ? `${fw.thread.council} ${shownCouncil.index + 1}/${shownCouncil.count}`
      : shownCouncil.wrapping
        ? fw.wrapping
        : shownCouncil.round
          ? `${fw.thread.council} · ${fillWords(fw.roundShort, { i: shownCouncil.round })}`
          : fw.thread.council
    : councilLink
      ? `${fw.thread.council} ${councilLink.index + 1}/${councilLink.count}`
      : doing
        ? fw.doing[doing]
        : fw.thread[t.state];
  // The test, build or step of shipping it runs, with how long it has been at it.
  const doingFor =
    doing && parse(t.doingSince) <= now - 60_000 ? elapsed(t.doingSince, now, words, locale) : undefined;
  const step = [t.step ?? change?.where, doingFor].filter(Boolean).join(' · ');
  const description = [
    pillText,
    step,
    change?.chip,
    t.project,
    helpers > 0 ? fillWords(fw.helpers, { n: t.helpers ?? 0 }) : undefined,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div
      className={cx(f.card, f.row, compact && f.rowCompact, onSelect && f.interactive)}
      data-state={t.state}
      data-thread={t.id}
      data-fed={fed}
      data-out={outTone}
      data-council-lead={shownCouncil?.tone}
      data-dim={dim || undefined}
      style={
        {
          left: CODE_X,
          top,
          width: CODE_W,
          height,
          ...(fed ? { '--flow': MAKER_COLOUR[fed] } : {}),
        } as CSSProperties
      }
    >
      {onSelect && (
        <button
          type="button"
          className={f.hit}
          aria-label={locked ? fw.thread[t.state] : t.title}
          aria-description={description}
          onClick={onSelect}
        />
      )}
      {outTone && <span className={f.portRight} aria-hidden="true" />}
      <div className={f.rowTop}>
        <span className={cx(f.title, locked && f.hidden)}>{t.title}</span>
        {since && <span className={f.since}>{since}</span>}
      </div>
      <div className={f.activity}>
        <span
          className={f.statePill}
          data-doing={doing}
          data-council-other={councilLink && !shownCouncil ? '' : undefined}
        >
          {doing && (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={ACTIVITY_ICON[doing]} />
            </svg>
          )}
          {pillText}
          {shownCouncil && (
            <span className={f.seatDots} aria-hidden="true">
              {keyed(shownCouncil.seats, (s) => s.name).map(([key, seat]) => (
                <i key={key} className={f.seatDot} data-seat-pose={seat.pose} />
              ))}
            </span>
          )}
        </span>
        {step && (
          <span className={f.step} title={step}>
            {step}
          </span>
        )}
        {(t.assistant || t.model) && (
          <span className={f.rowEnd}>
            {t.assistant && (
              <span className={f.by} title={assistant}>
                <Face size={13} />
              </span>
            )}
            {t.model && <span className={f.meta}>{t.model}</span>}
          </span>
        )}
      </div>
      {t.trail && t.trail.length > 0 && <Trail parts={t.trail} />}
    </div>
  );
}

/**
 * What a thread did over the last half hour as a thin line along its card's foot, oldest left, now at the right: each
 * part in the colour of what it did then (the pill's colour for what it does now).
 */
function Trail({ parts }: { parts: readonly DeskFlowTrailPart[] }) {
  let at = 0;
  const placed = parts.map((p) => {
    const key = at;
    at += p.s;
    return { key, p };
  });
  return (
    <span className={f.trail} aria-hidden="true">
      {placed.map(({ key, p }) => (
        <i
          key={key}
          className={f.trailPart}
          style={{ flexGrow: p.s }}
          data-doing={p.doing}
          data-failed={p.failed ? '' : undefined}
        />
      ))}
    </span>
  );
}

function WhombatCard({
  v,
  whombatIn,
  elsewhereIn,
  box,
  dim,
  onSelect,
  words,
  locale,
}: {
  v: DeskFlowsView;
  whombatIn: readonly Flow[];
  elsewhereIn: readonly Flow[];
  box: { y: number; h: number };
  dim: boolean;
  onSelect?: (() => void) | undefined;
  words: FlowWords;
  locale: string | undefined;
}) {
  const env = useEnv();
  const whombatRate = whombatIn.reduce((sum, x) => sum + (x.rate ?? 0), 0);
  const whombatMeasured = whombatIn.some((x) => x.rate !== undefined);
  const elsewhereRate = elsewhereIn.reduce((sum, x) => sum + (x.rate ?? 0), 0);
  const elsewhereMeasured = elsewhereIn.some((x) => x.rate !== undefined);
  const hasWhombatFlow = whombatIn.length > 0;
  const hasElsewhereFlow = elsewhereIn.length > 0;
  const primary = whombatIn[0]?.who;
  const active = hasWhombatFlow || !!v.whombat?.active;

  const sub = v.whombat?.what ? v.whombat.what : active ? words.whombat.line : words.whombat.idle;

  return (
    <div
      className={cx(f.card, f.whombat, onSelect && f.interactive)}
      data-whombat=""
      data-fed={primary}
      data-active={active || undefined}
      data-dim={dim || undefined}
      style={
        {
          left: CODE_X,
          top: box.y,
          width: CODE_W,
          height: box.h,
          ...(primary ? { '--flow': MAKER_COLOUR[primary] } : {}),
        } as CSSProperties
      }
    >
      {onSelect && <button type="button" className={f.hit} aria-label={WHOMBAT} onClick={onSelect} />}
      <span className={f.dustyWrap}>
        <Face size={28} />
      </span>
      <div className={f.whombatInfo}>
        <div className={f.whombatTop}>
          <span className={f.whombatTitle}>{WHOMBAT}</span>
          {active && <span className={f.whombatRole}>{words.whombat.active}</span>}
          <span className={f.whombatAgent}>{env.assistant}</span>
          {hasElsewhereFlow && (
            <span className={f.elsewherePill} data-sink="elsewhere">
              {words.elsewhere}
              {elsewhereMeasured && ` · ${shortCount(elsewhereRate, locale)}`}
            </span>
          )}
          <span className={f.whombatRate} data-sink={hasWhombatFlow ? 'whombat' : undefined}>
            {hasWhombatFlow && whombatMeasured ? (
              <>
                <b>{shortCount(whombatRate, locale)}</b> <span>{words.totalUnit}</span>
              </>
            ) : (
              <span>{hasWhombatFlow ? words.whombat.active : `0 ${words.totalUnit}`}</span>
            )}
          </span>
        </div>
        <div className={f.whombatSub}>{sub}</div>
      </div>
    </div>
  );
}

function DonePanel({
  items,
  totalDone,
  box,
  width,
  dim,
  words,
  timeZone,
  locale,
}: {
  items: readonly DeskFlowDone[];
  totalDone: number;
  width: number;
  box: { y: number; h: number };
  dim: boolean;
  words: FlowWords;
  timeZone: string | undefined;
  locale: string | undefined;
}) {
  const maxRows = Math.max(1, Math.min(items.length, Math.floor((box.h - 32) / 28)));
  const shown = items.slice(0, maxRows);
  return (
    <div
      className={cx(f.card, f.donePanel)}
      data-dim={dim || undefined}
      style={{ left: CODE_X, top: box.y, width, height: box.h }}
    >
      <div className={f.doneHead}>
        <span>{fillWords(words.doneHeading, { n: totalDone })}</span>
        <span>{words.newestFirst}</span>
      </div>
      {keyed(shown, (item) => `${item.title}:${item.at}`).map(([key, item]) => {
        const at = parse(item.at);
        const col = item.who === 'other' ? 'var(--brand)' : MAKER_COLOUR[item.who];
        return (
          <div key={key} className={f.doneRow}>
            <i className={f.doneDot} style={{ background: col }} />
            <b className={f.doneTitle}>{item.title}</b>
            {Number.isFinite(at) && <span>{clockText(at, timeZone, locale)}</span>}
          </div>
        );
      })}
    </div>
  );
}

function codeLine(v: DeskFlowsView, hidden: number, fw: FlowWords): string {
  const parts: string[] = [];

  if (v.done) parts.push(fillWords(fw.doneToday, { n: v.done }));
  const more = hidden + (v.more ?? 0);
  if (more) parts.push(fillWords(fw.more, { n: more }));
  return parts.join(' · ');
}

function startedLine(threads: readonly DeskFlowThread[], fw: FlowWords, assistant: string): string {
  const n = threads.filter((t) => t.assistant).length;
  return n ? fillWords(fw.started, { assistant, n }) : '';
}
