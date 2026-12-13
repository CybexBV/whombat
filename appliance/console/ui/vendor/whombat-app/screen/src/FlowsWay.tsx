/**
 * Check, join and release for the Software screen. A linked thread names its work once. Builds that keep going
 * after their thread ends still need their own name and progress.
 */

import type { CSSProperties } from 'react';
import type { Spotlight } from './FlowsCanvas';
import { LiveEta } from './FlowsParts';
import { whenText } from './FlowsShip';
import f from './flows.module.css';
import {
  type ChangeSlot,
  CODE_X,
  FLOWS_STAGE,
  LABEL_Y,
  NOW_H,
  NOW_Y,
  RAIL_INSET,
  RAIL_OFFSET,
  RAIL_W,
  SHIP_W,
  SHIP_X,
  WAY_APPS_H,
  WAY_APPS_Y,
  WAY_RELEASE_BOX,
  WAY_RELEASE_CONDUIT_X,
  WAY_RELEASE_X,
  type WayStream,
  type WayStreamTone,
} from './flowsLayout';
import { type FlowWords, jobEtaS, releaseName, type Words } from './flowsText';
import { cx, Mark } from './parts';
import type { DeskFlowChange, DeskFlowShip, DeskFlowsView, DeskFlowThread } from './types';
import m from './way.module.css';
import {
  appTone,
  type ChangeLook,
  changeLook,
  changesInOrder,
  onItsWay,
  releaseLook,
  WAY_STOPS,
  type WayTone,
} from './wayText';
import { clockText, fillWords } from './words';

interface TimeOpts {
  now: number;
  at: string | undefined;
  still: boolean;
  locale: string | undefined;
  timeZone: string | undefined;
}

export function WayLabel({
  ship,
  words,
  down,
  onHow,
}: {
  ship: DeskFlowShip;
  words: FlowWords;
  down: boolean;
  onHow?: (() => void) | undefined;
}) {
  const hidden = (ship.changes ?? []).filter(onItsWay).length - 6;
  return (
    <>
      <div className={m.stopsHead} style={{ left: SHIP_X, top: LABEL_Y, width: SHIP_W }}>
        {down ? (
          <span className={f.downText}>{words.down.builds}</span>
        ) : (
          !!ship.changes?.length && WAY_STOPS.map((s) => <span key={s}>{words.stop[s]}</span>)
        )}
      </div>
      {hidden > 0 && (
        <div className={m.more} style={{ left: SHIP_X - 62, top: LABEL_Y }}>
          {fillWords(words.way.more, { n: hidden })}
        </div>
      )}
      {onHow && (
        <button
          type="button"
          className={m.how}
          data-how=""
          onClick={onHow}
          aria-label={words.way.how}
          title={words.way.how}
        >
          ?
        </button>
      )}
    </>
  );
}

function Journey({ look, parts }: { look: ChangeLook; parts?: number | undefined }) {
  return (
    <div className={m.journey} aria-hidden="true">
      {WAY_STOPS.map((stop, i) => {
        const tone: WayTone = i < look.stop ? 'done' : i === look.stop ? look.tone : 'idle';
        const ticks = parts && parts > 1 && parts <= 8 && (tone === 'live' || tone === 'fix') ? parts : 0;
        const pct = tone === 'done' ? 100 : i === look.stop ? look.pct : 0;
        return (
          <div
            key={stop}
            data-junction={i === 1 ? 'check-join' : i === 2 ? 'join-release' : undefined}
            className={cx(m.tone, m.seg)}
            data-tone={tone}
          >
            <span
              className={m.line}
              data-ticks={ticks || undefined}
              style={{ '--parts': ticks || 1 } as CSSProperties}
            >
              <i style={{ width: `${pct ?? 0}%` }} />
            </span>
            <span className={m.node}>
              {tone === 'done' ? (
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m5 12 4.5 4.5L19 7" />
                </svg>
              ) : tone === 'fix' ? (
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M4 10a8 8 0 1 1 2 8M4 4v6h6" />
                </svg>
              ) : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Right({ look, words, t }: { look: ChangeLook; words: FlowWords; t: TimeOpts }) {
  if (look.etaS !== undefined) return <LiveEta baseS={look.etaS} at={t.at} still={t.still} words={words} />;
  if (look.right) return <>{look.right}</>;
  if (look.pct !== undefined && look.tone === 'live') return <>{`${look.pct} %`}</>;
  return null;
}

function ChangeRow({
  slot,
  look,
  threadTitle,
  portTone,
  dim,
  onSelect,
  words,
  t,
}: {
  slot: ChangeSlot;
  look: ChangeLook;
  threadTitle: string | undefined;
  portTone?: WayStreamTone | undefined;
  dim?: boolean | undefined;
  onSelect?: (() => void) | undefined;
  words: FlowWords;
  t: TimeOpts;
}) {
  const { change: c, placement, y, h } = slot;
  const title = c.title ?? words.change.hidden;
  const offset = placement === 'full' ? SHIP_X - CODE_X : 0;
  const named = placement === 'separate' || (placement === 'paired' && c.title && c.title !== threadTitle);
  return (
    <div
      className={cx(f.card, m.tone, m.change, onSelect && f.interactive)}
      data-tone={look.tone}
      data-change={c.id}
      data-stop={c.stop}
      data-dim={dim || undefined}
      data-placement={placement}
      style={
        {
          top: y,
          height: h,
          left: SHIP_X - offset,
          width: SHIP_W + offset,
          '--rail-offset': `${RAIL_OFFSET}px`,
        } as CSSProperties
      }
    >
      {onSelect && (
        <button
          type="button"
          className={f.hit}
          aria-label={title}
          aria-description={look.say}
          onClick={onSelect}
        />
      )}
      {portTone && <span className={m.changePort} data-port-tone={portTone} aria-hidden="true" />}
      {placement === 'full' && (
        <div className={m.changeTop}>
          <b>{title}</b>
          <span>{[c.project, look.where].filter(Boolean).join(' · ')}</span>
        </div>
      )}
      <div className={m.progress} style={{ width: RAIL_W, right: RAIL_INSET - 1 }}>
        <Journey look={look} parts={c.of} />
        <div className={m.changeSay}>
          <span title={look.say}>{named ? title : look.say}</span>
          {(named || !look.right) && (
            <em className={m.changeRight}>
              <Right look={look} words={words} t={t} />
            </em>
          )}
        </div>
      </div>
    </div>
  );
}

export function Way({
  ship,
  shown,
  threads,
  wayStreams,
  countPop,
  activeNodes,
  onSpotlight,
  words,
  now,
  at,
  still,
  locale,
  timeZone,
}: {
  ship: DeskFlowShip;
  shown: readonly ChangeSlot[];
  threads: readonly DeskFlowThread[];
  wayStreams?: readonly WayStream[] | undefined;
  countPop?: readonly [number, number, number, number] | undefined;
  activeNodes?: ReadonlySet<string> | null | undefined;
  onSpotlight?: ((next: Exclude<Spotlight, null>) => void) | undefined;
  words: Words;
} & TimeOpts) {
  const fw = words.flows;
  const t: TimeOpts = { now, at, still, locale, timeZone };
  const look = (c: DeskFlowChange) =>
    changeLook(c, fw, { now, candidate: ship.release.candidate, timeZone, locale });
  const rel = releaseLook(ship, fw, { now, timeZone, locale });
  const cand = ship.release.candidate;
  const relPct = rel.pct ?? (rel.tone === 'done' ? 100 : undefined);
  const hasReleaseCargo = (ship.changes ?? []).some((c) => c.stop === 'release' && c.ships !== false);

  const changePorts = new Map<string, WayStreamTone>();
  let relStream: WayStream | undefined;
  const appLive: Record<'android' | 'ios', boolean> = { android: false, ios: false };
  for (const s of wayStreams ?? []) {
    if (s.kind === 'release') {
      relStream = s;
    } else if (s.kind === 'app') {
      if (s.nodes.includes('app:android')) appLive.android = true;
      if (s.nodes.includes('app:ios')) appLive.ios = true;
    } else if (s.kind === 'check' || s.kind === 'join' || s.kind === 'fix' || s.kind === 'wait') {
      const ch = s.nodes.find((n) => n.startsWith('change:'));
      if (ch) changePorts.set(ch.slice(7), s.tone);
    }
  }
  return (
    <>
      {shown.map((slot) => {
        const c = slot.change;
        return (
          <ChangeRow
            key={c.id}
            slot={slot}
            look={look(c)}
            threadTitle={c.thread ? threads.find((t) => t.id === c.thread)?.title : undefined}
            portTone={changePorts.get(c.id)}
            dim={!!activeNodes && !activeNodes.has(`change:${c.id}`)}
            onSelect={onSpotlight ? () => onSpotlight({ type: 'change', id: c.id }) : undefined}
            words={fw}
            t={t}
          />
        );
      })}

      {/* 2. Whombat's releases */}
      <div
        className={cx(f.card, m.tone, m.release, onSpotlight && f.interactive)}
        data-tone={rel.tone}
        data-station="release"
        style={{
          left: WAY_RELEASE_X,
          top: WAY_RELEASE_BOX.y,
          width: WAY_RELEASE_BOX.w,
          height: WAY_RELEASE_BOX.h,
        }}
        data-dim={(activeNodes && !activeNodes.has('release')) || undefined}
      >
        {onSpotlight && (
          <button
            type="button"
            className={f.hit}
            aria-label={rel.title}
            onClick={() => onSpotlight({ type: 'release' })}
          />
        )}
        {relStream && (
          <span
            className={m.relPortTop}
            data-port-tone={relStream.tone}
            style={{ left: WAY_RELEASE_CONDUIT_X - WAY_RELEASE_X }}
            aria-hidden="true"
          />
        )}
        <div className={m.relHead}>
          <i className={m.toneDot} />
          <b>{rel.title}</b>
          <em>
            {rel.etaS !== undefined ? (
              <LiveEta baseS={rel.etaS} at={at} still={still} words={fw} />
            ) : (
              rel.right
            )}
          </em>
        </div>
        {(relPct !== undefined || (rel.tone === 'live' && cand) || hasReleaseCargo) && (
          <div className={cx(m.tone, m.relTrack)} data-tone={rel.tone}>
            {(relPct !== undefined || (rel.tone === 'live' && cand)) && (
              <i style={{ width: `${relPct ?? 38}%` }} />
            )}
          </div>
        )}
        <div className={m.relSay}>{rel.say}</div>
        <div className={m.channels}>
          <div data-station="beta">
            <span className={m.chanName}>
              <i className={cx(m.chanDot, rel.tone === 'live' && m.chanPulse)} />
              {fw.beta}
            </span>
            <b>{releaseName(ship.release.beta?.version, fw, locale)}</b>
            <em>{whenText(ship.release.beta?.at, now, words, timeZone, locale)}</em>
          </div>
          <div data-station="production">
            <span className={m.chanName}>
              <i className={cx(m.chanDot, m.ring)} />
              {fw.production}
            </span>
            <b>{releaseName(ship.release.production?.version, fw, locale)}</b>
            <em>{fw.onYourWord}</em>
          </div>
        </div>
      </div>

      {/* 3. The phone apps */}
      <div
        className={m.twin}
        data-station="apps"
        style={{ left: WAY_RELEASE_X, top: WAY_APPS_Y, width: WAY_RELEASE_BOX.w, height: WAY_APPS_H }}
      >
        {(['android', 'ios'] as const).map((platform) => {
          const app = ship.apps.find((a) => a.platform === platform);
          const tone: WayTone = app ? appTone(app.job) : 'idle';
          const running = app?.job.state === 'running';
          const etaS = app && running ? jobEtaS(app.job, now) : undefined;
          const doneAt = app?.job.state === 'passed' ? Date.parse(app.job.at ?? '') : Number.NaN;
          const right = !app ? (
            fw.job.idle
          ) : running ? (
            etaS !== undefined ? (
              <LiveEta baseS={etaS} at={at} still={still} words={fw} />
            ) : app.job.progress !== undefined ? (
              `${app.job.progress} %`
            ) : (
              fw.job.running
            )
          ) : app.job.state === 'passed' ? (
            fw.app.out
          ) : (
            fw.job[app.job.state]
          );
          const say = !app
            ? ' '
            : running && app.to
              ? fillWords(fw.app.building, { to: app.to })
              : app.job.state === 'passed' && app.to && Number.isFinite(doneAt)
                ? fillWords(fw.app.onSince, { to: app.to, clock: clockText(doneAt, timeZone, locale) })
                : app.job.state === 'passed' && app.to
                  ? fillWords(fw.onTo, { to: app.to })
                  : (app.job.step ?? app.job.label ?? ' ');
          const pct = !app
            ? 0
            : app.job.state === 'passed'
              ? 100
              : Math.max(0, Math.min(100, app.job.progress ?? (running ? 38 : 0)));
          return (
            <div
              key={platform}
              className={cx(f.card, m.tone, m.app, onSpotlight && f.interactive)}
              data-tone={tone}
              data-app={platform}
              title={say}
              data-dim={(activeNodes && !activeNodes.has(`app:${platform}`)) || undefined}
            >
              {onSpotlight && (
                <button
                  type="button"
                  className={f.hit}
                  aria-label={fw.apps[platform]}
                  aria-description={say}
                  onClick={() => onSpotlight({ type: 'app', platform })}
                />
              )}
              {appLive[platform] && <span className={m.appPortTop} aria-hidden="true" />}
              <div className={m.appHead}>
                <Mark
                  mark={platform === 'android' ? 'android' : 'iphone'}
                  name={fw.apps[platform]}
                  size={17}
                />
                <b>{fw.apps[platform]}</b>
                <span>{app?.version}</span>
                <em>{right}</em>
              </div>
              <div className={cx(m.tone, m.relTrack)} data-tone={tone}>
                {pct > 0 && <i style={{ width: `${pct}%` }} />}
              </div>
            </div>
          );
        })}
      </div>

      {/* The day’s totals stay at the top even as the rows fill up. */}
      <SafetyNet ship={ship} countPop={countPop} dim={!!activeNodes} words={fw} t={t} />
    </>
  );
}

function SafetyNet({
  ship,
  countPop,
  dim,
  words,
  t,
}: {
  ship: DeskFlowShip;
  countPop?: readonly [number, number, number, number] | undefined;
  dim?: boolean | undefined;
  words: FlowWords;
  t: TimeOpts;
}) {
  const today = ship.today;
  const night = ship.night;
  const w = words.night;
  const at = Date.parse(night?.at ?? '');
  const others = night?.others ?? 0;
  const tone: WayTone = !night
    ? 'idle'
    : night.state === 'failed'
      ? 'bad'
      : night.state === 'running'
        ? 'live'
        : 'done';
  // With other projects to name, the time gives way so both fit.
  const clock = Number.isFinite(at) && !others ? clockText(at, t.timeZone, t.locale) : '';
  const say = !night
    ? undefined
    : night.state === 'failed'
      ? w.failed
      : night.state === 'running'
        ? w.running
        : clock
          ? fillWords(w.passed, { clock })
          : fillWords(w.passed, { clock: '' }).replace(/\s*·\s*$/, '');
  if (!today && !night) return null;
  return (
    <div
      className={cx(m.tone, m.net)}
      style={{ top: NOW_Y, height: NOW_H }}
      data-tone={tone}
      data-station="today"
      data-dim={dim || undefined}
    >
      {today && (
        <div className={m.netStats}>
          <em>{words.day}</em>
          <span>
            <b key={countPop?.[0] ?? 0} data-pop={(countPop?.[0] ?? 0) > 0 ? '' : undefined}>
              {today.checked}
            </b>
            {words.today.checked}
          </span>
          <span className={m.caught}>
            <b key={countPop?.[1] ?? 0} data-pop={(countPop?.[1] ?? 0) > 0 ? '' : undefined}>
              {today.caught}
            </b>
            {today.caught === 1 ? words.today.caughtOne : words.today.caughtMany}
          </span>
          <span>
            <b key={countPop?.[2] ?? 0} data-pop={(countPop?.[2] ?? 0) > 0 ? '' : undefined}>
              {today.joined}
            </b>
            {words.today.joined}
          </span>
          <span>
            <b key={countPop?.[3] ?? 0} data-pop={(countPop?.[3] ?? 0) > 0 ? '' : undefined}>
              {today.released}
            </b>
            {today.released === 1 ? words.today.releasedOne : words.today.releasedMany}
          </span>
        </div>
      )}
      {say && (
        <div className={m.night}>
          <i className={m.toneDot} />
          <span>{say}</span>
          {others > 0 && <em>{others === 1 ? w.othersOne : fillWords(w.othersMany, { n: others })}</em>}
        </div>
      )}
    </div>
  );
}

/** Each thread's change, by the thread's id, with how it looks. */
export function threadChanges(
  ship: DeskFlowShip | undefined,
  words: FlowWords,
  opts: { now: number; timeZone?: string | undefined; locale?: string | undefined },
): Map<string, ChangeLook> {
  const out = new Map<string, ChangeLook>();
  for (const c of changesInOrder(ship?.changes ?? [])) {
    if (!c.thread || out.has(c.thread)) continue;
    out.set(c.thread, changeLook(c, words, { ...opts, candidate: ship?.release.candidate }));
  }
  return out;
}

/** “How it works”: the journey in five stops with today's numbers, over the whole page. Any tap closes it. */
export function HowItWorks({
  v,
  words,
  onClose,
}: {
  v: DeskFlowsView;
  words: FlowWords;
  onClose: () => void;
}) {
  const w = words.how;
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
        </div>
      </div>
    </div>
  );
}
