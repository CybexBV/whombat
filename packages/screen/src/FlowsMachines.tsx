/* Each machine keeps its hourly history in a compact strip. Tapping still opens the server. */

import { ScopeCanvas } from './FlowsCanvas';
import { Note } from './FlowsParts';
import f from './flows.module.css';
import { BAND_H, BAND_Y, LEFT, STAGE_W } from './flowsLayout';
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

export function MachineCard({
  m,
  words,
  still,
  locale,
  onSelect,
}: {
  m: DeskFlowMachine;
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

  const jobs = work.map((x) => workSummary(x, fw, locale));
  const spec = [
    m.model,
    m.threads ? fillWords(w.threads, { n: m.threads }) : undefined,
    up,
    memSub,
    m.diskPct !== undefined
      ? fillWords(fw.diskPct, { pct: screenNumberText(Math.round(m.diskPct), locale) })
      : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  const description = [spec, ...jobs.map((job) => job.text)].filter(Boolean).join('\n');
  return (
    <div
      className={cx(f.card, fm.machine, onSelect && f.interactive)}
      data-machine={m.id}
      data-state={m.state}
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
      <div className={fm.info}>
        <div className={fm.head}>
          <i className={fm.status} role="img" aria-label={w.status[m.state]} />
          {m.mark && <Mark mark={m.mark} name={m.name} size={16} />}
          <b>{m.name}</b>
          {!off && m.tempC !== undefined && (
            <span data-temp={tempTone}>{screenNumberText(Math.round(m.tempC), locale)} °C</span>
          )}
        </div>
        <section className={fm.work} aria-label={w.atWork}>
          {off ? w.off : jobs.length ? jobs.map((job) => job.label).join(' · ') : (up ?? w.nothing)}
        </section>
      </div>
      <div className={fm.scope} role="img" aria-label={w.chart}>
        <ScopeCanvas
          cpu={off ? [] : (m.cpuLine ?? [])}
          memory={off ? [] : (m.memoryLine ?? [])}
          still={still}
          className={fm.canvas}
        />
      </div>
      {(['cpu', 'memory'] as const).map((kind) => {
        const pct = off ? undefined : m[kind];
        return (
          <div key={kind} className={fm.measure} data-kind={kind}>
            <span>{w[kind]}</span>
            <b>{pct === undefined ? '–' : `${screenNumberText(Math.round(pct), locale)}%`}</b>
          </div>
        );
      })}
    </div>
  );
}

function workSummary(x: DeskFlowMachineWork, fw: FlowWords, locale: string | undefined) {
  const name = x.kind === 'app' ? (x.platform ? fw.apps[x.platform] : fw.appsLabel) : fw.machine.work[x.kind];
  const threads =
    x.n === undefined ? undefined : x.n === 1 ? fw.threadsOne : fillWords(fw.threadsMany, { n: x.n });
  const detail =
    x.kind === 'code'
      ? [threads, x.helpers ? fillWords(fw.helpers, { n: x.helpers }) : undefined]
      : [
          x.what ? (x.kind === 'candidate' ? releaseName(x.what, fw, locale) : branch(x.what)) : undefined,
          x.step,
        ];
  return {
    label:
      x.kind === 'code' && x.n !== undefined
        ? x.n === 1
          ? fw.threadsOne
          : fillWords(fw.machine.threads, { n: x.n })
        : (x.label ?? name),
    text: [x.label ?? name, ...detail].filter(Boolean).join(' · '),
  };
}
