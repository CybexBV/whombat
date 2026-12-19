/**
 * A room's page on the room-first pilot (docs/design-handoff/home-room, docs/decisions/home.md): what a light is doing,
 * why, until when, and Resume, Extend or a reviewed choice ahead of any diagnostics; then the room's lights and what
 * happened, and Good night with a preview and each light's own result. Only a Home box at Home API 2.13 that puts this
 * person in the pilot gets it; every other room keeps its existing page. The room's blinds, heating and the rest,
 * its scenes and automations stay below, as they are. A light Home can set without knowing what it reads offers Turn on
 * and Turn off in Right now, each reviewed like its switch would be; it has no switch in Lights.
 */
import { useSearch } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  homeRoomWords,
  type RoomActivityGlyph,
  type RoomActivityRow,
  type RoomChoiceKind,
  type RoomLightView,
  type RoomPilotView,
  type RoomWords,
  roomNightPreview,
  roomNightResults,
  roomReviewView,
} from '@whombat/client/home-box-app';
import {
  type RoomPilotHere,
  type RoomReviewOutcome,
  useRoomPilot,
  useRoomReviewOpen,
  useRoomSessionState,
} from '@whombat/client/home-box-app/react';
import {
  Armchair,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CirclePause,
  Clock3,
  ClockPlus,
  History,
  Lamp,
  Lightbulb,
  type LucideIcon,
  MoonStar,
  Play,
  Power,
  RefreshCw,
  ToggleRight,
  WifiOff,
} from 'lucide-react';
import { type ReactNode, type RefObject, useCallback, useId, useMemo, useRef, useState } from 'react';
import { useSearchUpdate } from '../../app/routing/navigation';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeBoxHere } from '../homeBoxApp/context';
import s from './HomeRoomPilot.module.css';
import {
  Button,
  LIGHT_GLYPHS,
  Mark,
  NightPreviewSheet,
  NightResultsSheet,
  ReviewSheet,
} from './HomeRoomPilotSheets';
import { HomeLink } from './homeParts';
import { RoomNook } from './RoomNook';

/** The open Home box as a room needs it. */
export function useRoomPilotHere(): RoomPilotHere {
  const here = useHomeBoxHere();
  const app = here?.app ?? null;
  const connection = here?.connection ?? null;
  const minor = here?.version?.major === 2 ? here.version.minor : null;
  return useMemo(() => ({ app, connection, minor }), [app, connection, minor]);
}

const ACTIVITY_ICONS: Record<RoomActivityGlyph, LucideIcon> = {
  moon: MoonStar,
  check: CircleCheck,
  alert: CircleAlert,
  offline: WifiOff,
  help: CircleHelp,
  toggle: ToggleRight,
  bulb: Lightbulb,
  clock: Clock3,
  play: Play,
  clockPlus: ClockPlus,
};

type Sheet =
  | { kind: 'review'; choice: RoomChoiceKind; review: Extract<RoomReviewOutcome, { ok: true }>['review'] }
  | { kind: 'preview' }
  | { kind: 'results' };

const glyphOf = (light: RoomLightView) => LIGHT_GLYPHS[light.glyph] ?? Lamp;

export function RoomPilotPage({
  here,
  room,
  name,
  floor,
  o,
  banner,
  rest,
}: {
  here: RoomPilotHere;
  room: string;
  /** The room's name and floor, from its existing page; null while that reads. */
  name: string | null;
  floor: string | null;
  o: HomeViewOptions;
  banner: ReactNode;
  /** The room's other rows, scenes and automations, as its existing page shows them. */
  rest: ReactNode;
}) {
  const w = useMemo(() => homeRoomWords(o.locale), [o.locale]);
  const pilot = useRoomPilot(here, room, name ?? '', o);
  const search = useSearch({ strict: false }) as { show?: unknown };
  const updateSearch = useSearchUpdate();
  const page = search.show === 'activity' ? 'activity' : 'room';
  const [sheet, setSheet] = useRoomSessionState<Sheet>(pilot);
  // What the page says belongs to the session it was said in: the next session never sees it.
  const [notice, setNotice] = useRoomSessionState(pilot);
  const [said, setSaid] = useRoomSessionState(pilot);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useRoomSessionState(pilot);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const heroRef = useRef<HTMLHeadingElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const after = useRef<HTMLElement | null>(null);
  const view = pilot.view;
  const input = pilot.input;

  // Each message replaces the last, so a screen reader hears it even when the words repeat.
  const say = useCallback(
    (text: string) => setSaid((prev) => (prev === text ? `${text} ` : text)),
    [setSaid],
  );
  const done = (message: string, opts: { notice?: boolean } = {}) => {
    setNotice(opts.notice ? message : null);
    after.current = titleRef.current;
    setSheet(null);
    if (!sheet) titleRef.current?.focus();
    say(message);
  };

  // Pressed or confirmed in a session that has changed since: the sheet closes, and this session hears nothing of it.
  const quiet = () => {
    after.current = titleRef.current;
    setSheet(null);
  };

  const show = (next: 'room' | 'activity') => {
    setNotice(null);
    updateSearch((prev) => ({ ...prev, show: next === 'activity' ? 'activity' : undefined }));
    requestAnimationFrame(() => navRef.current?.querySelector<HTMLElement>('[aria-current]')?.focus());
  };

  const review = async (light: RoomLightView, choice: RoomChoiceKind, on?: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const out = await pilot.review(light, choice, on);
      if (out.ok) {
        setNotice(null);
        setSheet({ kind: 'review', choice, review: out.review });
      } else if (out.notice !== undefined) done(out.notice, { notice: true });
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (busy || sheet?.kind !== 'review') return;
    setBusy(true);
    try {
      const out = await pilot.choose(sheet.review, sheet.choice);
      if (pilot.reviewTimeLeft(sheet.review) === null) return;
      if (out.ok) done(out.announce);
      else if (out.notice !== undefined) done(out.notice, { notice: true });
      else quiet();
    } finally {
      setBusy(false);
    }
  };

  const goodNight = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const out = await pilot.goodNight();
      if (out.ok) {
        setChecked(null);
        setSheet({ kind: 'results' });
      } else if (out.notice !== undefined) done(out.notice, { notice: true });
      else quiet();
    } finally {
      setBusy(false);
    }
  };

  const checkAgain = async (inSheet: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const out = await pilot.checkAgain();
      if (out.announce === undefined) return;
      if (inSheet) {
        setChecked(out.announce);
        say(out.announce);
      } else if (out.changed) {
        setNotice(null);
        titleRef.current?.focus();
        say(out.announce);
      } else done(out.announce, { notice: true });
    } finally {
      setBusy(false);
    }
  };

  const focusLight = (target: string) => {
    pilot.focus(target);
    setNotice(null);
    const light = view?.lights.find((l) => l.target === target);
    requestAnimationFrame(() => heroRef.current?.focus());
    if (light) say(light.why);
  };

  const openNight = () => {
    setNotice(null);
    setChecked(null);
    setSheet({ kind: view?.night?.results ? 'results' : 'preview' });
  };

  const retry = async () => {
    await pilot.retry().catch(() => {});
    titleRef.current?.focus();
  };

  const roomName = name ?? '';
  const state =
    pilot.targets.isError && !view ? 'error' : !view ? 'loading' : view.lights.length ? null : 'empty';
  const reviewOpen = useRoomReviewOpen(
    pilot,
    sheet?.kind === 'review' ? sheet.review : null,
    busy,
    (changed) => {
      if (changed) done(w.notice.changed, { notice: true });
      else setSheet(null);
    },
  );
  const reviewView =
    reviewOpen && sheet?.kind === 'review' && input
      ? roomReviewView(input, sheet.review, sheet.choice)
      : null;
  const preview = sheet?.kind === 'preview' && input ? roomNightPreview(input) : null;
  const results = sheet?.kind === 'results' && input ? roomNightResults(input) : null;

  return (
    <div className={s.root} data-room-page={page}>
      <HomeLink target={{ kind: 'tab', tab: 'rooms' }} className={s.back}>
        <Icon icon={ChevronLeft} size={16} />
        {w.nav.rooms}
      </HomeLink>
      <div className={s.heading}>
        <div>
          <h1 ref={titleRef} tabIndex={-1} className={s.title}>
            {roomName || ' '}
          </h1>
          <div className={s.sub}>
            {floor ? <span>{floor}</span> : null}
            {view?.live ? (
              <span className={s.live}>
                <i className={s.dot} aria-hidden="true" />
                {w.live}
              </span>
            ) : null}
          </div>
        </div>
        {view?.night && !state ? (
          <Button icon={MoonStar} className={s.night} label={view.night.label} onClick={openNight}>
            {w.night.title}
          </Button>
        ) : null}
      </div>
      <nav ref={navRef} className={s.nav} aria-label={roomName || w.nav.room}>
        <button
          type="button"
          aria-current={page === 'room' ? 'page' : undefined}
          onClick={() => show('room')}
        >
          <Icon icon={Armchair} size={18} />
          {w.nav.room}
        </button>
        <button
          type="button"
          aria-current={page === 'activity' ? 'page' : undefined}
          onClick={() => show('activity')}
        >
          <Icon icon={History} size={18} />
          {w.nav.activity}
        </button>
      </nav>
      {banner}
      {state ? (
        <StateCard state={state} w={w} onRetry={retry} />
      ) : view ? (
        <>
          {view.notice || notice ? (
            <p className={s.notice}>
              <Icon icon={view.notice ? CirclePause : CircleAlert} size={18} />
              {view.notice ?? notice}
            </p>
          ) : null}
          {view.clock ? (
            <p className={s.notice} data-home-clock="">
              <Icon icon={Clock3} size={18} />
              {view.clock}
            </p>
          ) : null}
          {page === 'activity' ? (
            <div className={cx(s.grid, s.feed)}>
              <Hero
                view={view}
                w={w}
                compact
                heroRef={heroRef}
                busy={busy}
                onAct={review}
                onCheck={checkAgain}
              />
              <Timeline view={view} w={w} all onAll={() => show('activity')} onResults={openNight} />
            </div>
          ) : (
            <>
              <Hero view={view} w={w} heroRef={heroRef} busy={busy} onAct={review} onCheck={checkAgain} />
              <div className={s.grid}>
                <Lights view={view} w={w} busy={busy} onFocus={focusLight} onSet={(l) => review(l, 'set')} />
                <Timeline view={view} w={w} onAll={() => show('activity')} onResults={openNight} />
              </div>
              <div className={s.rest} data-room-rest="">
                {rest}
              </div>
            </>
          )}
        </>
      ) : null}
      <p className={s.sr} role="status" aria-atomic="true">
        {said}
      </p>
      {reviewView && sheet?.kind === 'review' ? (
        <ReviewSheet
          open
          kind={sheet.choice}
          view={reviewView}
          busy={busy}
          words={w}
          after={after}
          onClose={() => setSheet(null)}
          onConfirm={confirm}
        />
      ) : null}
      {preview ? (
        <NightPreviewSheet
          open
          preview={preview}
          busy={busy}
          words={w}
          after={after}
          onClose={() => setSheet(null)}
          onStart={goodNight}
        />
      ) : null}
      {results ? (
        <NightResultsSheet
          open
          results={results}
          status={checked}
          busy={busy}
          words={w}
          after={after}
          onClose={() => setSheet(null)}
          onCheck={() => checkAgain(true)}
        />
      ) : null}
    </div>
  );
}

function StateCard({
  state,
  w,
  onRetry,
}: {
  state: 'loading' | 'empty' | 'error';
  w: RoomWords;
  onRetry: () => void;
}) {
  const [icon, title, line] =
    state === 'loading'
      ? [RefreshCw, w.state.loading, '']
      : state === 'empty'
        ? [Armchair, w.state.emptyTitle, w.state.emptyLine]
        : [WifiOff, w.state.errorTitle, w.state.errorLine];
  return (
    <section className={cx(s.card, s.state)} role="status">
      <Mark icon={icon} />
      <h2 className={s.cardTitle}>{title}</h2>
      {line ? <p>{line}</p> : null}
      {state === 'error' ? (
        <Button icon={RefreshCw} onClick={onRetry}>
          {w.act.retry}
        </Button>
      ) : null}
    </section>
  );
}

function Hero({
  view,
  w,
  compact = false,
  heroRef,
  busy,
  onAct,
  onCheck,
}: {
  view: RoomPilotView;
  w: RoomWords;
  compact?: boolean;
  heroRef: RefObject<HTMLHeadingElement | null>;
  busy: boolean;
  onAct: (light: RoomLightView, kind: RoomChoiceKind, on?: boolean) => void;
  onCheck: (inSheet: boolean) => void;
}) {
  const light = view.focus;
  if (!light) return null;
  // The drawing's glow follows the floor lamp it draws; it carries nothing the words don't say.
  const floorLamp = view.lights.find((l) => l.glyph === 'floor') ?? light;
  const warm = floorLamp.power === 'on';
  const actions = light.set || light.turn.length || light.resume || light.extend || light.check;
  return (
    <section className={cx(s.card, s.hero, compact && s.compact, warm && s.warm)} data-hero="">
      <div className={s.copy}>
        <div className={s.eyebrow}>
          <Icon icon={glyphOf(light)} size={17} />
          {w.rightNow}
        </div>
        <h2 ref={heroRef} tabIndex={-1} className={s.heroTitle}>
          {light.name} <span>· {light.value}</span>
        </h2>
        <p className={s.why}>{light.why}</p>
        {light.end ? (
          <div className={s.end}>
            <Icon icon={Clock3} size={17} />
            {light.end}
          </div>
        ) : null}
        {actions ? (
          <div className={s.actions}>
            {light.set ? (
              <Button
                primary
                icon={Power}
                label={`${light.set.label} · ${light.name}`}
                disabled={busy}
                onClick={() => onAct(light, 'set')}
              >
                {light.set.label}
              </Button>
            ) : null}
            {light.turn.map((turn) => (
              <Button
                key={turn.on ? 'on' : 'off'}
                primary
                icon={Power}
                label={`${turn.label} · ${light.name}`}
                disabled={busy}
                onClick={() => onAct(light, 'set', turn.on)}
              >
                {turn.label}
              </Button>
            ))}
            {light.resume ? (
              <Button
                icon={Play}
                label={`${w.act.resume} · ${light.name}`}
                disabled={busy}
                onClick={() => onAct(light, 'resume')}
              >
                {w.act.resume}
              </Button>
            ) : null}
            {light.extend ? (
              <Button
                icon={ClockPlus}
                label={`${w.act.extend} · ${light.name}`}
                disabled={busy}
                onClick={() => onAct(light, 'extend')}
              >
                {w.act.extend}
              </Button>
            ) : null}
            {light.check ? (
              <Button icon={RefreshCw} disabled={busy} onClick={() => onCheck(false)}>
                {w.act.check}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {compact ? null : <RoomNook className={s.nook} beam={s.beam} warm={warm} />}
    </section>
  );
}

function Lights({
  view,
  w,
  busy,
  onFocus,
  onSet,
}: {
  view: RoomPilotView;
  w: RoomWords;
  busy: boolean;
  onFocus: (target: string) => void;
  onSet: (light: RoomLightView) => void;
}) {
  const id = useId();
  return (
    <section className={cx(s.card, s.list)} data-room-lights="">
      <div className={s.line}>
        <h2 className={s.cardTitle}>{w.lights}</h2>
        <small className={s.small}>{view.count}</small>
      </div>
      {view.lights.map((l, i) => {
        const detailId = `${id}-detail-${i}`;
        return (
          <div key={l.target} className={s.device} data-target={l.target}>
            <Mark icon={glyphOf(l)} tone={l.power === 'on' ? 'lit' : null} />
            <div className={s.name}>
              {l.target === view.focus?.target ? (
                <b>{l.name}</b>
              ) : (
                <button
                  type="button"
                  className={cx(s.bare, s.choose, s.more)}
                  onClick={() => onFocus(l.target)}
                >
                  <Icon icon={ChevronRight} size={14} className={s.icon} />
                  {l.name}
                </button>
              )}
              {l.detail ? (
                <small id={detailId} className={s.small}>
                  {l.detail}
                </small>
              ) : null}
            </div>
            <span className={s.value}>{l.value}</span>
            {l.set ? (
              <button
                type="button"
                role="switch"
                className={s.switch}
                aria-checked={l.power === 'on'}
                aria-label={l.name}
                aria-describedby={l.detail ? detailId : undefined}
                disabled={busy}
                onClick={() => onSet(l)}
              >
                <span />
              </button>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}

function Timeline({
  view,
  w,
  all = false,
  onAll,
  onResults,
}: {
  view: RoomPilotView;
  w: RoomWords;
  all?: boolean;
  onAll: () => void;
  onResults: () => void;
}) {
  const days = all ? view.days : [];
  const rows = all ? [] : view.activity.slice(0, 3);
  const row = (r: RoomActivityRow) => (
    <li key={r.key} className={s.row}>
      <Mark icon={ACTIVITY_ICONS[r.glyph] ?? Clock3} tone={r.tone} />
      <div className={s.name}>
        <div className={s.line}>
          <b>{r.title}</b>
          <time className={s.time} dateTime={r.at}>
            {r.time}
          </time>
        </div>
        <small className={s.small}>{r.detail}</small>
        {r.results ? (
          <button type="button" className={cx(s.bare, s.more)} onClick={onResults}>
            <Icon icon={ChevronRight} size={16} />
            {w.viewResults}
          </button>
        ) : null}
      </div>
    </li>
  );
  if (all)
    return (
      <section className={cx(s.card, s.list, s.log)} data-room-activity="all">
        {days.length ? (
          days.map((day) => (
            <div key={day.key} className={s.day}>
              <div className={s.line}>
                <h2 className={s.cardTitle}>{day.title}</h2>
                {day.date ? <small className={s.small}>{day.date}</small> : null}
              </div>
              <ol>{day.rows.map(row)}</ol>
            </div>
          ))
        ) : (
          <>
            <div className={s.line}>
              <h2 className={s.cardTitle}>{w.today}</h2>
            </div>
            <p className={s.quiet}>{w.noActivity}</p>
          </>
        )}
      </section>
    );
  return (
    <section className={cx(s.card, s.list, s.log)} data-room-activity="recent">
      <div className={s.line}>
        <h2 className={s.cardTitle}>{w.recent}</h2>
        <button type="button" className={cx(s.bare, s.more)} onClick={onAll}>
          <Icon icon={ArrowRight} size={16} />
          {w.seeAll}
        </button>
      </div>
      {rows.length ? <ol>{rows.map(row)}</ol> : <p className={s.quiet}>{w.noActivity}</p>}
    </section>
  );
}
