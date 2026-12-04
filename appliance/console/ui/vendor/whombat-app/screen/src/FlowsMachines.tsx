/**
 * The Software page's machines (FlowsView.tsx): a card per machine the software is made on, its processor and
 * memory now and over the last hour, and what of the page runs there.
 */

import { Note } from './FlowsParts';
import f from './flows.module.css';
import { BAND_H, BAND_LABEL_Y, BAND_Y, CARD_W, MACHINE_X, RIGHT, r1 } from './flowsLayout';
import { branch, type FlowWords, type Words } from './flowsText';
import fm from './machines.module.css';
import { cx, Mark } from './parts';
import type { DeskFlowMachine, DeskFlowMachineWork, DeskFlowsView } from './types';
import { fillWords, screenNumberText } from './words';

/* The machines --------------------------------------------------------------------------------------------------- */

export function Machines({
  v,
  words,
  now,
  locale,
}: {
  v: DeskFlowsView;
  words: Words;
  now: number;
  locale: string | undefined;
}) {
  const fw = words.flows;
  const machines = (v.machines ?? []).slice(0, MACHINE_X.length);
  const busiest = machines
    .filter((m) => m.state !== 'off' && m.cpu !== undefined)
    .reduce<DeskFlowMachine | undefined>((a, m) => (!a || (m.cpu ?? 0) > (a.cpu ?? 0) ? m : a), undefined);
  const stale = v.machinesState === 'down' && machines.length > 0;
  return (
    <>
      <div className={f.label} style={{ left: MACHINE_X[0], top: BAND_LABEL_Y }}>
        {fw.machines.label}
        <em className={cx(stale && f.downText)}>
          {stale
            ? fw.machines.down
            : busiest && machines.length > 1
              ? fillWords(fw.machines.busiest, {
                  name: busiest.name,
                  pct: screenNumberText(Math.round(busiest.cpu ?? 0), locale),
                })
              : ''}
        </em>
      </div>
      {machines.length === 0 && (
        <Note
          text={v.machinesState === 'down' ? fw.machines.down : fw.machines.none}
          down={v.machinesState === 'down'}
          style={{ left: MACHINE_X[0], top: BAND_Y, width: RIGHT - MACHINE_X[0], height: BAND_H }}
        />
      )}
      {machines.map((m, i) => (
        <MachineCard key={m.id} m={m} left={MACHINE_X[i] ?? 0} words={words} now={now} locale={locale} />
      ))}
    </>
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
  left,
  words,
  now: _now,
  locale,
}: {
  m: DeskFlowMachine;
  left: number;
  words: Words;
  now: number;
  locale: string | undefined;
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
  return (
    <div
      className={cx(f.card, fm.machine)}
      style={{ left, top: BAND_Y, width: CARD_W, height: BAND_H }}
      data-machine={m.id}
      data-state={m.state}
      data-busy={(!off && (m.cpu ?? 0) >= 60) || undefined}
    >
      <div className={fm.machineHead}>
        <span className={fm.machineMark}>
          {m.mark ? <Mark mark={m.mark} name={m.name} size={20} /> : SERVER}
        </span>
        <b>{m.name}</b>
        {m.model && <span className={fm.machineModel}>{m.model}</span>}
        <span className={fm.machineRight}>
          {off ? (
            <span>{w.off}</span>
          ) : (
            <>
              {m.tempC !== undefined && (
                <span
                  className={cx(m.hot && f.warnText)}
                >{`${screenNumberText(Math.round(m.tempC), locale)} °C`}</span>
              )}
              {up && <span>{up}</span>}
            </>
          )}
        </span>
      </div>
      <div className={fm.machineMid}>
        <Gauge
          kind="cpu"
          pct={off ? undefined : m.cpu}
          name={w.cpu}
          sub={m.threads ? fillWords(w.threads, { n: m.threads }) : undefined}
          locale={locale}
        />
        <Gauge kind="memory" pct={off ? undefined : m.memory} name={w.memory} sub={memSub} locale={locale} />
        <HourChart cpu={off ? [] : (m.cpuLine ?? [])} memory={off ? [] : (m.memoryLine ?? [])} words={fw} />
      </div>
      <div className={fm.workLabel}>{w.atWork}</div>
      <div className={fm.work}>
        {work.length === 0 ? (
          <span className={fm.workNone}>{w.nothing}</span>
        ) : (
          work.map((x, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: two runs may be alike
            <WorkRow key={i} x={x} words={words} />
          ))
        )}
      </div>
    </div>
  );
}

export function WorkRow({ x, words }: { x: DeskFlowMachineWork; words: Words }) {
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
      : [x.what ? branch(x.what) : undefined, x.step];
  return (
    <div className={fm.workRow} data-state={x.state} data-kind={x.kind}>
      <i />
      <b>{x.label ?? name}</b>
      <span>{detail.filter(Boolean).join(' · ')}</span>
      <em>{x.state === 'running' ? '' : fw.job[x.state]}</em>
    </div>
  );
}

/** Three quarters of a ring, filled as far as the share; the number in the middle. */
const RING_R = 34;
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
      aria-label={pct === undefined ? name : `${name} ${Math.round(p)} %`}
    >
      <svg viewBox="0 0 84 84" aria-hidden="true">
        <circle
          className={fm.ringTrack}
          cx="42"
          cy="42"
          r={RING_R}
          strokeDasharray={`${r1(ARC)} ${r1(RING)}`}
        />
        {pct !== undefined && (
          <circle
            className={fm.ringValue}
            cx="42"
            cy="42"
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

/** The last hour of a machine: its processor as a soft area under a line, its memory as a dashed line. */
export function HourChart({
  cpu,
  memory,
  words,
}: {
  cpu: readonly number[];
  memory: readonly number[];
  words: FlowWords;
}) {
  const W = 200;
  const H = 76;
  const path = (values: readonly number[]) =>
    values.length > 1
      ? `M ${values
          .map(
            (v, i) =>
              `${r1((i * W) / (values.length - 1))} ${r1(H - (Math.max(0, Math.min(100, v)) / 100) * (H - 2))}`,
          )
          .join(' L ')}`
      : undefined;
  const c = path(cpu);
  const m = path(memory);
  if (!c && !m) return <div className={fm.hour} />;
  return (
    <div className={fm.hour} role="img" aria-label={words.machine.chart}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <path d={`M 0 ${H / 2} H ${W}`} className={fm.hourGrid} />
        {c && <path d={`${c} L ${W} ${H} L 0 ${H} Z`} className={fm.cpuArea} />}
        {c && <path d={c} className={fm.cpuLine} />}
        {m && <path d={m} className={fm.memLine} />}
      </svg>
      <div className={fm.hourAxis}>
        <span>{words.machine.hourAgo}</span>
        <span className={fm.hourKey}>
          <i data-key="cpu">{words.machine.cpu}</i>
          <i data-key="memory">{words.machine.memory}</i>
        </span>
        <span>{words.now}</span>
      </div>
    </div>
  );
}
