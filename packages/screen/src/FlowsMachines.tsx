/**
 * The Software page's machines, one above the other under the models: up to two small cards with the temperature, the
 * processor and memory now and over the last hour, and what from this page runs there now (the first, and how many
 * more). Tapping one opens the server.
 */

import { ScopeCanvas } from './FlowsCanvas';
import { LiveEta, Note } from './FlowsParts';
import f from './flows.module.css';
import { BAND_H, BAND_Y, MACHINES_W, MACHINES_X } from './flowsLayout';
import { branch, type FlowWords, releaseName, type Words } from './flowsText';
import fm from './machines.module.css';
import { cx, Mark, useEnv } from './parts';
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
        style={{ left: MACHINES_X, top: BAND_Y, width: MACHINES_W, height: BAND_H }}
      />
    );
  }

  return (
    <div
      className={fm.band}
      data-single={machines.length === 1 || undefined}
      style={{ left: MACHINES_X, top: BAND_Y, width: MACHINES_W, height: BAND_H }}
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

/** What a work item is called on the card, and its detail: the branch, the release, how many threads. */
function workText(
  x: DeskFlowMachineWork,
  fw: FlowWords,
  locale: string | undefined,
): { name: string; detail: string } {
  const name =
    x.label ??
    (x.kind === 'app'
      ? x.platform
        ? fw.apps[x.platform]
        : fw.appsLabel
      : fw.machine.work[x.kind as Exclude<DeskFlowMachineWork['kind'], 'app'>]);
  const detail =
    x.kind === 'code'
      ? [
          x.n !== undefined ? (x.n === 1 ? fw.threadsOne : fillWords(fw.threadsMany, { n: x.n })) : undefined,
          x.helpers ? fillWords(fw.helpers, { n: x.helpers }) : undefined,
        ]
      : x.kind === 'candidate'
        ? [x.what ? releaseName(x.what, fw, locale) : undefined, x.step]
        : [x.what ? branch(x.what) : undefined, x.step];
  return { name, detail: detail.filter(Boolean).join(' · ') };
}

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
  const work = [...(m.work ?? [])].sort((a, b) => WORK_RANK[a.state] - WORK_RANK[b.state]);
  const first = work[0];
  const up = off ? undefined : upText(m.upS, fw);
  const memSub =
    m.memoryUsedGb !== undefined && m.memoryGb !== undefined
      ? fillWords(w.memoryOf, { used: gb(m.memoryUsedGb, locale), total: gb(m.memoryGb, locale) })
      : m.memoryGb !== undefined
        ? `${gb(m.memoryGb, locale)} GB`
        : undefined;
  const tempTone = m.hot ? 'hot' : m.tempC !== undefined && m.tempC >= 75 ? 'warm' : 'ok';
  const disk =
    m.diskPct !== undefined
      ? fillWords(fw.diskPct, { pct: screenNumberText(Math.round(m.diskPct), locale) })
      : undefined;
  // What doesn't fit on the card is read out with it: the processor, its threads, the memory in use, the disk, and
  // the rest of what runs there (or that nothing from this page does).
  const rest = work.slice(1).map((x) => {
    const t = workText(x, fw, locale);
    return [t.name, t.detail].filter(Boolean).join(' ');
  });
  const description = [
    m.model,
    m.threads ? fillWords(w.threads, { n: m.threads }) : undefined,
    memSub,
    up,
    disk,
    ...(first ? rest : [w.nothing]),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div
      className={cx(f.card, fm.machine, onSelect && f.interactive)}
      data-machine={m.id}
      data-state={m.state}
      data-busy={(!off && (m.cpu ?? 0) >= 60) || undefined}
      data-hot={(!off && m.hot) || undefined}
      title={description}
    >
      {onSelect && (
        <button
          type="button"
          className={f.hit}
          aria-label={m.name}
          aria-description={description}
          onClick={onSelect}
        />
      )}
      <div className={fm.head}>
        <i className={fm.status} role="img" aria-label={w.status[m.state]} />
        {m.mark ? <Mark mark={m.mark} name={m.name} size={14} /> : <span className={fm.mark}>{SERVER}</span>}
        <b className={fm.name}>{m.name}</b>
        {off ? (
          <span className={fm.temp}>{w.off}</span>
        ) : (
          m.tempC !== undefined && (
            <span className={fm.temp} data-temp={tempTone}>
              {`${screenNumberText(Math.round(m.tempC), locale)}\u00a0°C`}
            </span>
          )
        )}
      </div>

      <div className={fm.telemetry}>
        <Stat kind="cpu" pct={off ? undefined : m.cpu} name={w.cpu} locale={locale} />
        <Stat kind="memory" pct={off ? undefined : m.memory} name={w.memory} locale={locale} />
        <div className={fm.scopeBox} role="img" aria-label={w.chart}>
          <ScopeCanvas
            cpu={off ? [] : (m.cpuLine ?? [])}
            memory={off ? [] : (m.memoryLine ?? [])}
            still={still}
            className={fm.scopeCanvas}
          />
        </div>
      </div>

      <section className={fm.work} aria-label={w.atWork}>
        {first ? (
          <WorkLine x={first} at={at} still={still} words={words} />
        ) : (
          <span className={fm.workNone}>{fw.quiet}</span>
        )}
        {work.length > 1 && <em className={fm.workMore}>{`+${work.length - 1}`}</em>}
      </section>
    </div>
  );
}

/** What a machine shows first: something that failed, then what runs, then what waits. */
const WORK_RANK: Record<DeskFlowMachineWork['state'], number> = {
  failed: 0,
  running: 1,
  waiting: 2,
  queued: 3,
  passed: 4,
  idle: 5,
};

export function WorkLine({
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
  const { name, detail } = workText(x, fw, env.locale);
  const runningEta = x.state === 'running' && x.etaS !== undefined ? x.etaS : undefined;
  const fallback = x.state !== 'running' ? fw.job[x.state] : undefined;

  return (
    <div className={fm.workLine} data-state={x.state} data-kind={x.kind}>
      <i className={fm.workDot} />
      <b>{name}</b>
      <span className={fm.workDetail}>{detail}</span>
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

/** The share now, large, over its name in the colour of its line in the chart beside it. */
export function Stat({
  kind,
  pct,
  name,
  locale,
}: {
  kind: 'cpu' | 'memory';
  pct: number | undefined;
  name: string;
  locale: string | undefined;
}) {
  const p = pct === undefined ? 0 : Math.max(0, Math.min(100, pct));
  return (
    <div
      className={fm.stat}
      data-stat={kind}
      role="img"
      aria-label={pct === undefined ? name : `${name} ${Math.round(p)}\u00a0%`}
    >
      <b>
        {pct === undefined ? '–' : screenNumberText(Math.round(p), locale)}
        {pct !== undefined && <small>%</small>}
      </b>
      <span>{name}</span>
    </div>
  );
}
