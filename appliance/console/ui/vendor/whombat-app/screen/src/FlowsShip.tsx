/**
 * The Software page's Testing & Building column (FlowsView.tsx): three active pipeline cards (Tests, Land on main,
 * Candidate & CI) with machine tags, glowing progress bars and live ETAs, twin Beta/Production release tiles, and
 * twin Android/iPhone app cards.
 */

import type { ReactNode } from 'react';
import { LiveEta } from './FlowsParts';
import f from './flows.module.css';
import { LABEL_Y, SHIP_W, SHIP_X, UPPER_H, UPPER_Y } from './flowsLayout';
import { branch, elapsed, type FlowWords, jobEtaS, parse, type Words } from './flowsText';
import { cx, Mark } from './parts';
import fs from './ship.module.css';
import type { DeskFlowJob, DeskFlowShip, DeskFlowsView } from './types';
import { agoText, clockText, fillWords } from './words';

/** How many build steps run now: tests, land, CI, candidate and phone apps. */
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

export function shipFailed(ship: DeskFlowShip | undefined): boolean {
  if (!ship) return false;
  const jobs = [
    ...ship.tests,
    ...ship.ci,
    ...(ship.land.now ? [ship.land.now] : []),
    ...(ship.release.candidate ? [ship.release.candidate] : []),
    ...ship.apps.map((a) => a.job),
  ];
  return jobs.some((j) => j.state === 'failed');
}

export function ShipLabel({ v, words, down }: { v: DeskFlowsView; words: FlowWords; down: boolean }) {
  const running = shipRunning(v.ship);
  const failed = shipFailed(v.ship);
  return (
    <div className={f.label} style={{ left: SHIP_X, top: LABEL_Y, width: SHIP_W }}>
      {words.ship}
      <em className={cx((down || failed) && f.downText, !down && !failed && running > 0 && f.liveText)}>
        {down
          ? words.down.builds
          : running > 0
            ? fillWords(words.running, { n: running })
            : failed
              ? words.job.failed
              : words.quiet}
      </em>
    </div>
  );
}

/** How a pipeline card is: lit while running, bad when failed, warn while waiting/queued, done or idle. */
type StationState = 'live' | 'wait' | 'bad' | 'done' | 'idle';

export function stationState(jobs: readonly (DeskFlowJob | undefined)[]): StationState {
  const there = jobs.filter((j): j is DeskFlowJob => !!j);
  if (there.some((j) => j.state === 'failed')) return 'bad';
  if (there.some((j) => j.state === 'running')) return 'live';
  if (there.some((j) => j.state === 'waiting' || j.state === 'queued')) return 'wait';
  if (there.some((j) => j.state === 'passed')) return 'done';
  return 'idle';
}

/** Running jobs first, then failed, waiting, queued, passed. */
const JOB_RANK: Record<DeskFlowJob['state'], number> = {
  failed: 0,
  running: 1,
  waiting: 2,
  queued: 3,
  passed: 4,
  idle: 5,
};
const priorityFirst = (jobs: readonly DeskFlowJob[]) =>
  [...jobs].sort((a, b) => JOB_RANK[a.state] - JOB_RANK[b.state]);

function jobRight(
  job: DeskFlowJob,
  words: Words,
  now: number,
  at: string | undefined,
  still: boolean,
  timeZone: string | undefined,
  locale?: string,
): ReactNode {
  const fw = words.flows;
  switch (job.state) {
    case 'running': {
      const etaS = jobEtaS(job, now, 0);
      if (etaS !== undefined) return <LiveEta baseS={etaS} at={at} still={still} words={fw} />;
      if (job.progress !== undefined) return `${job.progress}\u00a0%`;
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

function ProgressBar({ job }: { job: DeskFlowJob | undefined }) {
  if (!job) return <div className={fs.track} data-state="idle" />;
  const active = job.state === 'running';
  const passed = job.state === 'passed';
  const failed = job.state === 'failed';
  const pct = passed
    ? 100
    : job.progress !== undefined
      ? Math.max(0, Math.min(100, job.progress))
      : active
        ? 38
        : 0;
  const unknown = active && job.progress === undefined;
  return (
    <div
      className={fs.track}
      data-state={failed ? 'bad' : active ? 'live' : passed ? 'done' : 'idle'}
      data-unknown={unknown || undefined}
    >
      {(pct > 0 || unknown) && <i className={fs.fill} style={unknown ? undefined : { width: `${pct}%` }} />}
    </div>
  );
}

export function Ship({
  ship,
  words,
  now,
  at,
  still,
  locale,
  timeZone,
}: {
  ship: DeskFlowShip | undefined;
  words: Words;
  now: number;
  at: string | undefined;
  still: boolean;
  locale: string | undefined;
  timeZone: string | undefined;
}) {
  const fw = words.flows;
  const tests = priorityFirst(ship?.tests ?? []);
  const ci = priorityFirst(ship?.ci ?? []);
  const land = ship?.land ?? { queue: [] };
  const release = ship?.release ?? {};
  const cand = release.candidate;
  const t0 = tests[0];
  const t1 = tests[1];
  const moreTests = Math.max(0, tests.length - 2);
  const c0 = ci[0];
  const apps = (ship?.apps ?? []).slice(0, 2);
  const queue = land.queue.filter((q) => q !== land.now?.what);
  const runningTests = tests.filter((t) => t.state === 'running').length;

  const mainText = (job: DeskFlowJob | undefined, fallback: string) => {
    if (!job) return fallback;
    const parts = [job.what ? branch(job.what) : undefined, job.step].filter(Boolean);
    return parts.length ? parts.join(' · ') : job.label;
  };

  const t1EtaS = t1?.state === 'running' ? jobEtaS(t1, now, 0) : undefined;
  const c0EtaS = c0?.state === 'running' ? jobEtaS(c0, now, 0) : undefined;
  const candState = stationState([cand, c0?.state === 'running' || c0?.state === 'failed' ? c0 : undefined]);

  return (
    <div className={fs.stack} style={{ left: SHIP_X, top: UPPER_Y, width: SHIP_W, height: UPPER_H }}>
      {/* 1. Tests card */}
      <div
        className={cx(f.card, fs.pipe, fs.pipeTests)}
        data-station="tests"
        data-state={stationState(tests)}
      >
        <div className={fs.pipeHead}>
          <i className={fs.dot} />
          <b className={fs.pipeName}>{fw.tests}</b>
          {t0?.label && <span className={fs.machineTag}>{t0.label}</span>}
          <span className={fs.eta}>
            {t0
              ? runningTests > 1 && jobEtaS(t0, now, 0) === undefined
                ? fillWords(fw.running, { n: runningTests })
                : jobRight(t0, words, now, at, still, timeZone, locale)
              : fw.job.idle}
          </span>
        </div>
        <div className={fs.pipeLine}>
          <span className={fs.pipeMain}>{mainText(t0, fw.nothingTesting)}</span>
          {t0?.progress !== undefined && t0.state === 'running' && (
            <span className={fs.pipePct}>{`${t0.progress}\u00a0%`}</span>
          )}
        </div>
        <ProgressBar job={t0} />
        <div className={fs.pipeSecondary}>
          {t1 ? (
            <>
              <span className={fs.secTag}>{t1.label}</span>
              <span className={fs.secMain}>{t1.what ? branch(t1.what) : (t1.step ?? fw.job[t1.state])}</span>
              <span className={fs.secRight}>
                {moreTests > 0 ? (
                  fillWords(fw.moreRuns, { n: moreTests })
                ) : t1EtaS !== undefined ? (
                  <LiveEta baseS={t1EtaS} at={at} still={still} words={fw} />
                ) : (
                  fw.job[t1.state]
                )}
              </span>
            </>
          ) : (
            <span className={fs.secMain}>
              {runningTests > 1 ? fillWords(fw.running, { n: runningTests }) : '\u00a0'}
            </span>
          )}
        </div>
      </div>

      {/* 2. Land on main card */}
      <div
        className={cx(f.card, fs.pipe, fs.pipeLand)}
        data-station="land"
        data-state={land.now ? stationState([land.now]) : queue.length ? 'wait' : 'idle'}
      >
        <div className={fs.pipeHead}>
          <i className={fs.dot} />
          <b className={fs.pipeName}>{fw.land}</b>
          {land.now?.label && land.now.label.toLowerCase() !== 'land' && (
            <span className={fs.machineTag}>{land.now.label}</span>
          )}
          <span className={fs.eta}>
            {land.now ? jobRight(land.now, words, now, at, still, timeZone, locale) : fw.job.idle}
          </span>
        </div>
        <div className={fs.pipeLine}>
          <span className={fs.pipeMain}>
            {land.now
              ? mainText(land.now, fw.job[land.now.state])
              : queue.length
                ? fw.job.queued
                : fw.nothingWaiting}
          </span>
          {land.now?.progress !== undefined && land.now.state === 'running' && (
            <span className={fs.pipePct}>{`${land.now.progress}\u00a0%`}</span>
          )}
        </div>
        <ProgressBar job={land.now} />
        <div className={fs.pipeSecondary}>
          {queue.length > 0 ? (
            <>
              <span className={fs.secMain}>
                {queue.length === 1
                  ? fillWords(fw.nextUp, { what: branch(queue[0] ?? '') })
                  : fillWords(fw.nextUp, { what: branch(queue[0] ?? '') })}
              </span>
              {queue.length > 1 && (
                <span className={fs.secRight}>{fillWords(fw.queued, { n: queue.length })}</span>
              )}
            </>
          ) : (
            <span className={fs.secMain}>{land.now ? fw.nothingWaiting : '\u00a0'}</span>
          )}
        </div>
      </div>

      {/* 3. Candidate & CI card */}
      <div className={cx(f.card, fs.pipe, fs.pipeCand)} data-station="candidate" data-state={candState}>
        <div className={fs.pipeHead}>
          <i className={fs.dot} />
          <b className={fs.pipeName}>{fw.candidate}</b>
          <span className={fs.eta}>
            {cand ? jobRight(cand, words, now, at, still, timeZone, locale) : fw.job.idle}
          </span>
        </div>
        <div className={fs.pipeLine}>
          <span className={fs.pipeMain}>
            {cand
              ? [cand.label, cand.step ?? fw.job[cand.state]].filter(Boolean).join(' · ')
              : fw.candidateIdle}
          </span>
          {cand?.progress !== undefined && cand.state === 'running' && (
            <span className={fs.pipePct}>{`${cand.progress}\u00a0%`}</span>
          )}
        </div>
        <ProgressBar job={cand} />
        <div className={fs.pipeSecondary} data-station="ci">
          {c0 ? (
            <>
              <span className={fs.secTag}>{fw.ci}</span>
              <span className={fs.secMain}>
                {[c0.label, c0.what ? branch(c0.what) : undefined, c0.step].filter(Boolean).join(' · ')}
              </span>
              <span className={fs.secRight}>
                {c0.state === 'running' ? (
                  c0EtaS !== undefined ? (
                    <LiveEta baseS={c0EtaS} at={at} still={still} words={fw} />
                  ) : (
                    fw.job.running
                  )
                ) : (
                  fw.job[c0.state]
                )}
              </span>
            </>
          ) : (
            <span className={fs.secMain}>
              {fw.ci} · {fw.job.idle}
            </span>
          )}
        </div>
      </div>

      {/* 4. Twin Beta & Production channel tiles */}
      <div className={fs.twinRow}>
        <div
          className={cx(f.card, fs.chanTile)}
          data-station="beta"
          data-state={release.beta ? 'done' : 'idle'}
        >
          <div className={fs.chanHead}>
            <i />
            <span>{fw.beta}</span>
            <span className={fs.chanTime}>{whenText(release.beta?.at, now, words, timeZone, locale)}</span>
          </div>
          <div className={fs.chanVer}>
            <b>{release.beta?.version ?? '–'}</b>
          </div>
        </div>
        <div
          className={cx(f.card, fs.chanTile)}
          data-station="production"
          data-state={release.production ? 'done' : 'idle'}
        >
          <div className={fs.chanHead}>
            <i className={fs.ring} />
            <span>{fw.production}</span>
            <span className={fs.chanTime}>{fw.onYourWord}</span>
          </div>
          <div className={fs.chanVer}>
            <b>{release.production?.version ?? '–'}</b>
          </div>
        </div>
      </div>

      {/* 5. Twin Android & iPhone app tiles */}
      <div className={fs.twinRow} data-station="apps">
        {(['android', 'ios'] as const).map((platform) => {
          const app = apps.find((a) => a.platform === platform);
          const running = app?.job.state === 'running';
          const st = app ? stationState([app.job]) : 'idle';
          const right = !app
            ? fw.job.idle
            : running
              ? jobRight(app.job, words, now, at, still, timeZone, locale)
              : app.job.state === 'passed'
                ? fw.shipped
                : fw.job[app.job.state];
          const sub = !app
            ? '\u00a0'
            : running
              ? [app.job.step, app.job.label].filter(Boolean).join(' · ')
              : app.job.state === 'passed' && app.to
                ? fillWords(fw.onTo, { to: app.to })
                : (app.job.step ?? app.job.label ?? '\u00a0');
          return (
            <div key={platform} className={cx(f.card, fs.appTile)} data-state={st}>
              <div className={fs.appHead}>
                <Mark
                  mark={platform === 'android' ? 'android' : 'iphone'}
                  name={fw.apps[platform]}
                  size={14}
                />
                <span className={fs.appVer}>{app?.version ?? fw.apps[platform]}</span>
                <em className={fs.appEta}>{right}</em>
              </div>
              <ProgressBar
                job={
                  app
                    ? running
                      ? app.job
                      : { ...app.job, progress: app.job.state === 'passed' ? 100 : app.job.progress }
                    : undefined
                }
              />
              <span className={fs.appSub}>{sub}</span>
            </div>
          );
        })}
      </div>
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
  if (!Number.isFinite(at)) return '\u00a0';
  const clock = now - at < 20 * 3600_000 ? clockText(at, timeZone, locale) : agoText(at, now, locale);
  return fillWords(words.flows.since, { clock });
}
