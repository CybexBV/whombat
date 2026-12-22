/**
 * “How it works” over the Software page (FlowsView.tsx): how a change gets to people in five steps, with today's
 * numbers, what happens when a check finds a problem, and what the colours mean.
 */

import { FLOWS_STAGE } from './flowsLayout';
import { type FlowWords, parse } from './flowsText';
import m from './how.module.css';
import { useEnv } from './parts';
import type { DeskFlowsView } from './types';
import { clockText, fillWords } from './words';

export function HowItWorks({
  v,
  words,
  onClose,
}: {
  v: DeskFlowsView;
  words: FlowWords;
  onClose: () => void;
}) {
  const env = useEnv();
  const w = words.how;
  const night = v.ship?.night;
  const nightAt = parse(night?.at);
  const today = v.ship?.today;
  const atWork = v.threads.filter((t) => t.state !== 'waiting').length + (v.more ?? 0);
  const machines = v.machines ?? [];
  const here = machines.find((x) => x.work?.some((k) => k.kind === 'code'))?.name;
  const there = machines.find((x) => x.name !== here && x.work?.some((k) => k.kind === 'tests'))?.name;
  const stops = [
    {
      name: w.written,
      say: w.writtenText,
      today: atWork === 1 ? w.writtenTodayOne : atWork ? fillWords(w.writtenToday, { n: atWork }) : undefined,
    },
    {
      name: w.checked,
      say: fillWords(w.checkedText, { here: here ?? w.here, there: there ?? w.there }),
      today: today ? fillWords(w.checkedToday, { n: today.checked }) : undefined,
    },
    {
      name: w.joined,
      say: w.joinedText,
      today: today ? fillWords(w.joinedToday, { n: today.joined }) : undefined,
    },
    {
      name: w.released,
      say: w.releasedText,
      today: today
        ? today.released === 1
          ? w.releasedTodayOne
          : fillWords(w.releasedToday, { n: today.released })
        : undefined,
    },
    { name: w.production, say: w.productionText, today: w.productionToday },
  ];
  return (
    <div
      className={m.explainBack}
      style={{ width: FLOWS_STAGE.width, height: FLOWS_STAGE.height }}
      data-how-panel=""
    >
      <button type="button" className={m.exHit} aria-label={w.close} onClick={onClose} />
      <div className={m.explain} role="dialog" aria-label={w.title}>
        <div className={m.exHead}>
          <b>{w.title}</b>
          <span className={m.exClose}>{w.close}</span>
        </div>
        <div className={m.exStops}>
          {stops.map((s, i) => (
            <div key={s.name} className={m.exStop} data-stop={i}>
              <div className={m.exNum}>{i + 1}</div>
              <b>{s.name}</b>
              <p>{s.say}</p>
              <em>{s.today ?? ' '}</em>
            </div>
          ))}
          <svg className={m.exLoop} viewBox="0 0 420 70" aria-hidden="true">
            <path d="M 300 4 C 300 52, 270 60, 198 60 C 126 60, 96 52, 96 4" />
            <path className={m.exArrow} d="M 89 14 L 96 3 L 103 14" />
          </svg>
          <div className={m.exLoopText}>
            <b>{w.loopTitle}</b> {fillWords(w.loop, { n: today?.caught ?? 0 })}
          </div>
        </div>
        <div className={m.exLegend}>
          <span className={m.tone} data-tone="live">
            <i />
            {w.ok}
          </span>
          <span className={m.tone} data-tone="fix">
            <i />
            {w.warn}
          </span>
          <span className={m.tone} data-tone="bad">
            <i />
            {w.bad}
          </span>
          {night?.state === 'passed' && Number.isFinite(nightAt) && (
            <span className={m.night}>
              {fillWords(words.night.passed, { clock: clockText(nightAt, env.timeZone, env.locale) })}
            </span>
          )}
          {night?.state === 'running' && <span className={m.night}>{words.night.running}</span>}
        </div>
      </div>
    </div>
  );
}
