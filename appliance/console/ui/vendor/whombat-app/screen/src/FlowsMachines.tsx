/**
 * The Software page's full-width bottom server band (FlowsView.tsx): up to two wide side-by-side server cards
 * (The Dragon & The Beast) with real OS marks, CPU model, thermal pill, disk usage, uptime, glowing radial CPU/Memory
 * arc gauges, a wide 1-hour live dual-trace oscilloscope, and a clean 3-column active workloads strip across the foot.
 */

import { ScopeCanvas } from './FlowsCanvas';
import { LiveEta, Note } from './FlowsParts';
import f from './flows.module.css';
import { BAND_H, BAND_Y, LEFT, r1, STAGE_W } from './flowsLayout';
import { branch, type FlowWords, releaseName, type Words } from './flowsText';
import fm from './machines.module.css';
import { cx, keyed, Mark, useEnv } from './parts';
import type { DeskFlowMachine, DeskFlowMachineWork, DeskFlowsView } from './types';
import { fillWords, screenNumberText } from './words';

export function Machines({
  v,
  words,
  still,
  locale,
}: {
  v: DeskFlowsView;
  words: Words;
  still: boolean;
  locale: string | undefined;
}) {
  const env = useEnv();
  const fw = words.flows;
  const machines = (v.machines ?? []).slice(0, 2);

  if (machines.length === 0) {
    return (
      <Note
        text={v.machinesState === 'down' ? fw.machines.down : fw.machines.none}
        down={v.machinesState === 'down'}
        style={{ left: LEFT, top: BAND_Y, width: STAGE_W, height: BAND_H }}
      />
    );
  }

  return (
    <div
      className={fm.band}
      data-single={machines.length === 1 || undefined}
      style={{ left: LEFT, top: BAND_Y, width: STAGE_W, height: BAND_H }}
    >
      {machines.map((m) => (
        <MachineCard
          key={m.id}
          m={m}
          at={v.at}
          words={words}
          still={still}
          locale={locale}
          onSelect={!env.editing && env.onServer ? () => env.onServer?.(m.id) : undefined}
        />
      ))}
    </div>
  );
}

/** “up 19 days”. */
export function upText(s: number | undefined, fw: FlowWords): string | undefined {
  if (s === undefined) return undefined;
  const w = fw.machine;
  const min = Math.floor(s / 60);
  if (min < 60) return fillWords(w.upMinutes, { n: Math.max(1, min) });
  const h = Math.floor(min / 60);
  if (h < 24) return h === 1 ? w.upHour : fillWords(w.upHours, { n: h });
  const d = Math.floor(h / 24);
  return d === 1 ? w.upDay : fillWords(w.upDays, { n: d });
}

/** “62”, “9.5”: gigabytes as people read them. */
export function gb(n: number, locale: string | undefined): string {
  return screenNumberText(n >= 10 ? Math.round(n) : Math.round(n * 10) / 10, locale);
}

const SERVER = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3" y="4" width="18" height="7" rx="1.6" />
    <rect x="3" y="13" width="18" height="7" rx="1.6" />
    <path d="M7 7.5h.01M7 16.5h.01" strokeLinecap="round" strokeWidth="2.4" />
  </svg>
);

export function MachineCard({
  m,
  at,
  words,
  still,
  locale,
  onSelect,
}: {
  m: DeskFlowMachine;
  at: string | undefined;
  words: Words;
  still: boolean;
  locale: string | undefined;
  onSelect?: (() => void) | undefined;
}) {
  const fw = words.flows;
  const w = fw.machine;
  const off = m.state === 'off';
  const work = (m.work ?? []).slice(0, 3);
  const up = off ? undefined : upText(m.upS, fw);
  const memSub =
    m.memoryUsedGb !== undefined && m.memoryGb !== undefined
      ? fillWords(w.memoryOf, { used: gb(m.memoryUsedGb, locale), total: gb(m.memoryGb, locale) })
      : m.memoryGb !== undefined
        ? `${gb(m.memoryGb, locale)} GB`
        : undefined;
  const tempTone = m.hot ? 'hot' : m.tempC !== undefined && m.tempC >= 75 ? 'warm' : 'ok';

  return (
    <div
      className={cx(f.card, fm.machine, onSelect && f.interactive)}
      data-machine={m.id}
      data-state={m.state}
      data-busy={(!off && (m.cpu ?? 0) >= 60) || undefined}
      data-hot={(!off && m.hot) || undefined}
    >
      {onSelect && <button type="button" className={f.hit} aria-label={m.name} onClick={onSelect} />}
      <div className={fm.head}>
        <span className={fm.mark}>{m.mark ? <Mark mark={m.mark} name={m.name} size={18} /> : SERVER}</span>
        <b className={fm.name}>{m.name}</b>
        {m.model && <span className={fm.model}>{m.model}</span>}
        <span className={fm.right}>
          {off ? (
            <span>{w.off}</span>
          ) : (
            <>
              {m.tempC !== undefined && (
                <span className={fm.temp} data-temp={tempTone}>
                  {`${screenNumberText(Math.round(m.tempC), locale)}\u00a0°C`}
                </span>
              )}
              {m.diskPct !== undefined && (
                <span className={fm.spec}>
                  {fillWords(fw.diskPct, { pct: screenNumberText(Math.round(m.diskPct), locale) })}
                </span>
              )}
              {up && <span className={fm.spec}>{up}</span>}
            </>
          )}
        </span>
      </div>

      <div className={fm.telemetry}>
        <Gauge
          kind="cpu"
          pct={off ? undefined : m.cpu}
          name={w.cpu}
          sub={m.threads ? fillWords(w.threads, { n: m.threads }) : undefined}
          locale={locale}
        />
        <Gauge kind="memory" pct={off ? undefined : m.memory} name={w.memory} sub={memSub} locale={locale} />
        <div className={fm.scopeWrap} role="img" aria-label={w.chart}>
          <div className={fm.scopeBox}>
            <ScopeCanvas
              cpu={off ? [] : (m.cpuLine ?? [])}
              memory={off ? [] : (m.memoryLine ?? [])}
              still={still}
              className={fm.scopeCanvas}
            />
          </div>
          <div className={fm.scopeAxis}>
            <span>{w.hourAgo}</span>
            <span className={fm.scopeKey}>
              <i data-key="cpu">{w.cpu}</i>
              <i data-key="memory">{w.memory}</i>
            </span>
            <span>{fw.now}</span>
          </div>
        </div>
      </div>

      <section className={fm.workStrip} aria-label={w.atWork} data-empty={work.length === 0 || undefined}>
        {work.length === 0 ? (
          <span className={fm.workNone}>{w.nothing}</span>
        ) : (
          keyed(work, (x) => `${x.kind}:${x.label ?? ''}:${x.what ?? ''}`).map(([key, x]) => (
            <WorkChip key={key} x={x} at={at} still={still} words={words} />
          ))
        )}
      </section>
    </div>
  );
}

export function WorkChip({
  x,
  at,
  still,
  words,
}: {
  x: DeskFlowMachineWork;
  at: string | undefined;
  still: boolean;
  words: Words;
}) {
  const env = useEnv();
  const fw = words.flows;
  const name =
    x.kind === 'app'
      ? x.platform
        ? fw.apps[x.platform]
        : fw.appsLabel
      : fw.machine.work[x.kind as Exclude<DeskFlowMachineWork['kind'], 'app'>];
  const detail =
    x.kind === 'code'
      ? [
          x.n !== undefined ? (x.n === 1 ? fw.threadsOne : fillWords(fw.threadsMany, { n: x.n })) : undefined,
          x.helpers ? fillWords(fw.helpers, { n: x.helpers }) : undefined,
        ]
      : x.kind === 'candidate'
        ? [x.what ? releaseName(x.what, fw, env.locale) : undefined, x.step]
        : [x.what ? branch(x.what) : undefined, x.step];
  const runningEta = x.state === 'running' && x.etaS !== undefined ? x.etaS : undefined;
  const fallback = x.state !== 'running' ? fw.job[x.state] : undefined;

  return (
    <div className={fm.workChip} data-state={x.state} data-kind={x.kind}>
      <i className={fm.workDot} />
      <b>{x.label ?? name}</b>
      <span className={fm.workDetail}>{detail.filter(Boolean).join(' · ')}</span>
      {runningEta !== undefined ? (
        <em>
          <LiveEta baseS={runningEta} at={at} still={still} words={fw} />
        </em>
      ) : (
        fallback && <em>{fallback}</em>
      )}
    </div>
  );
}

/** Three quarters of a ring, filled as far as the share; the number in the middle. */
const RING_R = 30;
const RING = 2 * Math.PI * RING_R;
const ARC = RING * 0.75;

export function Gauge({
  kind,
  pct,
  name,
  sub,
  locale,
}: {
  kind: 'cpu' | 'memory';
  pct: number | undefined;
  name: string;
  sub: string | undefined;
  locale: string | undefined;
}) {
  const p = pct === undefined ? 0 : Math.max(0, Math.min(100, pct));
  return (
    <div
      className={fm.gauge}
      data-gauge={kind}
      role="img"
      aria-label={pct === undefined ? name : `${name} ${Math.round(p)}\u00a0%`}
    >
      <svg viewBox="0 0 74 74" aria-hidden="true">
        <circle
          className={fm.ringTrack}
          cx="37"
          cy="37"
          r={RING_R}
          strokeDasharray={`${r1(ARC)} ${r1(RING)}`}
        />
        {pct !== undefined && (
          <circle
            className={fm.ringValue}
            cx="37"
            cy="37"
            r={RING_R}
            style={{ strokeDasharray: `${r1((ARC * p) / 100)} ${r1(RING)}` }}
          />
        )}
      </svg>
      <span className={fm.gaugeIn}>
        <b>
          {pct === undefined ? '–' : screenNumberText(Math.round(p), locale)}
          {pct !== undefined && <small>%</small>}
        </b>
        <span>{name}</span>
      </span>
      {sub && <span className={fm.gaugeSub}>{sub}</span>}
    </div>
  );
}
