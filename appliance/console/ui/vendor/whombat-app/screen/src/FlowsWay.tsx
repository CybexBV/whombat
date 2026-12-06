/**
 * The Software page's right column when the builds say where each change is (FlowsView.tsx): “On its way”, each
 * change named after its thread on three stops (check, join, release), the next Whombat release with Beta and
 * Production, the phone apps, and the day's safety net with last night's full check. “How it works” explains the
 * journey over the whole page, with today's numbers.
 */

import type { CSSProperties } from 'react';
import type { Spotlight } from './FlowsCanvas';
import { LiveEta } from './FlowsParts';
import { whenText } from './FlowsShip';
import f from './flows.module.css';
import {
  FLOWS_STAGE,
  LABEL_Y,
  MAKER_COLOUR,
  SHIP_W,
  SHIP_X,
  UPPER_H,
  UPPER_Y,
  WAY_RELEASE_CONDUIT_X,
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
  wayHeading,
} from './wayText';
import { clockText, fillWords } from './words';

/** Rows the changes' card has room for. */
const ROWS = 3;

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
  const changes = ship.changes ?? [];
  const live = changes.some((c) => onItsWay(c) && c.state === 'running');
  return (
    <div className={f.label} style={{ left: SHIP_X, top: LABEL_Y, width: SHIP_W }}>
      {words.way.title}
      <em className={cx(down ? f.downText : live && f.liveText)}>
        {down ? words.down.builds : wayHeading(changes, words)}
      </em>
      {onHow && (
        <button type="button" className={m.how} onClick={onHow} data-how="">
          {words.way.how} <i>›</i>
        </button>
      )}
    </div>
  );
}

/** A change's colour: the maker of the thread at work on it. */
function whoColour(c: DeskFlowChange, threads: readonly DeskFlowThread[]): string | undefined {
  const t = c.thread ? threads.find((x) => x.id === c.thread) : undefined;
  if (!t) return undefined;
  return t.who === 'other' ? 'var(--brand)' : MAKER_COLOUR[t.who];
}

const JUNCTIONS = ['check-join', 'join-release'] as const;

function Journey({ look, parts }: { look: ChangeLook; parts?: number | undefined }) {
  return (
    <div className={m.journey} aria-hidden="true">
      {WAY_STOPS.map((stop, i) => {
        const tone: WayTone = i < look.stop ? 'done' : i === look.stop ? look.tone : 'idle';
        const pct = i < look.stop ? 100 : i === look.stop ? look.pct : 0;
        const unknown = i === look.stop && look.pct === undefined && look.tone === 'live';
        const ticks =
          parts !== undefined &&
          parts >= 2 &&
          parts <= 8 &&
          i === look.stop &&
          (tone === 'live' || tone === 'fix')
            ? Array.from({ length: parts - 1 }, (_, k) => `t${k}`)
            : null;
        return (
          <div key={stop} className={cx(m.tone, m.seg)} data-tone={tone} data-unknown={unknown || undefined}>
            {(pct ?? 0) > 0 || unknown ? <i style={unknown ? undefined : { width: `${pct}%` }} /> : null}
            {ticks && (
              <span className={m.jTicks} data-ticks={parts}>
                {ticks.map((key) => (
                  <i key={key} />
                ))}
              </span>
            )}
          </div>
        );
      })}
      <div className={m.jNodes} data-junctions="">
        {JUNCTIONS.map((key, idx) => {
          const state =
            look.stop > idx ? 'done' : look.stop === idx && look.tone === 'fix' ? 'fix' : undefined;
          return <i key={key} className={m.jNode} data-junction={key} data-state={state} />;
        })}
      </div>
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
  c,
  look,
  colour,
  portTone,
  dim,
  onSelect,
  words,
  t,
}: {
  c: DeskFlowChange;
  look: ChangeLook;
  colour: string | undefined;
  portTone?: WayStreamTone | undefined;
  dim?: boolean | undefined;
  onSelect?: (() => void) | undefined;
  words: FlowWords;
  t: TimeOpts;
}) {
  const title = c.title ?? words.change.hidden;
  return (
    <div
      className={cx(m.tone, m.change, onSelect && f.interactive)}
      data-tone={look.tone}
      data-change={c.id}
      data-stop={c.stop}
      data-dim={dim || undefined}
      style={colour ? ({ '--who': colour } as CSSProperties) : undefined}
    >
      {onSelect && <button type="button" className={f.hit} aria-label={title} onClick={onSelect} />}
      {portTone && <span className={m.changePort} data-port-tone={portTone} aria-hidden="true" />}
      <div className={m.changeTop}>
        <span className={m.whoDot} />
        <b className={m.changeTitle}>{title}</b>
        {c.project && <span className={m.proj}>{c.project}</span>}
        <em className={m.changeRight}>
          <Right look={look} words={words} t={t} />
        </em>
      </div>
      <Journey look={look} parts={c.of} />
      <div className={m.changeSay}>
        <span>{look.say}</span>
        {look.where && <span className={m.where}>{look.where}</span>}
      </div>
    </div>
  );
}

export function Way({
  ship,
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
  threads: readonly DeskFlowThread[];
  wayStreams?: readonly WayStream[] | undefined;
  countPop?: readonly [number, number, number, number] | undefined;
  activeNodes?: ReadonlySet<string> | null | undefined;
  onSpotlight?: ((next: Exclude<Spotlight, null>) => void) | undefined;
  words: Words;
} & TimeOpts) {
  const fw = words.flows;
  const t: TimeOpts = { now, at, still, locale, timeZone };
  const changes = changesInOrder(ship.changes ?? []);
  const going = changes.filter(onItsWay);
  const shown = changes.slice(0, ROWS);
  const hidden = going.slice(ROWS);
  const look = (c: DeskFlowChange) =>
    changeLook(c, fw, { now, candidate: ship.release.candidate, timeZone, locale });
  const rel = releaseLook(ship, fw, { now, timeZone, locale });
  const cand = ship.release.candidate;
  const relPct = rel.pct ?? (rel.tone === 'done' ? 100 : undefined);
  const hasReleaseCargo = (ship.changes ?? []).some((c) => c.stop === 'release' && c.ships !== false);
  const firstHidden = hidden[0];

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
  const changesAnyActive = activeNodes ? shown.some((c) => activeNodes.has(`change:${c.id}`)) : true;
  const changesCardDim = Boolean(activeNodes && !changesAnyActive);

  return (
    <div className={m.stack} style={{ left: SHIP_X, top: UPPER_Y, width: SHIP_W, height: UPPER_H }}>
      {/* 1. The changes on their way */}
      <div
        className={cx(f.card, m.changes)}
        data-station="changes"
        data-going={going.length > 0 || undefined}
        data-dim={changesCardDim || undefined}
      >
        <div className={m.stopsHead}>
          {WAY_STOPS.map((s, i) => (
            <span key={s}>
              <b>{i + 1}</b>
              {fw.stop[s]}
            </span>
          ))}
        </div>
        {!going.length && (
          <div className={m.quiet}>
            <b>{fw.way.quiet}</b>
            {shown.length > 0 && <span>{fw.way.recent}</span>}
          </div>
        )}
        {shown.map((c) => (
          <ChangeRow
            key={c.id}
            c={c}
            look={look(c)}
            colour={whoColour(c, threads)}
            portTone={changePorts.get(c.id)}
            dim={activeNodes && !changesCardDim ? !activeNodes.has(`change:${c.id}`) : false}
            onSelect={onSpotlight ? () => onSpotlight({ type: 'change', id: c.id }) : undefined}
            words={fw}
            t={t}
          />
        ))}
        {firstHidden && (
          <div className={m.more}>
            {hidden.length === 1 && firstHidden.title
              ? fillWords(fw.way.moreOne, { what: firstHidden.title })
              : fillWords(fw.way.more, { n: hidden.length })}
          </div>
        )}
      </div>

      {/* 2. Whombat's releases */}
      <div
        className={cx(f.card, m.tone, m.release, onSpotlight && f.interactive)}
        data-tone={rel.tone}
        data-station="release"
        data-dim={activeNodes ? !activeNodes.has('release') : undefined}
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
            style={{ left: WAY_RELEASE_CONDUIT_X - SHIP_X }}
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
      <div className={m.twin} data-station="apps">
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
              data-dim={activeNodes ? !activeNodes.has(`app:${platform}`) : undefined}
            >
              {onSpotlight && (
                <button
                  type="button"
                  className={f.hit}
                  aria-label={fw.apps[platform]}
                  onClick={() => onSpotlight({ type: 'app', platform })}
                />
              )}
              {appLive[platform] && <span className={m.appPortTop} aria-hidden="true" />}
              <div className={m.appHead}>
                <Mark
                  mark={platform === 'android' ? 'android' : 'iphone'}
                  name={fw.apps[platform]}
                  size={13}
                />
                <b>{app?.version ?? fw.apps[platform]}</b>
                <em>{right}</em>
              </div>
              <div className={cx(m.tone, m.relTrack)} data-tone={tone}>
                {pct > 0 && <i style={{ width: `${pct}%` }} />}
              </div>
              <span className={m.appSay}>{say}</span>
            </div>
          );
        })}
      </div>

      {/* 4. The safety net today */}
      <SafetyNet ship={ship} countPop={countPop} dim={activeNodes !== null} words={fw} t={t} />
    </div>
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
  if (!today && !night)
    return <div className={cx(f.card, m.tone, m.net)} data-tone="idle" data-dim={dim || undefined} />;
  return (
    <div
      className={cx(f.card, m.tone, m.net)}
      data-tone={tone}
      data-station="today"
      data-dim={dim || undefined}
    >
      {today && (
        <div className={m.netStats}>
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

/** The thread card's chip: how the change its thread works on is getting on. */
export function ThreadChip({ look }: { look: ChangeLook }) {
  const pct = look.stop > 0 || look.tone !== 'live' ? 100 : (look.pct ?? 50);
  return (
    <span className={cx(m.tone, m.chip)} data-tone={look.tone} data-chip="">
      <i className={m.chipBar}>
        <i style={{ width: `${pct}%` }} />
      </i>
      {look.chip}
    </span>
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
