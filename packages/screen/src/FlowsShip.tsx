/**
 * The Software page's builds (FlowsView.tsx): tests, landing, CI, the candidate, Beta, Production and the phone apps,
 * as stops on one track.
 */

import type { ReactNode } from 'react';
import f from './flows.module.css';
import { LABEL_Y, LANES_H, LANES_Y, SHIP_W, SHIP_X } from './flowsLayout';
import { branch, elapsed, type FlowWords, parse, type Words } from './flowsText';
import { cx, Mark } from './parts';
import fs from './ship.module.css';
import type { DeskFlowJob, DeskFlowShip, DeskFlowsView } from './types';
import { agoText, clockText, fillWords } from './words';

/* The builds ----------------------------------------------------------------------------------------------------- */

/** How many build steps run now: the tests, the land, CI, the candidate and the phone apps. */
export function shipRunning(ship: DeskFlowShip | undefined): number {
  if (!ship) return 0;
  const jobs = [
    ...ship.tests,
    ...ship.ci,
    ...(ship.land.now ? [ship.land.now] : []),
    ...(ship.release.candidate ? [ship.release.candidate] : []),
    ...ship.apps.map((a) => a.job),
  ];
  return jobs.filter((j) => j.state === 'running').length;
}

export function ShipLabel({ v, words, down }: { v: DeskFlowsView; words: FlowWords; down: boolean }) {
  const running = shipRunning(v.ship);
  return (
    <div className={f.label} style={{ left: SHIP_X, top: LABEL_Y }}>
      {words.ship}
      <em className={cx(down && f.downText, !down && running > 0 && f.liveText)}>
        {down ? words.down.builds : running > 0 ? fillWords(words.running, { n: running }) : words.quiet}
      </em>
    </div>
  );
}

/** How a station is: lit while something runs, amber while something waits or failed, dimmed while all is quiet. */
type StationState = 'live' | 'wait' | 'bad' | 'done' | 'idle';
export function stationState(jobs: readonly (DeskFlowJob | undefined)[]): StationState {
  const there = jobs.filter((j): j is DeskFlowJob => !!j);
  if (there.some((j) => j.state === 'running')) return 'live';
  if (there.some((j) => j.state === 'failed')) return 'bad';
  if (there.some((j) => j.state === 'waiting' || j.state === 'queued')) return 'wait';
  if (there.some((j) => j.state === 'passed')) return 'done';
  return 'idle';
}

export function jobEnd(
  job: DeskFlowJob,
  words: Words,
  now: number,
  timeZone: string | undefined,
  locale?: string,
) {
  const fw = words.flows;
  switch (job.state) {
    case 'running': {
      if (job.progress !== undefined) return `${job.progress} %`;
      return elapsed(job.at, now, words, locale) ?? fw.job.running;
    }
    case 'passed': {
      const at = parse(job.at);
      return (
        <span className={f.okText}>
          {fw.job.passed}
          {Number.isFinite(at) ? ` ${clockText(at, timeZone, locale)}` : ''}
        </span>
      );
    }
    case 'failed':
      return <span className={f.badText}>{fw.job.failed}</span>;
    case 'waiting':
      return <span className={f.warnText}>{fw.job.waiting}</span>;
    case 'queued':
      return <span className={f.quietText}>{fw.job.queued}</span>;
    default:
      return <span className={f.quietText}>{fw.job.idle}</span>;
  }
}

export function Bar({ job }: { job: DeskFlowJob | undefined }) {
  if (!job || (job.state !== 'running' && job.progress === undefined)) return <div className={fs.barSpace} />;
  const p = job.state === 'passed' ? 100 : Math.max(0, Math.min(100, job.progress ?? 0));
  return (
    <div className={fs.bar} data-state={job.state} data-unknown={job.progress === undefined || undefined}>
      <i style={{ width: job.progress === undefined ? undefined : `${p}%` }} />
    </div>
  );
}

/** Running jobs first, then the rest in their order. */
const busyFirst = (jobs: readonly DeskFlowJob[]) =>
  [...jobs].sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running'));

export function Station({
  station,
  name,
  state,
  where,
  right,
  children,
  bar,
}: {
  station: string;
  name: string;
  state: StationState;
  /** The machine it runs on. */
  where?: string | undefined;
  right?: ReactNode;
  children?: ReactNode;
  bar?: ReactNode;
}) {
  return (
    <div className={fs.station} data-state={state} data-station={station}>
      <div className={fs.stationHead}>
        <b>{name}</b>
        {where && <span className={fs.where}>{where}</span>}
        {right !== undefined && <span className={fs.stationRight}>{right}</span>}
      </div>
      <div className={fs.stationLine}>{children}</div>
      {bar}
    </div>
  );
}

export function Ship({
  ship,
  words,
  now,
  locale,
  timeZone,
}: {
  ship: DeskFlowShip | undefined;
  words: Words;
  now: number;
  locale: string | undefined;
  timeZone: string | undefined;
}) {
  const fw = words.flows;
  const tests = busyFirst(ship?.tests ?? []);
  const ci = busyFirst(ship?.ci ?? []);
  const land = ship?.land ?? { queue: [] };
  const release = ship?.release ?? {};
  const cand = release.candidate;
  const t0 = tests[0];
  const c0 = ci[0];
  const apps = (ship?.apps ?? []).slice(0, 2);
  const queue = land.queue.filter((q) => q !== land.now?.what);
  const what = (s: string | undefined) => (s ? <span className={fs.what}>{branch(s)}</span> : null);
  const sub = (s: string | undefined) => (s ? <span className={fs.sub}>{s}</span> : null);
  return (
    <div
      className={cx(f.card, fs.ship)}
      style={{ left: SHIP_X, top: LANES_Y, width: SHIP_W, height: LANES_H }}
    >
      <span className={fs.rail} />
      <Station
        station="tests"
        name={fw.tests}
        state={stationState(tests)}
        where={t0?.label}
        right={
          t0
            ? tests.filter((t) => t.state === 'running').length > 1
              ? fillWords(fw.running, { n: tests.filter((t) => t.state === 'running').length })
              : jobEnd(t0, words, now, timeZone, locale)
            : undefined
        }
        bar={<Bar job={t0} />}
      >
        {t0 ? (
          <>
            {what(t0.what)}
            {sub(t0.step)}
            {tests[1] && (
              <span className={fs.chips}>
                <span>{tests[1].what ? branch(tests[1].what) : tests[1].label}</span>
              </span>
            )}
          </>
        ) : (
          sub(fw.nothingTesting)
        )}
      </Station>
      <Station
        station="land"
        name={fw.land}
        state={land.now ? stationState([land.now]) : queue.length ? 'wait' : 'idle'}
        right={land.now ? jobEnd(land.now, words, now, timeZone, locale) : undefined}
        bar={<Bar job={land.now} />}
      >
        {land.now ? (
          <>
            {what(land.now.what)}
            {sub(land.now.step ?? fw.job[land.now.state])}
          </>
        ) : (
          sub(queue.length ? fw.job.queued : fw.nothingWaiting)
        )}
        {queue.length > 0 && (
          <span className={fs.chips}>
            <span>
              {queue.length === 1
                ? fillWords(fw.nextUp, { what: branch(queue[0] ?? '') })
                : fillWords(fw.queued, { n: queue.length })}
            </span>
          </span>
        )}
      </Station>
      <Station
        station="ci"
        name={fw.ci}
        state={stationState(ci)}
        where={c0?.state === 'running' ? c0.label : undefined}
        right={c0 ? jobEnd(c0, words, now, timeZone, locale) : undefined}
        bar={<Bar job={c0?.state === 'running' ? c0 : undefined} />}
      >
        {c0 ? (
          <>
            {what(c0.what ?? c0.label)}
            {sub(c0.step)}
            {ci[1] && (
              <span className={fs.chips}>
                <span>{[ci[1].label, fw.job[ci[1].state]].join(' ')}</span>
              </span>
            )}
          </>
        ) : (
          sub(fw.job.idle)
        )}
      </Station>
      <Station
        station="candidate"
        name={fw.candidate}
        state={stationState([cand])}
        right={cand ? jobEnd(cand, words, now, timeZone, locale) : undefined}
        bar={<Bar job={cand} />}
      >
        {cand ? (
          <>
            {what(cand.label)}
            {sub(cand.step ?? fw.job[cand.state])}
          </>
        ) : (
          sub(fw.candidateIdle)
        )}
      </Station>
      <Station
        station="beta"
        name={fw.beta}
        state={release.beta ? 'done' : 'idle'}
        right={whenText(release.beta?.at, now, words, timeZone, locale)}
      >
        {what(release.beta?.version ?? '–')}
        {sub(fw.betaLine)}
      </Station>
      <Station
        station="production"
        name={fw.production}
        state={release.production ? 'done' : 'idle'}
        right={fw.onYourWord}
      >
        {what(release.production?.version ?? '–')}
        {release.production?.at && sub(whenText(release.production.at, now, words, timeZone, locale))}
      </Station>
      <Station station="apps" name={fw.appsLabel} state={stationState(apps.map((a) => a.job))}>
        <span className={fs.apps}>
          {apps.map((app) => {
            const running = app.job.state === 'running';
            return (
              <span key={app.platform} className={fs.app} data-state={stationState([app.job])}>
                <span className={fs.appTop}>
                  <Mark
                    mark={app.platform === 'android' ? 'android' : 'iphone'}
                    name={fw.apps[app.platform]}
                    size={14}
                  />
                  <span>{app.version ?? fw.apps[app.platform]}</span>
                  <em>
                    {running || app.job.state !== 'passed'
                      ? jobEnd(app.job, words, now, timeZone, locale)
                      : ''}
                  </em>
                </span>
                <Bar
                  job={
                    running
                      ? app.job
                      : { ...app.job, progress: app.job.state === 'passed' ? 100 : app.job.progress }
                  }
                />
                <span className={fs.appWhat}>
                  {running
                    ? [app.job.step, app.job.label].filter(Boolean).join(' · ')
                    : app.job.state === 'passed' && app.to
                      ? fillWords(fw.onTo, { to: app.to })
                      : (app.job.step ?? app.job.label ?? ' ')}
                </span>
              </span>
            );
          })}
        </span>
      </Station>
    </div>
  );
}

/** When a release got there: “since 13:58” within the day, else how long ago. */
export function whenText(
  iso: string | undefined,
  now: number,
  words: Words,
  timeZone: string | undefined,
  locale: string | undefined,
): string {
  const at = parse(iso);
  if (!Number.isFinite(at)) return ' ';
  const clock = now - at < 20 * 3600_000 ? clockText(at, timeZone, locale) : agoText(at, now, locale);
  return fillWords(words.flows.since, { clock });
}
