/**
 * The Software page (Whombat software-page.md): GPU-native live dashboard of the software stack in real time.
 *
 * - Top live pulse strip: pulsing live beacon, one-sentence summary, hero total tok/s pill with 3-maker mix bar, and
 *   newest event pill.
 * - Left column (AI models): spacious cards for Claude, ChatGPT and Gemini with real marks, active count, models, big
 *   tabular tok/s, smooth 60-minute live sparkline, combined weekly capacity bar and glowing exit ports.
 * - Central & Delivery Flow Rivers (two cropped 60 fps HiDPI `<canvas>` overlays sharing one frame loop): pure
 *   left-to-right glowing cubic Bézier token streams on the left, plus right-hand testing/joining streams, amber
 *   reverse fix loops and vertical release/app drops on the right. Falls back cleanly to static guide paths under
 *   `prefers-reduced-motion: reduce` (software rendering on VMs) or `editing` (Settings previews).
 * - Middle column: T3 Code coding threads (adapting row height cleanly from 0 to 6 threads), dedicated Whombat (Dusty)
 *   card right below T3 Code, horizontal split Council Chamber with painted burrow wall and elders, and calm Done Today
 *   list when quiet.
 * - Right column (On its way): each change named after its thread on three stops (check, join, release), the next
 *   Whombat release with Beta and Production, the phone apps and the day's safety net; “How it works” explains it over
 *   the page. A builds feed without changes gets the older Testing & Building pipeline cards.
 * - Full-width bottom band: wide side-by-side server cards (The Dragon & The Beast) with radial CPU/Memory gauges,
 *   wide 1-hour live oscilloscopes and 3-column active workloads strip.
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
import { HowItWorks, ThreadChip, threadChanges, Way, WayLabel } from './FlowsWay';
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
  flowsOf,
  LABEL_Y,
  LEFT,
  MAKER_COLOUR,
  MAKER_H,
  MAKER_MARK,
  MAKER_NAME,
  MAKER_W,
  MAKERS,
  makerY,
  middleLayout,
  NOW_H,
  NOW_Y,
  r1,
  restingBench,
  SHIP_W,
  SHIP_X,
  STAGE_W,
  seatOrder,
  spotlightNodes,
  streamsOf,
  UPPER_H,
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
  DeskFlowDone,
  DeskFlowMaker,
  DeskFlowMakerId,
  DeskFlowSeat,
  DeskFlowsView,
  DeskFlowThread,
  DeskFlowTrailPart,
} from './types';
import { appTone, type ChangeLook, changesInOrder, onItsWay, releaseLook, wayAlert } from './wayText';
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

  // Clear stale spotlight if the highlighted target disappears on refresh.
  useEffect(() => {
    if (!spotlight) return;
    if (spotlight.type === 'thread' && !v.threads.some((t) => t.id === spotlight.id)) setSpotlight(null);
    if (spotlight.type === 'change' && !(way?.changes ?? []).some((c) => c.id === spotlight.id))
      setSpotlight(null);
  }, [spotlight, v.threads, way]);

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
  const mid = useMemo(() => middleLayout(v.threads, showDonePanel), [v.threads, showDonePanel]);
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
            return { at: 'council', kind: 'council', y: mid.council.y + mid.council.h * 0.52 };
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
  const flowingCount = MAKERS.filter((id) => streams.some((s) => s.who === id)).length;
  const noThreads = v.threads.length === 0;
  const hasMakers = v.makers.length > 0;
  const failedBuild = way ? wayAlert(way) : shipFailed(v.ship);
  const shownChanges = useMemo(() => (way ? changesInOrder(way.changes ?? []).slice(0, 3) : []), [way]);
  const wayVisuals = useMemo<WayVisuals | null>(() => {
    if (!way) return null;
    const quiet = !shownChanges.some(onItsWay);
    const cand = way.release.candidate;
    const rel = releaseLook(way, fw, { now, timeZone: env.timeZone, locale: env.locale });
    const relPct = rel.pct ?? (rel.tone === 'done' ? 100 : undefined);
    const relRunning = cand?.state === 'running';
    const relTone: WayVisuals['release']['tone'] = rel.tone === 'fix' ? 'wait' : rel.tone;
    const cargo = (way.changes ?? [])
      .filter((c) => c.stop === 'release' && c.ships !== false)
      .slice(0, 4)
      .map((c) => changeBeadTone(c, v.threads));
    return {
      quiet,
      rails: shownChanges.map((c, index) => ({
        id: c.id,
        index,
        stop: c.stop,
        state: c.state,
        done: c.done,
        of: c.of,
        pct: c.stop === 'release' && c.state === 'running' && relRunning ? cand?.progress : undefined,
        who: changeBeadTone(c, v.threads),
      })),
      release: {
        tone: relTone,
        pct: relPct,
        running: relRunning,
        cargo,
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
        return { platform, tone, pct, running };
      }),
    };
  }, [way, shownChanges, fw, now, env.timeZone, env.locale, v.threads]);
  const wayStreams = useMemo(
    () =>
      wayStreamsOf({
        threadRows: threadRowMap,
        way,
        shownChanges,
      }),
    [threadRowMap, way, shownChanges],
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
      if (s.kind === 'release') continue;
      const from = s.nodes[0];
      const to = s.nodes[1];
      if (from && to) edges.push([from, to]);
    }
    if (way) {
      for (const c of way.changes ?? []) {
        if (c.thread && threadRowMap.has(c.thread)) edges.push([`row:${c.thread}`, `change:${c.id}`]);
        if (c.stop === 'release' && c.ships !== false) edges.push([`change:${c.id}`, 'release']);
      }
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
          totalRate={totalRate}
          measured={measured}
          busy={busy}
          failed={failedBuild}
          calmFailures={!!way}
          words={words}
          now={now}
          locale={env.locale}
        />

        {/* 2. Left column: AI Models */}
        <div className={f.label} style={{ left: LEFT, top: LABEL_Y, width: CODE_X - LEFT - 12 }}>
          {fw.models}
          {hasMakers && down.has('models') ? (
            <em className={f.downText}>{fw.down.models}</em>
          ) : flowingCount > 0 ? (
            <em>· {fillWords(fw.flowing, { n: flowingCount })}</em>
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
            style={{ left: LEFT, top: UPPER_Y, width: MAKER_W, height: UPPER_H }}
          />
        )}

        {/* 3. Middle column: T3 Code + Whombat + Council Chamber (+ calm Done Today) */}
        <div className={f.label} style={{ left: CODE_X, top: LABEL_Y, width: CODE_W }}>
          <Mark mark="t3code" name="T3 Code" size={14} />
          T3 Code
          <em className={cx(!noThreads && down.has('code') && f.downText)}>
            {!noThreads && down.has('code')
              ? fw.down.code
              : codeLine(v, Math.max(0, v.threads.length - mid.threads.length), fw)}
          </em>
          <span className={f.labelRight}>{startedLine(v.threads, fw, env.assistant)}</span>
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

        <WhombatCard
          v={v}
          whombatIn={whombatIn}
          elsewhereIn={elsewhereIn}
          box={mid.whombat}
          compact={mid.compact}
          dim={activeNodes ? !activeNodes.has('whombat') : false}
          onSelect={env.editing ? undefined : () => toggleSpotlight({ type: 'whombat' })}
          words={fw}
          locale={env.locale}
        />

        <Council
          v={v}
          council={shownCouncil}
          councilIndex={councilIndex}
          councilCount={activeCouncils.length}
          onNextCouncil={env.editing ? undefined : nextCouncil}
          seats={seats}
          inflow={councilIn}
          box={mid.council}
          compact={mid.compact}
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
            words={fw}
            down={down.has('builds')}
            onHow={env.editing ? undefined : () => setHow(true)}
          />
        ) : (
          <ShipLabel v={v} words={fw} down={down.has('builds')} />
        )}
        {way ? (
          <Way
            ship={way}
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
            style={{ left: SHIP_X, top: UPPER_Y, width: SHIP_W, height: UPPER_H }}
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

        {/* 5. Full-width bottom band: The Dragon & The Beast */}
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
  totalRate,
  measured,
  busy,
  failed,
  calmFailures,
  words,
  now,
  locale,
}: {
  v: DeskFlowsView;
  totalRate: number;
  measured: boolean;
  busy: boolean;
  failed: boolean;
  /** A failed check is a problem caught in time: amber, not red. */
  calmFailures: boolean;
  words: Words;
  now: number;
  locale: string | undefined;
}) {
  const fw = words.flows;
  const say = nowSentence(v, fw);
  const news = v.news;
  const at = parse(news?.at);
  const ago = Number.isFinite(at)
    ? now - at < 60_000
      ? fw.justNow
      : fillWords(fw.ago, { ago: agoText(at, now, locale) })
    : '';
  const nText = news ? newsText(news, fw, locale) : '';
  const newsTone =
    news?.kind === 'failed' ? (calmFailures ? 'warn' : 'bad') : news?.kind === 'waits' ? 'warn' : 'ok';

  const rateOf = (id: DeskFlowMakerId) => v.makers.find((m) => m.id === id)?.rate ?? 0;
  const denom = Math.max(1, totalRate);

  return (
    <div className={f.pulse} style={{ left: LEFT, top: NOW_Y, width: STAGE_W, height: NOW_H }}>
      <span
        className={f.beacon}
        data-busy={busy || undefined}
        data-bad={failed || undefined}
        aria-hidden="true"
      >
        <i className={f.beaconDot} />
      </span>
      <span className={f.say}>{say}</span>
      {measured && (
        <span className={f.totalPill} title={`${whole(totalRate, locale)} ${fw.perSecond}`}>
          <span className={f.mixBar} aria-hidden="true">
            {MAKERS.map((id) => (
              <i
                key={id}
                className={f.mixSeg}
                style={{
                  width: `${r1((rateOf(id) / denom) * 100)}%`,
                  background: MAKER_COLOUR[id],
                }}
              />
            ))}
          </span>
          <b className={f.totalNum}>{whole(totalRate, locale)}</b>
          <span className={f.totalUnit}>{fw.totalUnit}</span>
        </span>
      )}
      {news && (
        <span className={f.newsPill} data-news={news.kind} data-tone={newsTone}>
          <i className={f.newsDot} />
          <span className={f.newsAgo}>{ago}</span>
          <b key={`${news.kind}|${news.at}|${nText}`} className={f.newsMsg}>
            {nText}
          </b>
        </span>
      )}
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
      {onSelect && <button type="button" className={f.hit} aria-label={name} onClick={onSelect} />}
      <span className={f.portOut} aria-hidden="true" />
      <div className={f.makerHead}>
        <MakerMark who={who} name={name} size={18} />
        <span className={f.makerName}>{name}</span>
        {m && (
          <span className={f.busyBadge}>{busy ? fillWords(words.answering, { n: busy }) : words.quiet}</span>
        )}
      </div>
      <div className={f.models}>{models || '\u00a0'}</div>
      <div className={f.rate}>
        {m?.rate !== undefined ? (
          <>
            <b className={f.rateNum}>{whole(m.rate, locale)}</b>
            <span>{words.perSecond}</span>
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
  const doing = t.state === 'working' ? t.doing : undefined;
  const helpers = Math.min(6, t.helpers ?? 0);
  const fed = inflow.find((x) => x.who === t.who)?.who ?? inflow[0]?.who;
  const others = inflow.filter((x) => x.who !== t.who).map((x) => x.who);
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
  const step = t.step && doingFor ? `${t.step} · ${doingFor}` : t.step;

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
          onClick={onSelect}
        />
      )}
      {outTone && <span className={f.portRight} aria-hidden="true" />}
      <div className={f.rowTop}>
        <span className={f.dot} />
        <span className={cx(f.title, locked && f.hidden)}>{t.title}</span>
        <span
          className={f.statePill}
          data-council-other={councilLink && !councilLink.shown ? '' : undefined}
          data-doing={shownCouncil || councilLink ? undefined : doing}
        >
          {pillText}
          {shownCouncil && shownCouncil.seats.length > 0 && (
            <span className={f.seatDots} aria-hidden="true">
              {keyed(shownCouncil.seats, (s) => `${s.who}:${s.elder}:${s.name}`).map(([key, seat]) => (
                <i key={key} className={f.seatDot} data-seat-pose={seat.pose} />
              ))}
            </span>
          )}
        </span>
        {since && <span className={f.since}>{since}</span>}
      </div>
      <div className={f.rowBottom}>
        {t.assistant && (
          <span className={f.by} title={assistant}>
            <Face size={13} />
          </span>
        )}
        {t.project && <span className={f.projTag}>{t.project}</span>}
        {t.model && <span className={f.meta}>{t.model}</span>}
        {helpers > 0 && (
          <span className={f.helpers} role="img" aria-label={fillWords(fw.helpers, { n: t.helpers ?? 0 })}>
            {Array.from({ length: helpers }, (_, i) => `h${i}`).map((k) => (
              <i key={k} className={f.helperPip} />
            ))}
          </span>
        )}
        {others.length > 0 && (
          <span className={f.helperMakers}>
            {others.map((who) => (
              <Mark key={who} mark={MAKER_MARK[who]} name={MAKER_NAME[who]} size={11} />
            ))}
          </span>
        )}
        {step && (
          <span className={cx(f.step, change && f.stepBeside)} data-doing={doing}>
            {step}
          </span>
        )}
        {change && <ThreadChip look={change} />}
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
  compact,
  dim,
  onSelect,
  words,
  locale,
}: {
  v: DeskFlowsView;
  whombatIn: readonly Flow[];
  elsewhereIn: readonly Flow[];
  box: { y: number; h: number };
  compact: boolean;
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
      className={cx(f.card, f.whombat, compact && f.whombatCompact, onSelect && f.interactive)}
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
        <Face size={compact ? 28 : 34} />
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
  dim,
  words,
  timeZone,
  locale,
}: {
  items: readonly DeskFlowDone[];
  totalDone: number;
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
      style={{ left: CODE_X, top: box.y, width: CODE_W, height: box.h }}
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
  const atWork = v.threads.filter((t) => t.state !== 'waiting').length + (v.more ?? 0);
  const parts: string[] = [];
  if (atWork) parts.push(atWork === 1 ? fw.threadsOne : fillWords(fw.threadsMany, { n: atWork }));
  if (v.done) parts.push(fillWords(fw.doneToday, { n: v.done }));
  const more = hidden + (v.more ?? 0);
  if (more) parts.push(fillWords(fw.more, { n: more }));
  return parts.length ? ` · ${parts.join(' · ')}` : '';
}

function startedLine(threads: readonly DeskFlowThread[], fw: FlowWords, assistant: string): string {
  const n = threads.filter((t) => t.assistant).length;
  return n ? fillWords(fw.started, { assistant, n }) : '';
}
