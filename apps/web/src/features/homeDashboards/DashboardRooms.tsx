/** A view of the same room sections on a saved dashboard and on Home's built-in start. */
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type HomeViewOptions, homeRoomPageView } from '@whombat/client/home-box';
import {
  homeBoxQueryKey,
  useHomeBoxStatus,
  useHomeOverview,
  useHomeRoom,
} from '@whombat/client/home-box/react';
import {
  type DashRoomCardView,
  type DashRoomGroup,
  type DashRoomIcon,
  dashRoomIcon,
  dashRoomLamp,
  dashRoomLampStill,
  dashRoomReadings,
  dashRoomReadLamp,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import { useRoomPilotChoice } from '@whombat/client/home-box-app/react';
import {
  Bath,
  BedDouble,
  ChevronDown,
  ChevronRight,
  CookingPot,
  DoorOpen,
  Dumbbell,
  Film,
  Gamepad2,
  Grid2X2,
  House,
  LampDesk,
  Lightbulb,
  List,
  type LucideIcon,
  Search,
  Settings2,
  Sofa,
  Warehouse,
  WashingMachine,
  WavesLadder,
  X,
} from 'lucide-react';
import { createContext, type ReactNode, useContext, useId, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useRoomPilotHere } from '../homeBox/HomeRoomPilot';
import { DeviceRows, FACT_ICONS } from '../homeBox/HomeRooms';
import { HomeControlsProvider, useHomeControls } from '../homeBox/homeControls';
import { useHomeApi, useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import d from './DashboardRooms.module.css';
import type { DashCtx } from './dashboardSections';
import { readsAhead } from './dashParts';
import s from './HomeDashboards.module.css';

const icons: Record<DashRoomIcon, LucideIcon> = {
  kitchen: CookingPot,
  living: Sofa,
  entry: DoorOpen,
  laundry: WashingMachine,
  pool: WavesLadder,
  cinema: Film,
  gym: Dumbbell,
  bedroom: BedDouble,
  bathroom: Bath,
  office: LampDesk,
  play: Gamepad2,
  outside: Warehouse,
  other: House,
};

const switches = ['illustration', 'humidity', 'blinds'] as const;
type Option = (typeof switches)[number];
type Display = Record<Option, boolean> & { layout: 'grid' | 'list' | null };
const initial: Display = { illustration: true, humidity: true, blinds: true, layout: null };
const key = 'whombat:home:room-display';

function loadDisplay(): Display {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Display> | null;
    if (!saved) return initial;
    return {
      illustration: saved.illustration !== false,
      humidity: saved.humidity !== false,
      blinds: saved.blinds !== false,
      layout: saved.layout === 'list' || saved.layout === 'grid' ? saved.layout : null,
    };
  } catch {
    return initial;
  }
}

type RoomLink = Pick<DashCtx, 'link' | 'prefetch'>;
/** The page's own taps: a room's one lamp goes the way a light's row does. */
type RoomTaps = Pick<DashCtx, 'act' | 'press'>;
type DisplayState = {
  display: Display;
  update: (d: Partial<Display>) => void;
  query: string | null;
  search: (q: string | null) => void;
  first: string | undefined;
  matches: boolean;
  o: HomeViewOptions;
  nav: RoomLink | undefined;
  showLights: ((room: DashRoomCardView) => void) | null;
  /** Null while nothing here may be switched. */
  taps: RoomTaps | null;
};
const RoomContext = createContext<DisplayState | null>(null);
export function useRoomDisplay() {
  const data = useContext(RoomContext);
  if (!data) throw new Error('Missing room display');
  return data;
}
function matches(r: DashRoomCardView, q: string | null, group: DashRoomGroup) {
  return !q || [r.name, group.title].some((t) => t?.toLowerCase().includes(q.trim().toLowerCase()));
}

export function RoomDisplay({
  groups,
  active,
  o,
  nav,
  taps,
  children,
}: {
  groups: readonly DashRoomGroup[];
  active: boolean;
  o: HomeViewOptions;
  nav?: RoomLink;
  taps: RoomTaps;
  children: ReactNode;
}) {
  const [display, setDisplay] = useState(loadDisplay);
  const [query, search] = useState<string | null>(null);
  const [room, showLights] = useState<DashRoomCardView | null>(null);
  function update(next: Partial<Display>) {
    const merged = { ...display, ...next };
    setDisplay(merged);
    // Only presentation preferences. Never keep a room name, search or reading in browser storage.
    try {
      localStorage.setItem(key, JSON.stringify(merged));
    } catch {
      /* Storage is optional. */
    }
  }
  const first = groups[0]?.key;
  return (
    <RoomContext.Provider
      value={{
        display,
        update,
        query,
        search,
        first,
        matches: groups.some((g) => g.rooms.some((r) => matches(r, query, g))),
        o,
        nav,
        showLights: active ? showLights : null,
        taps: active ? taps : null,
      }}
    >
      {children}
      {room && active ? <RoomLights room={room} o={o} close={() => showLights(null)} /> : null}
    </RoomContext.Provider>
  );
}

/** Only fetch one room, on demand. A room with several bulbs doesn't have a safe default switch. */
function RoomLights({ room, o, close }: { room: DashRoomCardView; o: HomeViewOptions; close: () => void }) {
  const here = useHomeBoxHere();
  const base = useHomeBase();
  const api = useHomeApi();
  const box = useHomeBoxStatus(api).data;
  const state = here?.state;
  const live = state?.phase === 'open';
  const overview = useHomeOverview(api, live);
  const pilot = useRoomPilotChoice(useRoomPilotHere(), room.room) === 'pilot';
  const w = homeDashboardWords(o.locale);
  return (
    <Modal open onOpenChange={close}>
      <div className={d.row}>
        <ModalTitle className={d.heading}>{w.overview.lights.replace('{room}', room.name)}</ModalTitle>
        <button type="button" className={d.tool} onClick={close} aria-label={w.edit.close}>
          <Icon icon={X} size={19} />
        </button>
      </div>
      {box?.paired &&
      live &&
      here?.role &&
      !pilot &&
      overview.data?.mode === 'switching' &&
      !overview.isError &&
      overview.dataUpdatedAt > 1 ? (
        <HomeControlsProvider box={box} me={state.you?.name ?? null} pause={overview.data.pause} o={o}>
          <LightRows id={room.room} o={o} />
        </HomeControlsProvider>
      ) : (
        <p className={s.quiet}>{room.facts.find((f) => f.key === 'lights')?.text}</p>
      )}
      <Link to={`${base}/rooms/${encodeURIComponent(room.room)}` as never} className={s.btn} onClick={close}>
        {room.name}
        <Icon icon={ChevronRight} size={16} />
      </Link>
    </Modal>
  );
}

function LightRows({ id, o }: { id: string; o: HomeViewOptions }) {
  const q = useHomeRoom(useHomeApi(), id);
  const { ctx } = useHomeControls();
  const w = homeDashboardWords(o.locale);
  if (!q.data) return <p className={s.quiet}>{q.isError ? w.page.failed : w.page.loading}</p>;
  const lights = homeRoomPageView(q.data, o, ctx)
    .columns.flat()
    .find((g) => g.group === 'lights');
  return (
    <div className={d.lights}>
      {ctx.paused ? <p className={s.quiet}>{w.page.paused}</p> : null}
      {/* Where a light is wired says nothing to someone who wants it off. */}
      {lights ? <DeviceRows rows={lights.rows.map((row) => ({ ...row, where: '' }))} o={o} /> : null}
    </div>
  );
}

function Tools({ list }: { list: boolean }) {
  const { query, search, update, display, o } = useRoomDisplay();
  const w = homeDashboardWords(o.locale).overview;
  const [settings, openSettings] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);

  const end = () => {
    search(null);
    searchButton.current?.focus();
  };
  return (
    <>
      <div className={d.tools}>
        <button
          type="button"
          ref={searchButton}
          className={d.tool}
          aria-label={w.find}
          title={w.find}
          aria-expanded={query !== null}
          onClick={() => (query === null ? search('') : end())}
        >
          <Icon icon={Search} size={18} />
        </button>
        <div className={d.picker}>
          <button
            type="button"
            aria-label={w.grid}
            title={w.grid}
            aria-pressed={!list}
            onClick={() => update({ layout: 'grid' })}
          >
            <Icon icon={Grid2X2} size={17} />
          </button>
          <button
            type="button"
            aria-label={w.list}
            title={w.list}
            aria-pressed={list}
            onClick={() => update({ layout: 'list' })}
          >
            <Icon icon={List} size={18} />
          </button>
        </div>
        <button
          type="button"
          className={d.tool}
          aria-label={w.appearance}
          title={w.appearance}
          aria-haspopup="dialog"
          onClick={() => openSettings(true)}
        >
          <Icon icon={Settings2} size={17} />
        </button>
      </div>
      {query !== null ? (
        <div className={d.search}>
          <Icon icon={Search} size={18} />
          <input
            type="search"
            ref={(el) => {
              if (el && document.activeElement === searchButton.current) el.focus();
            }}
            aria-label={w.find}
            placeholder={w.find}
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') end();
            }}
          />
          <button type="button" className={d.tool} aria-label={w.clear} onClick={end}>
            <Icon icon={X} size={18} />
          </button>
        </div>
      ) : null}
      <Modal open={settings} onOpenChange={openSettings}>
        <ModalTitle className={d.heading}>{w.appearance}</ModalTitle>
        {switches.map((k) => (
          <label key={k} className={d.row}>
            {w[k]}
            <input type="checkbox" checked={display[k]} onChange={(e) => update({ [k]: e.target.checked })} />
          </label>
        ))}
        <button type="button" className={s.btn} onClick={() => openSettings(false)}>
          {homeDashboardWords(o.locale).edit.done}
        </button>
      </Modal>
    </>
  );
}

export function DashboardGroup({ group }: { group: DashRoomGroup }) {
  const { display, query, first, o, matches: found } = useRoomDisplay();
  const [folded, toggle] = useState(false);
  const cardsId = useId();
  const list = (display.layout ?? (group.style === 'rows' ? 'list' : 'grid')) === 'list';
  const w = homeDashboardWords(o.locale);
  const controls = first === group.key;
  const shown = group.rooms.filter((r) => matches(r, query, group));
  const open = !!query || !folded;
  const on = shown.reduce((n, r) => n + (r.lightsOn ?? 0), 0);
  if (!shown.length && !controls) return null;
  return (
    <section className={d.group} data-tiles={!controls && !list && !query ? shown.length : undefined}>
      <div className={d.head}>
        {shown.length ? (
          <h2 className={d.heading}>
            <button
              type="button"
              className={d.fold}
              aria-expanded={open}
              aria-controls={cardsId}
              disabled={!!query}
              onClick={() => toggle(!folded)}
            >
              {group.title ?? w.overview.rooms}
              {!query ? (
                <>
                  <span className={d.count}>{group.count}</span>
                  <Icon icon={ChevronDown} size={16} />
                </>
              ) : null}
            </button>
          </h2>
        ) : null}
        {on > 0 ? (
          <span className={d.litCount}>
            <Icon icon={Lightbulb} size={15} />
            {w.rooms.lightsOn(on, { count: on })}
          </span>
        ) : null}
        {controls ? <Tools list={list} /> : null}
      </div>
      {controls && !found ? (
        <p role="status" className={s.quiet}>
          {w.overview.empty}
        </p>
      ) : null}
      <div id={cardsId} hidden={!open || !shown.length} className={list ? d.list : d.grid}>
        {shown.map((r) => (
          <Room key={r.room} room={r} list={list} />
        ))}
      </div>
    </section>
  );
}

function Room({ room: r, list }: { room: DashRoomCardView; list: boolean }) {
  const { nav, display, showLights, taps, o } = useRoomDisplay();
  const base = useHomeBase();
  // Home's built-in start has no rows of lights. A room with one light that the app already read names its lamp, and is
  // kept current for it: the home says when a room changed, so its page doesn't grow old by itself. A room nobody opened
  // isn't read for its bulb.
  const cache = useQueryClient();
  const names = !!taps && r.lamp === undefined && r.lightsOf === 1;
  const known = names && cache.getQueryData(homeBoxQueryKey('room', { room: r.room })) !== undefined;
  const read = useHomeRoom(useHomeApi(), names ? r.room : null, known, Number.POSITIVE_INFINITY);
  const lamp = dashRoomLamp(names ? { ...r, lamp: dashRoomReadLamp(read, o) } : r);
  const press = async (to: NonNullable<typeof lamp>) => {
    if (!names || (await dashRoomLampStill(read, to.key, o)))
      taps?.act(to.key, { kind: 'control', ...to.set });
  };
  const page = r.page && nav ? nav.link(r.page) : null;
  const glyph = dashRoomIcon(r.name);
  const lit = !!r.lightsOn;
  const label = homeDashboardWords(o.locale).overview.lights.replace('{room}', r.name);
  const light = r.facts.find((f) => f.key === 'lights');
  const { blinds, humidity, other } = dashRoomReadings(r, o);
  const facts = (list ? r.facts : [humidity, blinds, other].filter((f) => f !== null)).filter(
    (f) =>
      f.key !== 'lights' &&
      (display.humidity || f.key !== 'humidity') &&
      (display.blinds || f.key !== 'blinds'),
  );
  return (
    <article className={cx(d.room, lit && d.on)} data-dash-room={r.room}>
      <Link
        className={d.open}
        aria-label={r.spoken}
        to={(page?.to ?? `${base}/rooms/${encodeURIComponent(r.room)}`) as never}
        search={(page?.search ?? {}) as never}
        {...(r.page ? readsAhead(nav?.prefetch, r.page) : {})}
      >
        <h3 className={d.name}>
          <span data-glyph={glyph}>
            <Icon icon={icons[glyph]} size={23} />
          </span>
          {r.name}
        </h3>
        <span className={d.facts}>
          {r.temperature ? (
            <span className={d.temp}>
              {r.temperature.endsWith('°C') ? (
                <>
                  {r.temperature.slice(0, -2).trimEnd()}
                  <small>°C</small>
                </>
              ) : (
                r.temperature
              )}
            </span>
          ) : null}
          {facts.map((f) => (
            <span
              key={f.key}
              className={cx(d.fact, f.tone === 'warn' && s.factWarn, f.tone === 'em' && s.factEm)}
              data-kind={f.key}
            >
              <Icon icon={FACT_ICONS[f.icon]} size={15} />
              {f.text}
            </span>
          ))}
          {!r.temperature && !facts.length ? (
            <span className={d.fact}>
              {homeDashboardWords(o.locale).overview.view}
              <Icon icon={ChevronRight} size={14} />
            </span>
          ) : null}
        </span>
      </Link>
      {lamp && taps ? (
        <button
          type="button"
          role="switch"
          className={d.bulb}
          aria-checked={lamp.on}
          aria-label={lamp.label}
          aria-busy={(taps.press?.key === lamp.key && taps.press.state === 'sending') || undefined}
          title={lamp.label}
          onClick={() => void press(lamp)}
          data-dash-lamp={lamp.key}
        >
          <span>
            <Icon icon={Lightbulb} size={18} />
          </span>
        </button>
      ) : light && showLights ? (
        <button
          type="button"
          className={d.bulb}
          aria-haspopup="dialog"
          aria-label={`${label} · ${light.text}`}
          title={light.text}
          onClick={() => showLights(r)}
        >
          <span>
            <Icon icon={Lightbulb} size={18} />
          </span>
        </button>
      ) : light ? (
        <span className={d.bulb} title={light.text} aria-hidden="true">
          <span>
            <Icon icon={Lightbulb} size={18} />
          </span>
        </span>
      ) : null}
    </article>
  );
}
