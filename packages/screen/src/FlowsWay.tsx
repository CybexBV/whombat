/**
 * “On its way” for the Software screen: one track from Check down to the phones. A change at Check or Join sits on
 * its own pill beside its stop, where its thread's line lands; the release block carries the joined changes as beads;
 * the out block says what Beta, Production and the phone apps have.
 */

import type { CSSProperties, ReactNode } from 'react';
import type { Spotlight } from './FlowsCanvas';
import { LiveEta } from './FlowsParts';
import { whenText } from './FlowsShip';
import f from './flows.module.css';
import {
  FLOWS_STAGE,
  FULL_H,
  JOURNEY_STOPS,
  type Journey,
  type JourneyStop,
  LABEL_Y,
  MAKER_COLOUR,
  NOW_H,
  NOW_Y,
  PILL_W,
  PILL_X,
  RAIL_X,
  RECENT_ROW,
  SHIP_W,
  SHIP_X,
  type StageRect,
  UPPER_Y,
  type WayStream,
  type WayStreamTone,
} from './flowsLayout';
import { type FlowWords, jobEtaS, parse, releaseName, type Words } from './flowsText';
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

/** The column's heading: how many changes are on their way, and on the right what may need a look. */
export function WayLabel({
  ship,
  journey,
  words,
  down,
  onHow,
}: {
  ship: DeskFlowShip;
  journey: Journey | undefined;
  words: FlowWords;
  down: boolean;
  onHow?: (() => void) | undefined;
}) {
  const going = (ship.changes ?? []).filter(onItsWay);
  const fixing = going.filter((c) => c.state === 'fixing').length;
  const hidden = journey?.more ?? 0;
  return (
    <>
      <div className={f.label} style={{ left: SHIP_X, top: LABEL_Y, width: SHIP_W }}>
        {words.way.title}
        {down ? (
          <em className={f.downText}>{words.down.builds}</em>
        ) : (
          going.length > 0 && (
            <em className={m.headCount}>
              · {going.length === 1 ? words.way.one : fillWords(words.way.many, { n: going.length })}
            </em>
          )
        )}
        {!down && (fixing > 0 || hidden > 0) && (
          <em className={cx(f.labelRight, fixing > 0 && m.headFix)} data-more={hidden || undefined}>
            {fixing > 0
              ? fillWords(words.way.fixing, { n: fixing })
              : fillWords(words.way.more, { n: hidden })}
          </em>
        )}
      </div>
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

function Right({ look, words, t }: { look: ChangeLook; words: FlowWords; t: TimeOpts }): ReactNode {
  if (look.tone === 'fix')
    return (
      <svg className={m.fixIcon} viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 10a8 8 0 1 1 2 8M4 4v6h6" />
      </svg>
    );
  if (look.etaS !== undefined) return <LiveEta baseS={look.etaS} at={t.at} still={t.still} words={words} />;
  if (look.right) return look.right;
  if (look.pct !== undefined && look.tone === 'live') return `${look.pct} %`;
  return null;
}

/** One change at Check or Join: what is happening in words, its name below, and a thin line for how far it got. */
function Pill({
  change: c,
  y,
  h,
  look,
  portTone,
  dim,
  onSelect,
  words,
  t,
}: {
  change: DeskFlowChange;
  y: number;
  h: number;
  look: ChangeLook;
  portTone?: WayStreamTone | undefined;
  dim?: boolean | undefined;
  onSelect?: (() => void) | undefined;
  words: FlowWords;
  t: TimeOpts;
}) {
  const title = c.title ?? words.change.hidden;
  const sub = [title, c.project, look.where].filter(Boolean).join(' · ');
  const pct = look.tone === 'done' ? 100 : (look.pct ?? 0);
  const parts = c.of && c.of > 1 && c.of <= 8 && (look.tone === 'live' || look.tone === 'fix') ? c.of : 0;
  return (
    <div
      className={cx(m.tone, m.pill, onSelect && f.interactive)}
      data-tone={look.tone}
      data-change={c.id}
      data-stop={c.stop}
      data-short={h < 38 || undefined}
      data-dim={dim || undefined}
      style={{ left: PILL_X, top: y, width: PILL_W, height: h }}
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
      {portTone && <span className={m.port} data-port-tone={portTone} aria-hidden="true" />}
      <b className={m.pillSay} title={look.say}>
        {look.say}
      </b>
      <small className={m.pillName}>{sub}</small>
      <em className={m.pillRight}>
        <Right look={look} words={words} t={t} />
      </em>
      <span
        className={m.pillLine}
        data-ticks={parts || undefined}
        style={{ '--parts': parts || 1 } as CSSProperties}
        aria-hidden="true"
      >
        <i style={{ width: `${pct}%` }} />
      </span>
    </div>
  );
}

/** Whether something is at a stop now, so its dot and the stretch of track into it light up. */
export function stopsLit(ship: DeskFlowShip): Record<JourneyStop, boolean> {
  const changes = ship.changes ?? [];
  const cand = ship.release.candidate;
  const at = (stop: DeskFlowChange['stop']) => changes.some((c) => c.stop === stop);
  return {
    check: at('check'),
    join: at('join'),
    release:
      cand?.state === 'running' ||
      cand?.state === 'queued' ||
      cand?.state === 'waiting' ||
      changes.some((c) => c.stop === 'release' && c.ships !== false),
    out: cand?.state === 'running' || ship.apps.some((a) => a.job.state === 'running'),
  };
}

export function Way({
  ship,
  journey,
  wentOut = [],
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
  journey: Journey;
  /** The changes that went out today, newest first; the track shows as many as `journey.recent` has room for. */
  wentOut?: readonly DeskFlowChange[] | undefined;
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
  const relPct = rel.pct ?? (rel.tone === 'done' ? 100 : rel.tone === 'live' && cand ? 38 : undefined);
  const changes = ship.changes ?? [];
  const cargo = changes.filter((c) => c.stop === 'release' && c.ships !== false);
  const lit = stopsLit(ship);
  const count: Partial<Record<JourneyStop, number>> = {
    check: changes.filter((c) => c.stop === 'check').length,
    join: changes.filter((c) => c.stop === 'join').length,
  };
  const recent = changesInOrder(changes.filter((c) => c.stop === 'out' && c.title))
    .slice(0, 2)
    .map((c) => c.title);

  const changePorts = new Map<string, WayStreamTone>();
  for (const s of wayStreams ?? []) {
    if (s.kind === 'check' || s.kind === 'join' || s.kind === 'fix' || s.kind === 'wait') {
      const ch = s.nodes.find((n) => n.startsWith('change:'));
      if (ch) changePorts.set(ch.slice(7), s.tone);
    }
  }
  const relDim = !!activeNodes && !activeNodes.has('release');
  const threadOf = (c: DeskFlowChange) => (c.thread ? threads.find((x) => x.id === c.thread) : undefined);

  return (
    <>
      <div
        className={cx(f.card, m.journey)}
        style={{ left: SHIP_X, top: UPPER_Y, width: SHIP_W, height: FULL_H }}
        data-station="way"
      />
      {/* The track's stretches for the still page; the live canvas draws them with their comets. */}
      {JOURNEY_STOPS.slice(1).map((stop, i) => {
        const from = journey.stops[JOURNEY_STOPS[i] as JourneyStop] + 10;
        const to = journey.stops[stop] - 10;
        return (
          <span
            key={stop}
            className={m.railPart}
            data-lit={lit[stop] || undefined}
            style={{ left: RAIL_X - 1, top: from, height: Math.max(0, to - from) }}
            aria-hidden="true"
          />
        );
      })}
      {JOURNEY_STOPS.map((stop) => (
        <div
          key={stop}
          className={m.stop}
          data-stop-head={stop}
          data-lit={lit[stop] || undefined}
          style={{ left: RAIL_X - 8, top: journey.heads[stop] }}
        >
          <i />
          <span>{fw.stop[stop]}</span>
          {!!count[stop] && <b>{count[stop]}</b>}
        </div>
      ))}

      {journey.pills.map(({ change: c, y, h }) => (
        <Pill
          key={c.id}
          change={c}
          y={y}
          h={h}
          look={look(c)}
          portTone={changePorts.get(c.id)}
          dim={!!activeNodes && !activeNodes.has(`change:${c.id}`)}
          onSelect={onSpotlight ? () => onSpotlight({ type: 'change', id: c.id }) : undefined}
          words={fw}
          t={t}
        />
      ))}
      {journey.quiet && (
        <div
          className={m.quiet}
          style={{ left: PILL_X, top: journey.quiet.y, width: PILL_W, height: journey.quiet.h }}
        >
          <b>{fw.way.quiet}</b>
          {recent.length > 0 && !journey.recent && (
            <span>
              {fw.way.recent} {recent.join(' · ')}
            </span>
          )}
        </div>
      )}

      {/* What went out today, in the room the changes on their way leave. */}
      {journey.recent && (
        <section
          className={m.outToday}
          aria-label={fw.way.outToday}
          data-dim={!!activeNodes || undefined}
          style={{ left: PILL_X, top: journey.recent.y, width: PILL_W }}
        >
          <div className={m.outHead}>
            <span>{fw.way.outToday}</span>
            <b>{wentOut.length}</b>
          </div>
          <ul>
            {wentOut.slice(0, journey.recent.rows).map((c) => (
              <li key={c.id} style={{ height: RECENT_ROW }}>
                <i className={m.outDot} aria-hidden="true" />
                <span className={m.outTitle}>{c.title}</span>
                {c.project && <span className={m.outProject}>{c.project}</span>}
                <time dateTime={c.at}>{clockText(parse(c.at), timeZone, locale)}</time>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* The next release and the joined changes it takes. */}
      <div
        className={cx(m.tone, m.release, onSpotlight && f.interactive)}
        data-tone={rel.tone}
        data-station="release"
        data-dim={relDim || undefined}
        style={{
          left: journey.release.x,
          top: journey.release.y,
          width: journey.release.w,
          height: journey.release.h,
        }}
      >
        {onSpotlight && (
          <button
            type="button"
            className={f.hit}
            aria-label={rel.title}
            aria-description={rel.say}
            onClick={() => onSpotlight({ type: 'release' })}
          />
        )}
        <div className={m.relHead}>
          <b>{rel.title}</b>
          <em>
            {rel.etaS !== undefined ? (
              <LiveEta baseS={rel.etaS} at={at} still={still} words={fw} />
            ) : (
              rel.right
            )}
          </em>
        </div>
        <div className={m.relSay}>
          <span>{rel.say}</span>
          {cargo.slice(0, 2).map((c) => {
            const who = threadOf(c)?.who;
            return (
              <i
                key={c.id}
                className={m.bead}
                style={
                  { '--bead': who && who !== 'other' ? MAKER_COLOUR[who] : 'var(--brand)' } as CSSProperties
                }
              >
                {c.title ?? fw.change.hidden}
              </i>
            );
          })}
          {cargo.length > 2 && <i className={m.beadMore}>{`+${cargo.length - 2}`}</i>}
        </div>
        <span className={cx(m.tone, m.relTrack)} data-tone={rel.tone} aria-hidden="true">
          {relPct !== undefined && <i style={{ width: `${relPct}%` }} />}
        </span>
      </div>

      {/* Where it went out: Beta, Production and the phone apps. */}
      <div
        className={m.out}
        data-station="out"
        style={{ left: journey.out.x, top: journey.out.y, width: journey.out.w, height: journey.out.h }}
      >
        <div className={m.channel} data-station="beta" data-dim={relDim || undefined}>
          <i className={cx(m.chanDot, rel.tone === 'live' && m.chanPulse)} />
          <b>{fw.beta}</b>
          <span>{releaseName(ship.release.beta?.version, fw, locale)}</span>
          <em>{whenText(ship.release.beta?.at, now, words, timeZone, locale)}</em>
        </div>
        <div
          className={m.channel}
          data-station="production"
          data-dim={relDim || undefined}
          title={fw.onYourWord}
        >
          <i className={cx(m.chanDot, m.ring)} />
          <b>{fw.production}</b>
          <span>{releaseName(ship.release.production?.version, fw, locale)}</span>
        </div>
        {(['android', 'ios'] as const).map((platform) => (
          <App
            key={platform}
            ship={ship}
            platform={platform}
            box={journey.apps[platform].box}
            origin={journey.out}
            dim={!!activeNodes && !activeNodes.has(`app:${platform}`)}
            onSelect={onSpotlight ? () => onSpotlight({ type: 'app', platform }) : undefined}
            words={fw}
            t={t}
          />
        ))}
      </div>

      {/* The day’s totals stay at the top even as the rows fill up. */}
      <SafetyNet ship={ship} countPop={countPop} dim={!!activeNodes} words={fw} t={t} />
    </>
  );
}

function App({
  ship,
  platform,
  box,
  origin,
  dim,
  onSelect,
  words: fw,
  t,
}: {
  ship: DeskFlowShip;
  platform: 'android' | 'ios';
  box: StageRect;
  /** The out block the app sits in. */
  origin: StageRect;
  dim: boolean;
  onSelect?: (() => void) | undefined;
  words: FlowWords;
  t: TimeOpts;
}) {
  const app = ship.apps.find((a) => a.platform === platform);
  const tone: WayTone = app ? appTone(app.job) : 'idle';
  const running = app?.job.state === 'running';
  const etaS = app && running ? jobEtaS(app.job, t.now) : undefined;
  const doneAt = app?.job.state === 'passed' ? Date.parse(app.job.at ?? '') : Number.NaN;
  const right = !app ? (
    fw.job.idle
  ) : running ? (
    etaS !== undefined ? (
      <LiveEta baseS={etaS} at={t.at} still={t.still} words={fw} />
    ) : app.job.progress !== undefined ? (
      `${app.job.progress} %`
    ) : (
      fw.job.running
    )
  ) : app.job.state === 'passed' ? (
    fw.app.out
  ) : (
    fw.job[app.job.state]
  );
  const say = !app
    ? ' '
    : running && app.to
      ? fillWords(fw.app.building, { to: app.to })
      : app.job.state === 'passed' && app.to && Number.isFinite(doneAt)
        ? fillWords(fw.app.onSince, { to: app.to, clock: clockText(doneAt, t.timeZone, t.locale) })
        : app.job.state === 'passed' && app.to
          ? fillWords(fw.onTo, { to: app.to })
          : (app.job.step ?? app.job.label ?? ' ');
  const pct = !app
    ? 0
    : app.job.state === 'passed'
      ? 100
      : Math.max(0, Math.min(100, app.job.progress ?? (running ? 38 : 0)));
  return (
    <div
      className={cx(m.tone, m.app, onSelect && f.interactive)}
      data-tone={tone}
      data-app={platform}
      title={say}
      data-dim={dim || undefined}
      style={{ left: box.x - origin.x, top: box.y - origin.y, width: box.w, height: box.h }}
    >
      {onSelect && (
        <button
          type="button"
          className={f.hit}
          aria-label={fw.apps[platform]}
          aria-description={say}
          onClick={onSelect}
        />
      )}
      <Mark mark={platform === 'android' ? 'android' : 'iphone'} name={fw.apps[platform]} size={14} />
      <b>{fw.apps[platform]}</b>
      {!running && <span>{app?.version}</span>}
      <em>{right}</em>
      <span className={cx(m.tone, m.appTrack)} data-tone={tone} aria-hidden="true">
        {pct > 0 && <i style={{ width: `${pct}%` }} />}
      </span>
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
