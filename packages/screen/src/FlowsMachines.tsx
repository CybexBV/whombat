/**
 * The burrow under the Software page's ground (FlowsView.tsx): a room for each machine the work runs on, with its
 * processor and memory now and over the last hour, and what from this page runs there.
 */

import { HourLine, LiveEta, Note } from './FlowsParts';
import f from './flows.module.css';
import { ROOMS, roomBox } from './flowsLayout';
import { branch, type FlowWords, helpersText, releaseName, type Words } from './flowsText';
import { keyed, useEnv } from './parts';
import type { DeskFlowMachine, DeskFlowMachineWork, DeskFlowsView } from './types';
import { fillWords, screenNumberText } from './words';

const CHART_H = 48;
/** As busy as this (%), a machine doesn't rest because nothing of the page runs on it. */
const BUSY_PCT = 20;

export function Rooms({
  v,
  machines,
  words,
}: {
  v: DeskFlowsView;
  machines: readonly DeskFlowMachine[];
  words: Words;
}) {
  const env = useEnv();
  const fw = words.flows;
  if (machines.length === 0)
    return (
      <Note
        text={v.machinesState === 'down' ? fw.machines.down : fw.machines.none}
        down={v.machinesState === 'down'}
        style={{ left: ROOMS.x, top: ROOMS.y, width: ROOMS.w, height: ROOMS.h }}
      />
    );
  return (
    <>
      {machines.length > 1 && (
        <span
          className={f.tunnel}
          style={{ left: ROOMS.x + roomBox(0, 2).w - 8, top: ROOMS.y + 94, width: ROOMS.gap + 16 }}
          aria-hidden="true"
        />
      )}
      {machines.map((m, i) => (
        <Room
          key={m.id}
          m={m}
          box={roomBox(i, machines.length)}
          at={v.at}
          fw={fw}
          onSelect={!env.editing && env.onServer ? () => env.onServer?.(m.id) : undefined}
        />
      ))}
    </>
  );
}

function Room({
  m,
  box,
  at,
  fw,
  onSelect,
}: {
  m: DeskFlowMachine;
  box: { x: number; w: number };
  at: string | undefined;
  fw: FlowWords;
  onSelect?: (() => void) | undefined;
}) {
  const env = useEnv();
  const w = fw.machine;
  const off = m.state === 'off';
  const work = (m.work ?? []).slice(0, 3);
  const pct = (n: number | undefined) =>
    n === undefined ? '–' : screenNumberText(Math.round(n), env.locale);
  const warm = m.hot || (m.tempC ?? 0) >= 75;
  return (
    <div
      className={f.room}
      style={{ left: box.x, top: ROOMS.y, width: box.w, height: ROOMS.h }}
      data-machine={m.id}
      data-off={off || undefined}
    >
      {onSelect && <button type="button" className={f.hit} aria-label={m.name} onClick={onSelect} />}
      <div className={f.roomHead}>
        <b>{m.name}</b>
        {off ? (
          <span>{w.off}</span>
        ) : (
          m.tempC !== undefined && (
            <span className={warm ? f.warnText : undefined}>
              {`${screenNumberText(Math.round(m.tempC), env.locale)}\u00a0°C`}
            </span>
          )
        )}
      </div>
      {!off && (
        <>
          <div className={f.figures}>
            <span>
              {pct(m.cpu)}
              {m.cpu !== undefined && '%'}
              <small data-line="cpu">{w.processor}</small>
            </span>
            <span>
              {pct(m.memory)}
              {m.memory !== undefined && '%'}
              <small data-line="memory">{w.memoryShort}</small>
            </span>
          </div>
          <svg
            className={f.roomChart}
            viewBox={`0 0 600 ${CHART_H}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={w.chart}
          >
            <HourLine values={m.memoryLine ?? []} max={100} height={CHART_H} colour="var(--chart4)" />
            <HourLine values={m.cpuLine ?? []} max={100} height={CHART_H} colour="var(--chart1)" wash />
          </svg>
        </>
      )}
      <div className={f.does}>
        <span>
          {off || work.length === 0
            ? off
              ? '\u00a0'
              : m.busyWith?.length
                ? fillWords(w.busyWith, {
                    what: m.busyWith.reduce((a, b) => fillWords(w.busyBoth, { a, b })),
                  })
                : (m.cpu ?? 0) >= BUSY_PCT
                  ? w.busyOther
                  : w.nothing
            : keyed(work, (x) => `${x.kind}:${x.label ?? ''}:${x.what ?? ''}`).map(([key, x], i) => (
                <span key={key}>
                  {i > 0 && ' · '}
                  <WorkWords x={x} at={at} still={env.editing} fw={fw} locale={env.locale} />
                </span>
              ))}
        </span>
      </div>
    </div>
  );
}

/** “6 threads at work, 4 helpers”, “Checking Hub-only web client, ~40s left”. */
function WorkWords({
  x,
  at,
  still,
  fw,
  locale,
}: {
  x: DeskFlowMachineWork;
  at: string | undefined;
  still: boolean;
  fw: FlowWords;
  locale: string | undefined;
}) {
  if (x.kind === 'code') {
    const n = x.n ?? 0;
    const threads = n === 1 ? fw.threadsOne : n ? fillWords(fw.threadsMany, { n }) : (x.label ?? 'T3 Code');
    return <>{x.helpers ? `${threads}, ${helpersText(x.helpers, fw)}` : threads}</>;
  }
  const name = x.kind === 'app' ? (x.platform ? fw.apps[x.platform] : fw.appsLabel) : fw.machine.work[x.kind];
  const what = x.kind === 'candidate' ? x.what && releaseName(x.what, fw, locale) : x.what && branch(x.what);
  return (
    <>
      {[x.label ?? name, what].filter(Boolean).join(' ')}
      {x.state === 'running' && x.etaS !== undefined && (
        <>
          {', '}
          <LiveEta baseS={x.etaS} at={at} still={still} words={fw} />
        </>
      )}
    </>
  );
}
