/**
 * `<Screen>` (DK-126…DK-141): the whole screen at its logical size, scaled to the box it's given — the
 * fixed top bar (the Whombat's name, the pill, the pages, the host's chips), the current page's widgets on the screen's
 * grid, the thin edge and the modal for outages and questions, a widget opened big, *Try on the screen*'s banner, and a
 * widget taking over for a moment (the doorbell). Pages turn by a swipe or a touched name, by themselves when the layout
 * says so, within the pages whose time it is, and go back to the screen's home after a while untouched. In `editing` it
 * draws every page's cells and nothing reacts to touch; the editor draws its selection over it (`overlay`).
 */
import {
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { type AttentionActions, AttentionModal, LockIcon } from './AttentionModal';
import { edgeTone, MODAL_CLOSED, type ModalState, modalView, pill } from './attention';
import { bigSize, PAGE_NAMES_MIN, type PagesAt, pagesAt, SPOTLIGHT_S, spotAt } from './forms';
import { BAR, cellRect, GAP, type Grid, PAD, type Placed, pageOn, screenGrid } from './grid';
import { HomeControlStore, type ScreenControlAnswer, type ScreenControlRequest } from './homeControl';
import { HomeSceneStore, type ScreenSceneAnswer, type ScreenSceneRequest } from './homeScenes';
import { screenFormatLocale } from './i18n/catalog';
import {
  keepPager,
  keptPager,
  type Pager,
  pagerGo,
  pagerProgress,
  pagerStart,
  pagerTick,
  pagerTouch,
} from './pager';
import { cx, EnvProvider, type ScreenEnv, useScreenWords } from './parts';
import st from './screen.module.css';
import { sizeOf } from './specs';
import { everyPage, rotationNow } from './times';
import type { DeskGrid, DeskImage, DeskSpotlight, DeskWidget, DeskWidgetView, ScreenCalm } from './types';
import { WidgetView } from './WidgetView';
import ws from './widgets.module.css';
import { clockText, dateText, fillWords, screenWords } from './words';

export interface ScreenProps extends AttentionActions {
  /** The screen's size in logical pixels: it decides the grid (with the layout's Size). */
  width: number;
  height: number;
  /** Drawn at this share of that size (a thumbnail, the editor); 1 by default. */
  scale?: number | undefined;
  /** What the screen draws: its layout, the views, what needs the person, its pop-ups, a draft being tried. */
  grid: DeskGrid;
  /** The calm glance, for Whombat's own widgets. */
  calm?: ScreenCalm | null | undefined;
  /** The Whombat's name, on the left of the top bar. */
  name: string;
  /** The assistant's name (“Dusty”). */
  assistant: string;
  timeZone?: string | undefined;
  locale?: string | undefined;
  /** The time (ms): the clock, the turning, “since 14:30 · 4 min”. The host ticks it (every second or so). */
  now: number;
  /** The chips on the right of the top bar (`<ScreenChip>`): the box's network, battery and lock, or *Online*. */
  chips?: ReactNode;
  /** The lock shows *Only the time* (DK-138): the clock alone. */
  onlyTime?: boolean | undefined;
  loadImage?: ((image: DeskImage) => Promise<string>) | undefined;
  renderFace?: ((size: number) => ReactNode) | undefined;
  /** The council's painted elders and their wall, for the Software page (`ScreenEnv`). */
  elderPicture?: ScreenEnv['elderPicture'];
  renderFigure?: ScreenEnv['renderFigure'];
  councilRoom?: string | undefined;
  /** The page shown, when the host decides it (the editor); else the screen turns its own pages. */
  page?: number | undefined;
  /** The page to start on when the host remembered the last page across restarts (ignored when `keep` already has one). */
  initialPage?: number | undefined;
  onPage?: ((page: number) => void) | undefined;
  /**
   * The screen's own name with its host (`box`, a monitor's), so the page it shows outlives this drawing: drawn anew, it
   * comes back on the same page.
   */
  keep?: string | undefined;
  /** Keys put away with *Not now*, when the host keeps them; else the screen keeps them while it's drawn. */
  away?: readonly string[] | undefined;
  onAway?: ((keys: string[]) => void) | undefined;
  /** Asks the assistant something in the person's words (the Software page's *Let {assistant} fix it*). */
  onAskAssistant?: ((text: string) => void) | undefined;
  onServer?: ((id: string) => void) | undefined;
  onServers?: (() => void) | undefined;
  onDoneToday?: (() => void) | undefined;
  /** A widget that hides its words while locked was touched. */
  onUnlock?: (() => void) | undefined;
  /** Someone touched the screen (a screen elsewhere asks for its state sooner). */
  onTouch?: (() => void) | undefined;
  /**
   * Sends a Home widget's control as this screen (`screen.control`). Without it the Home widgets
   * only read. The host reads the screen again once it answers, so the device's own report shows.
   */
  onControl?: ((request: ScreenControlRequest) => Promise<ScreenControlAnswer>) | undefined;
  /**
   * Applies a room's scene from its Scenes widget as this screen (`screen.scene`). Without it the scene buttons only
   * show. The host reads the screen again once it answers, as for a control.
   */
  onScene?: ((request: ScreenSceneRequest) => Promise<ScreenSceneAnswer>) | undefined;
  /** The editor: cells drawn, nothing reacts to touch, no modal, no turning. */
  editing?: boolean | undefined;
  /** The current page's widgets as the editor has them (a draft, mid-drag); else the page's own on this grid. */
  widgets?: readonly DeskWidget[] | undefined;
  /** A widget left out of the drawing (the editor draws it where it's being dragged). */
  hidden?: string | undefined;
  /** Drawn over the widgets in the screen's own pixels (the editor's selection, handles and ghost). */
  overlay?: ReactNode;
  className?: string | undefined;
}

/** Before the top bar is measured: below this width the pages follow the name (narrower still, dots). */
const PAGES_CENTRED_MIN = 1100;
/** A page's dot, with its touch area. */
const DOT_W = 17;
const SWIPE_PX = 60;

/** A chip in the top bar: a sign and a few words. */
export function ScreenChip({
  icon,
  children,
  tone,
}: {
  icon?: ReactNode;
  children?: ReactNode;
  tone?: 'warn' | 'bad' | undefined;
}) {
  return (
    <span className={st.chip} data-tone={tone}>
      {icon}
      {children}
    </span>
  );
}

/** The top bar's signs, for hosts that have no own: Wi-Fi, a battery at `percent`, the lock, a green dot. */
export function ChipIcon({
  name,
  percent,
}: {
  name: 'wifi' | 'battery' | 'lock' | 'online';
  percent?: number;
}) {
  if (name === 'online') return <span className={st.chipDot} aria-hidden="true" />;
  if (name === 'lock') return <LockIcon />;
  if (name === 'battery')
    return (
      <svg
        width="24"
        height="16"
        viewBox="0 0 26 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        aria-hidden="true"
      >
        <rect x="1" y="2" width="21" height="12" rx="3" />
        <rect
          x="3.5"
          y="4.5"
          width={(16 * Math.max(6, percent ?? 100)) / 100}
          height="7"
          rx="1.5"
          fill="currentColor"
          stroke="none"
        />
        <path d="M24.5 6v4" strokeLinecap="round" />
      </svg>
    );
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.5 16a5 5 0 0 1 7 0" />
      <circle cx="12" cy="19.5" r="1" fill="currentColor" />
    </svg>
  );
}

/** The grid's cells, dashed (the editor). */
export function Cells({ g }: { g: Grid }) {
  const out: ReactNode[] = [];
  for (let y = 0; y < g.rows; y++)
    for (let x = 0; x < g.cols; x++) {
      const r = cellRect(g, { x, y, w: 1, h: 1 });
      out.push(<div key={`${x}-${y}`} className={st.cell} style={r} />);
    }
  return <>{out}</>;
}

/** A widget placed on the grid by its cells (the screen's pixels). */
export function WidgetBox({
  g,
  widget,
  view,
  calm,
  now,
  className,
}: {
  g: Grid;
  widget: Placed;
  view?: DeskWidgetView | undefined;
  calm?: ScreenCalm | null | undefined;
  now?: number | undefined;
  className?: string | undefined;
}) {
  const r = cellRect(g, widget);
  // The Software page answers its own taps where it has the whole screen already: opened big it would look the same.
  const most = bigSize(sizeOf(widget, view?.kind).max, g);
  const asBig = view?.kind === 'flows' && !view.locked && widget.w >= most.w && widget.h >= most.h;
  const style = useMemo<CSSProperties>(
    () => ({ left: r.left, top: r.top, width: r.width, height: r.height }),
    [r.left, r.top, r.width, r.height],
  );
  return (
    <WidgetView
      widget={widget}
      view={view}
      calm={calm}
      w={widget.w}
      h={widget.h}
      pw={r.width}
      ph={r.height}
      now={widget.type === 'clock' ? now : undefined}
      big={asBig}
      style={style}
      className={className}
    />
  );
}

/** The latest of the host's props, for callbacks that stay the same across draws. */
function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

export function Screen(props: ScreenProps) {
  const { grid: state, now, timeZone, locale, editing = false } = props;
  const words = screenWords(locale);
  const layout = state.layout;
  const g = useMemo(
    () => screenGrid(props.width, props.height, layout.size),
    [props.width, props.height, layout.size],
  );
  const scale = props.scale ?? 1;
  const pages = layout.pages;
  const latest = useLatest(props);

  /* Pages (DK-133), only those whose time it is; the editor and a host that decides show them all */
  const controlled = props.page !== undefined;
  const rotation = useMemo(
    () => (controlled || editing ? everyPage(pages.length) : rotationNow(pages, now, timeZone)),
    [controlled, editing, pages, now, timeZone],
  );
  const [pager, setPager] = useState<Pager>(
    () => keptPager(props.keep) ?? pagerStart(now, rotation, props.initialPage),
  );
  useEffect(() => keepPager(props.keep, pager), [props.keep, pager]);
  const page = Math.min(controlled ? (props.page ?? 0) : pager.page, pages.length - 1);
  useEffect(() => {
    if (controlled || editing) return;
    setPager((p) => pagerTick(p, now, rotation, layout.turn));
  }, [now, controlled, editing, rotation, layout.turn]);
  // The pages the top bar names, in the layout's order, and the shown one's place among them.
  const turning = rotation.pages;
  const place = turning.indexOf(page);
  const latestTurning = useLatest(turning);
  /** To the `to`th page of the turning (a name touched, a swipe), round at the ends. */
  const go = useCallback(
    (to: number) => {
      const p = latest.current;
      const list = latestTurning.current;
      const n = list.length;
      const next = list[((to % n) + n) % n] ?? 0;
      if (p.page !== undefined) p.onPage?.(next);
      else setPager((before) => pagerGo(next, p.grid.layout.pages.length, p.now, before));
    },
    [latest, latestTurning],
  );
  // The host hears of every page the screen turns to, by touch or by itself.
  useEffect(() => {
    if (!controlled) latest.current.onPage?.(pager.page);
  }, [pager.page, controlled, latest]);
  const progress = controlled || editing ? null : pagerProgress(pager, now, layout.turn);

  /* What needs the person (DK-135, DK-136) */
  const [ownAway, setOwnAway] = useState<ReadonlySet<string>>(new Set());
  const away = useMemo(() => (props.away ? new Set(props.away) : ownAway), [props.away, ownAway]);
  const putAway = useCallback(
    (keys: string[]) => {
      if (latest.current.onAway) latest.current.onAway(keys);
      else setOwnAway((prev) => new Set([...prev, ...keys]));
    },
    [latest],
  );
  const [modal, setModal] = useState<ModalState>(MODAL_CLOSED);
  // Keys put away that are gone may come back as new: forget them once they're resolved.
  useEffect(() => {
    if (props.away) return;
    const live = new Set(state.attention.items.map((i) => i.key));
    setOwnAway((prev) =>
      [...prev].every((k) => live.has(k)) ? prev : new Set([...prev].filter((k) => live.has(k))),
    );
  }, [state.attention, props.away]);
  /* A widget taking over for a moment: until its time is up, or Back on this screen */
  const [spotAway, setSpotAway] = useState<string | null>(null);
  const spotlight: DeskSpotlight | null =
    state.spotlight &&
    !editing &&
    !props.onlyTime &&
    spotAway !== state.spotlight.id &&
    Date.parse(state.spotlight.until) > now
      ? state.spotlight
      : null;

  const pillView = pill(state.attention, locale);
  const edge = edgeTone(state.attention);
  // The modal waits while the moment lasts: the door first.
  const modalOpen = !editing && !props.onlyTime && !spotlight && modalView(state.attention, away, modal).open;

  /* A widget opened big (DK-140) */
  const [big, setBig] = useState<string | null>(null);

  /* Home's controls: one store for the dashboard and a widget opened big, so both show the same moment */
  const controls = !!props.onControl && !editing;
  const [home] = useState(
    () =>
      new HomeControlStore({
        send: (request) =>
          latest.current.onControl?.(request) ??
          Promise.resolve({ ok: false, error: { code: 'not_linked' } }),
        onUnlock: () => latest.current.onUnlock?.(),
      }),
  );
  useEffect(() => () => home.dispose(), [home]);
  const sceneButtons = !!props.onScene && !editing;
  const [scenes] = useState(
    () =>
      new HomeSceneStore({
        send: (request) =>
          latest.current.onScene?.(request) ?? Promise.resolve({ ok: false, error: { code: 'not_linked' } }),
      }),
  );
  useEffect(() => () => scenes.dispose(), [scenes]);

  /* The page's widgets */
  const views = useMemo(() => new Map(state.views.map((v) => [v.id, v])), [state.views]);
  const current = pages[page];
  const shown = useMemo(() => {
    if (props.widgets) return [...props.widgets];
    if (!current) return [];
    return pageOn(current, g, (w) => views.get(w.id)?.kind).widgets;
  }, [props.widgets, current, g, views]);
  const bigWidget = big ? shown.find((w) => w.id === big) : undefined;
  useEffect(() => {
    if (big && !bigWidget) setBig(null);
  }, [big, bigWidget]);
  // Back from the moment, or from a widget opened big.
  const back = useCallback(() => {
    if (spotlight) setSpotAway(spotlight.id);
    else setBig(null);
  }, [spotlight]);

  // The context stays the same while the host's callbacks change identity: they're read from the latest props, so the
  // widgets (memoized on what they show) don't draw again for a new callback.
  const has = {
    load: !!props.loadImage,
    face: !!props.renderFace,
    elders: !!props.elderPicture,
    figure: !!props.renderFigure,
    ask: !!props.onAskAssistant,
    server: !!props.onServer,
    servers: !!props.onServers,
    done: !!props.onDoneToday,
    unlock: !!props.onUnlock,
  };
  const env = useMemo<ScreenEnv>(
    () => ({
      assistant: props.assistant,
      timeZone,
      locale,
      loadImage: has.load ? (image) => latest.current.loadImage?.(image) ?? Promise.reject() : undefined,
      renderFace: has.face ? (size) => latest.current.renderFace?.(size) : undefined,
      elderPicture: has.elders ? (elder, pose) => latest.current.elderPicture?.(elder, pose) : undefined,
      renderFigure: has.figure ? (size, mood) => latest.current.renderFigure?.(size, mood) : undefined,
      councilRoom: props.councilRoom,
      editing,
      onAskAssistant: has.ask ? (text) => latest.current.onAskAssistant?.(text) : undefined,
      onServer: has.server ? (id) => latest.current.onServer?.(id) : undefined,
      onServers: has.servers ? () => latest.current.onServers?.() : undefined,
      onDoneToday: has.done ? () => latest.current.onDoneToday?.() : undefined,
      onUnlock: has.unlock ? () => latest.current.onUnlock?.() : undefined,
      onAttention: () => setModal({ pill: true, shown: null }),
      onBig: (id) => setBig(id),
      home: controls ? home : undefined,
      scenes: sceneButtons ? scenes : undefined,
      locked: props.locked,
    }),
    [
      props.assistant,
      timeZone,
      locale,
      editing,
      has.load,
      has.face,
      has.elders,
      has.figure,
      props.councilRoom,
      has.ask,
      has.server,
      has.servers,
      has.done,
      has.unlock,
      latest,
      controls,
      home,
      sceneButtons,
      scenes,
      props.locked,
    ],
  );

  /* The top bar: the pages where they don't touch the name, the pill or the chips */
  const barRef = useRef<HTMLElement>(null);
  const leftRef = useRef<HTMLDivElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const namesRef = useRef<HTMLDivElement>(null);
  const [barAt, setBarAt] = useState<PagesAt>(() =>
    g.width < PAGE_NAMES_MIN ? 'dots' : g.width < PAGES_CENTRED_MIN ? 'after' : 'centre',
  );
  // The names' own size changes are watched; a second page appearing brings the names to watch.
  const hasPages = turning.length > 1;
  useLayoutEffect(() => {
    if (!hasPages) return;
    const els = [barRef.current, leftRef.current, chipsRef.current, namesRef.current];
    const [bar, left, chips, names] = els;
    if (!bar || !left || !chips || !names) return;
    const measure = () =>
      setBarAt(
        pagesAt({
          bar: bar.offsetWidth,
          left: left.offsetLeft + left.offsetWidth,
          chips: chips.offsetLeft,
          names: names.offsetWidth,
          dots: names.childElementCount * DOT_W,
        }),
      );
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const o = new ResizeObserver(measure);
    for (const el of els) if (el) o.observe(el);
    return () => o.disconnect();
  }, [hasPages]);
  // A moment's words and Back, measured the same way: after the name when the chips leave no room in the middle.
  const spotRef = useRef<HTMLDivElement>(null);
  const [spotPlace, setSpotPlace] = useState<'centre' | 'after'>('centre');
  const spotOn = spotlight !== null;
  useLayoutEffect(() => {
    if (!spotOn) return;
    const els = [barRef.current, leftRef.current, chipsRef.current, spotRef.current];
    const [bar, left, chips, spot] = els;
    if (!bar || !left || !chips || !spot) return;
    const measure = () =>
      setSpotPlace(
        spotAt({
          bar: bar.offsetWidth,
          left: left.offsetLeft + left.offsetWidth,
          chips: chips.offsetLeft,
          spot: spot.offsetWidth,
        }),
      );
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const o = new ResizeObserver(measure);
    for (const el of els) if (el) o.observe(el);
    return () => o.disconnect();
  }, [spotOn]);

  /* Touch: swipes turn pages, any touch makes the turning wait */
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const onPointerDown = (e: PointerEvent) => {
    if (editing) return;
    // A slider dragged sideways is a control, not a swipe.
    const onControl = (e.target as Element | null)?.closest?.('[data-control]');
    swipe.current = onControl ? null : { x: e.clientX, y: e.clientY };
    if (!controlled) setPager((p) => pagerTouch(p, now));
    latest.current.onTouch?.();
  };
  const onPointerUp = (e: PointerEvent) => {
    const from = swipe.current;
    swipe.current = null;
    if (!from || editing || big || spotlight || modalOpen || turning.length < 2) return;
    const dx = (e.clientX - from.x) / (scale * g.zoom);
    const dy = (e.clientY - from.y) / (scale * g.zoom);
    if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5)
      go(Math.max(0, place) + (dx < 0 ? 1 : -1));
  };

  const at = barAt;
  const dots = at === 'dots' || at === 'dotsAfter';
  const tryingS = state.trying ? Math.ceil((Date.parse(state.trying.until) - now) / 1000) : 0;
  const spotLeft = spotlight ? Math.max(0, Date.parse(spotlight.until) - now) : 0;
  const modalWidth = Math.min(860, g.width - 2 * 40);

  return (
    <div
      className={cx(st.frame, props.className)}
      style={{ width: props.width * scale, height: props.height * scale }}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the whole screen hears touches (swipes, the turning's wait) and Escape; its parts are real buttons */}
      <div
        className={st.screen}
        data-theme="dark"
        lang={locale ? screenFormatLocale(locale) : undefined}
        data-screen={state.screen}
        data-editing={editing || undefined}
        style={{ width: g.width, height: g.height, transform: `scale(${g.zoom * scale})` }}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          swipe.current = null;
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          if (spotlight || big) back();
          else if (modal.pill) setModal(MODAL_CLOSED);
        }}
      >
        <EnvProvider value={env}>
          {edge && !editing && <div className={st.edge} data-tone={edge} />}
          <header className={st.bar} ref={barRef}>
            <div className={st.left} ref={leftRef}>
              <span className={st.name}>{props.name}</span>
              {/* While the modal shows what needs the person, the pill would only say it again. */}
              {pillView && !modalOpen && (
                <button
                  type="button"
                  className={cx(st.pill, st.focus)}
                  data-tone={pillView.tone}
                  onClick={editing ? undefined : () => setModal({ pill: true, shown: null })}
                >
                  <i aria-hidden="true" />
                  {pillView.text}
                </button>
              )}
            </div>
            {turning.length > 1 && (
              <div className={cx(st.pages, st.measure)} ref={namesRef} aria-hidden="true">
                {turning.map((i) => (
                  <span key={pages[i]?.id ?? i} className={st.page}>
                    {pages[i]?.name}
                  </span>
                ))}
              </div>
            )}
            {spotlight ? (
              <div className={cx(st.spot, spotPlace === 'after' && st.spotAfter)} ref={spotRef}>
                <span className={st.spotWords} role="status">
                  <i aria-hidden="true" />
                  {words.spotlight[spotlight.reason]}
                </span>
                <button type="button" className={cx(st.back, st.spotBack, st.focus)} onClick={back}>
                  <span aria-hidden="true">‹</span>
                  {words.back}
                </button>
              </div>
            ) : bigWidget && !editing ? (
              <button
                type="button"
                className={cx(st.back, at !== 'centre' && at !== 'dots' && st.backAfter, st.focus)}
                onClick={back}
              >
                <span aria-hidden="true">‹</span>
                {words.back}
              </button>
            ) : (
              turning.length > 1 && (
                <nav
                  className={cx(
                    st.pages,
                    (at === 'after' || at === 'dotsAfter') && st.pagesAfter,
                    dots && st.dots,
                  )}
                  aria-label={words.pages}
                >
                  {turning.map((i, k) => {
                    const p = pages[i];
                    if (!p) return null;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={cx(dots ? st.dot : st.page, st.focus)}
                        data-on={i === page || undefined}
                        aria-current={i === page ? 'page' : undefined}
                        aria-label={
                          dots
                            ? fillWords(words.page, { name: p.name, i: k + 1, n: turning.length })
                            : undefined
                        }
                        style={
                          i === page && progress !== null
                            ? ({ '--turn': `${Math.round(progress * 100)}%` } as CSSProperties)
                            : undefined
                        }
                        onClick={() => go(k)}
                      >
                        {dots ? null : p.name}
                      </button>
                    );
                  })}
                </nav>
              )
            )}
            <div className={st.chips} ref={chipsRef}>
              {props.chips}
            </div>
          </header>
          {props.onlyTime ? (
            <div className={st.onlyTime}>
              <div className={st.onlyTimeClock}>{clockText(now, timeZone, locale)}</div>
              <div className={st.onlyTimeDate}>{dateText(now, timeZone, locale)}</div>
            </div>
          ) : (
            <div className={st.grid}>
              {editing && <Cells g={g} />}
              {shown
                .filter((w) => w.id !== props.hidden)
                .map((w) => (
                  <WidgetBox
                    key={w.id}
                    g={g}
                    widget={w}
                    view={views.get(w.id)}
                    calm={props.calm}
                    now={now}
                    className={editing ? ws.editing : undefined}
                  />
                ))}
              {editing && shown.length === 0 && (
                <div className={st.empty}>
                  <span>{words.editing.empty}</span>
                  <span>{words.editing.emptyMore}</span>
                </div>
              )}
              {props.overlay}
            </div>
          )}
          {tryingS > 0 && <div className={st.trying}>{fillWords(words.trying, { s: tryingS })}</div>}
          {spotlight ? (
            <>
              <BigWidget
                g={g}
                widget={{ ...spotlight.widget, x: 0, y: 0, w: 1, h: 1 }}
                view={views.get(spotlight.widget.id)}
                calm={props.calm}
                now={now}
                onBack={back}
              />
              <div
                className={st.spotTime}
                style={{ '--left': `${(spotLeft / (SPOTLIGHT_S * 1000)) * 100}%` } as CSSProperties}
                aria-hidden="true"
              />
            </>
          ) : (
            bigWidget &&
            !editing &&
            !props.onlyTime && (
              <BigWidget
                g={g}
                widget={bigWidget}
                view={views.get(bigWidget.id)}
                calm={props.calm}
                now={now}
                onBack={back}
              />
            )
          )}
          {!editing && !props.onlyTime && !spotlight && (
            <AttentionModal
              attention={state.attention}
              away={away}
              state={modal}
              onState={setModal}
              onAway={putAway}
              now={now}
              width={modalWidth}
              env={env}
              askView={props.askView}
              onAnswer={props.onAnswer}
              renderAsk={props.renderAsk}
              onFix={props.onFix}
              onStep={props.onStep}
              onOpen={props.onOpen}
              answerElsewhere={props.answerElsewhere}
              locked={props.locked}
            />
          )}
        </EnvProvider>
      </div>
    </div>
  );
}

/** A widget in its largest form over the dashboard (DK-140), centred under the top bar. */
function BigWidget({
  g,
  widget,
  view,
  calm,
  now,
  onBack,
}: {
  g: Grid;
  widget: Placed;
  view: DeskWidgetView | undefined;
  calm: ScreenCalm | null | undefined;
  now: number;
  onBack: () => void;
}) {
  const words = useScreenWords();
  const { w, h } = bigSize(sizeOf(widget, view?.kind).max, g);
  const r = cellRect(g, { x: 0, y: 0, w, h });
  const left = PAD + ((g.cols - w) * (g.cw + GAP)) / 2;
  const top = BAR + ((g.rows - h) * (g.ch + GAP)) / 2;
  return (
    <>
      <button type="button" className={st.ov} aria-label={words.back} tabIndex={-1} onClick={onBack} />
      <WidgetView
        widget={widget}
        view={view}
        calm={calm}
        w={w}
        h={h}
        pw={r.width}
        ph={r.height}
        now={widget.type === 'clock' ? now : undefined}
        big
        className={st.bigWidget}
        style={{ left, top, width: r.width, height: r.height, zIndex: 7 }}
      />
    </>
  );
}

/**
 * `<Screen>` scaled to its parent: to its width (`fit` `width`, the default: a thumbnail, a list), or within its width
 * and height, centred (`contain`: the editor's canvas, a full window).
 */
export function FittedScreen({
  fit = 'width',
  ...props
}: Omit<ScreenProps, 'scale'> & { fit?: 'width' | 'contain' }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth / props.width;
      const h = el.clientHeight / props.height;
      const s = fit === 'contain' ? Math.min(w, h) : w;
      if (s > 0) setScale(s);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const o = new ResizeObserver(measure);
    o.observe(el);
    return () => o.disconnect();
  }, [props.width, props.height, fit]);
  const style: CSSProperties =
    fit === 'contain'
      ? { width: '100%', height: '100%', display: 'grid', placeItems: 'center', overflow: 'hidden' }
      : { width: '100%' };
  return (
    <div ref={box} style={style}>
      {scale > 0 && <Screen {...props} scale={scale} />}
    </div>
  );
}

/**
 * One widget alone as the screen draws it at `w` × `h` cells of a `screen`-sized grid (1280×800 by default), scaled to
 * `width` px: the editor's preview of a chosen widget, a catalog's picture. Dark, with the screen's context.
 */
export function WidgetPreview({
  widget,
  view,
  calm,
  w,
  h,
  width,
  screen = { width: 1280, height: 800 },
  assistant,
  timeZone,
  locale,
  now,
  loadImage,
  renderFace,
  elderPicture,
  renderFigure,
  councilRoom,
}: {
  widget: Pick<DeskWidget, 'id' | 'type' | 'opts'> & { ref?: string | undefined };
  view?: DeskWidgetView | undefined;
  calm?: ScreenCalm | null | undefined;
  w: number;
  h: number;
  width: number;
  screen?: { width: number; height: number };
  assistant: string;
  timeZone?: string | undefined;
  locale?: string | undefined;
  now?: number | undefined;
  loadImage?: ((image: DeskImage) => Promise<string>) | undefined;
  renderFace?: ((size: number) => ReactNode) | undefined;
  elderPicture?: ScreenEnv['elderPicture'];
  renderFigure?: ScreenEnv['renderFigure'];
  councilRoom?: string | undefined;
}) {
  const g = screenGrid(screen.width, screen.height);
  const r = cellRect(g, { x: 0, y: 0, w, h });
  const s = width / r.width;
  const env = useMemo<ScreenEnv>(
    () => ({
      assistant,
      timeZone,
      locale,
      loadImage,
      renderFace,
      elderPicture,
      renderFigure,
      councilRoom,
      editing: true,
    }),
    [assistant, timeZone, locale, loadImage, renderFace, elderPicture, renderFigure, councilRoom],
  );
  return (
    <div className={st.frame} style={{ width, height: r.height * s }}>
      <div
        className={st.screen}
        data-theme="dark"
        lang={locale ? screenFormatLocale(locale) : undefined}
        style={{ width: r.width, height: r.height, transform: `scale(${s})`, background: 'transparent' }}
      >
        <EnvProvider value={env}>
          <WidgetView
            widget={widget}
            view={view}
            calm={calm}
            w={w}
            h={h}
            pw={r.width}
            ph={r.height}
            now={now}
            style={{ left: 0, top: 0, width: r.width, height: r.height }}
          />
        </EnvProvider>
      </div>
    </div>
  );
}
