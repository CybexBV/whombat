/**
 * The everyday dashboard widgets on the web (Home API 2.38; whombat-home docs/design/dashboard-widgets.md and its
 * mockups): My favourites, Open now and Device health, each a whole card with its own head.
 *
 * - My favourites reads the viewer's own list (`favourites`): each person sees theirs on a shared dashboard, and
 *   Manage changes that person's list, which every dashboard with the widget shows.
 * - Open now is read only. A contact without a current open or closed reading is Unknown, never closed.
 * - Device health lists devices that stopped responding, then low batteries, each opening its device.
 *
 * Taps that set something stay off while the dashboard can't switch (`ctx.canSwitch === false`: an edit preview, paused
 * control or an unreachable Home box).
 */

import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { DeviceRow, HomeSceneRow } from '@whombat/client/home-box';
import { homeBoxQueryKey, useHomeDevice } from '@whombat/client/home-box/react';
import {
  DASH_HEALTH_CARD_ROWS,
  type DashboardSection,
  type DashContactRow,
  type DashEverydayWidget,
  type DashFavouriteTile,
  dashEverydayTitle,
  dashEverydayWords,
  dashFavouriteTiles,
  dashHealth,
  dashOpenNow,
  type FavouriteChoice,
  type FavouriteIcon,
  favouriteChoices,
  favouriteRefsOf,
  fillQuick,
  homeQuickWords,
  movedFavourite,
  withFavourite,
  withoutFavourite,
} from '@whombat/client/home-box-app';
import {
  type HomeFavouritePress,
  useHomeFavouriteAct,
  useHomeFavourites,
  useHomeFavouritesSave,
  useHomeHealth,
  useHomeScenes,
} from '@whombat/client/home-box-app/react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BatteryLow,
  Blinds,
  Check,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  DoorClosed,
  DoorOpen,
  Gauge,
  HeartPulse,
  Lightbulb,
  type LucideIcon,
  Play,
  Plug,
  Plus,
  Search,
  Sparkles,
  Star,
  Thermometer,
  TriangleAlert,
  WifiOff,
  X,
} from 'lucide-react';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import {
  SceneAskDialog,
  SceneMediaMark,
  ScenePartlyNote,
  scenePartlyShort,
  useHomeScenePressOptions,
  useSceneMediaNames,
  useSceneMediaRows,
} from '../homeBox/HomeSceneMedia';
import { useHomeBase } from '../homeBoxApp/context';
import type { DashCtx } from './dashboardSections';
import e from './EverydayWidgets.module.css';

/** My favourites, Open now or Device health, by the widget's kind; nothing for another kind. */
export function EverydayWidgets({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  // Read by shape: the widget's kinds are the dashboard's own from Home API 2.38.
  const saved = widget as unknown as DashEverydayWidget;
  const title = dashEverydayTitle(saved, ctx.o);
  switch (saved.kind) {
    case 'favourites':
      return <Favourites title={title} ctx={ctx} />;
    case 'open_now':
      return <OpenNow title={title} contacts={saved.contacts ?? []} ctx={ctx} />;
    case 'health':
      return <Health title={title} ctx={ctx} />;
    default:
      return null;
  }
}

/* The card ------------------------------------------------------------------------------------------------------ */

function Card({
  icon,
  title,
  side,
  kind,
  children,
}: {
  icon: LucideIcon;
  title: string;
  side?: ReactNode;
  kind: string;
  children: ReactNode;
}) {
  return (
    <section className={e.card} aria-label={title} data-dash-widget={kind}>
      <div className={e.head}>
        <Icon icon={icon} size={21} />
        <h3>{title}</h3>
        {side ? <div className={e.side}>{side}</div> : null}
      </div>
      {children}
    </section>
  );
}

function Foot({ icon = CircleCheck, children }: { icon?: LucideIcon; children: ReactNode }) {
  return (
    <div className={e.bottom}>
      <div className={e.foot}>
        <Icon icon={icon} size={16} />
        <span>{children}</span>
      </div>
    </div>
  );
}

/** A modal's head: its title and a close button. */
function SheetHead({
  title,
  onClose,
  back,
  ctx,
}: {
  title: string;
  onClose: () => void;
  back?: (() => void) | undefined;
  ctx: DashCtx;
}) {
  const w = dashEverydayWords(ctx.o.locale).common;
  return (
    <div className={e.sheetHead}>
      {back ? (
        <button type="button" className={e.tap} onClick={back} aria-label={w.back}>
          <Icon icon={ArrowLeft} size={19} />
        </button>
      ) : null}
      <ModalTitle className={e.sheetTitle}>{title}</ModalTitle>
      <button type="button" className={e.tap} onClick={onClose} aria-label={w.close}>
        <Icon icon={X} size={19} />
      </button>
    </div>
  );
}

function Problem({ text, retry, ctx }: { text: string; retry: () => void; ctx: DashCtx }) {
  const w = dashEverydayWords(ctx.o.locale).common;
  return (
    <div className={e.problem}>
      <span role="alert">{text}</span>
      <button type="button" className={e.btn} onClick={retry}>
        {w.retry}
      </button>
    </div>
  );
}

/* My favourites -------------------------------------------------------------------------------------------------- */

const FAVOURITE_ICONS: Record<FavouriteIcon, LucideIcon> = {
  light: Lightbulb,
  blind: Blinds,
  climate: Thermometer,
  power: Plug,
  scene: Sparkles,
  sensor: Gauge,
};

function Favourites({ title, ctx }: { title: string; ctx: DashCtx }) {
  const words = dashEverydayWords(ctx.o.locale);
  const w = words.favourites;
  const favourites = useHomeFavourites(ctx.app);
  // From 2.39 a scene's tile whose player steps ask the person asks first; a preview's tiles are off anyway.
  const { press, act, ask, answer } = useHomeFavouriteAct(ctx.app, useHomeScenePressOptions());
  const names = useSceneMediaNames(ask !== null);
  const [managing, setManaging] = useState(false);
  const rows = favourites.data?.items;
  const tiles = useMemo(() => dashFavouriteTiles(rows ?? [], ctx.o), [rows, ctx.o]);
  const sceneRow = useSceneMediaRows(
    ctx.app,
    tiles.some((t) => t.action.kind === 'scene'),
  );
  const off = ctx.canSwitch === false;
  return (
    <Card
      icon={Star}
      title={title}
      kind="favourites"
      side={
        rows ? (
          <button type="button" className={e.link} disabled={off} onClick={() => setManaging(true)}>
            {w.manage}
          </button>
        ) : null
      }
    >
      {favourites.isError ? (
        <Problem
          text={homeQuickWords(ctx.o.locale).favourites.loadError}
          retry={() => void favourites.refetch()}
          ctx={ctx}
        />
      ) : !rows ? (
        <p className={e.quiet}>{words.common.loading}</p>
      ) : rows.length === 0 ? (
        <div className={e.empty}>
          <b>{w.emptyTitle}</b>
          <p>{w.emptyLine}</p>
          <button type="button" className={e.btn} disabled={off} onClick={() => setManaging(true)}>
            <Icon icon={Plus} size={16} />
            {w.add}
          </button>
        </div>
      ) : (
        <div className={e.tiles}>
          {tiles.map((t) => (
            <FavouriteTile
              key={t.key}
              tile={t}
              press={press}
              off={off}
              ctx={ctx}
              onAct={() => void act({ ...t, name: t.title })}
              scene={t.action.kind === 'scene' ? sceneRow(t.action.scene) : null}
            />
          ))}
        </div>
      )}
      <ScenePartlyNote
        name={tiles.find((t) => t.key === press?.key)?.title ?? ''}
        partly={press?.state === 'partly' ? press : null}
        o={ctx.o}
      />
      <SceneAskDialog ask={ask} answer={answer} names={names} o={ctx.o} />
      {managing ? <ManageFavourites ctx={ctx} close={() => setManaging(false)} /> : null}
    </Card>
  );
}

function FavouriteTile({
  tile,
  press,
  off,
  ctx,
  onAct,
  scene,
}: {
  tile: DashFavouriteTile;
  press: HomeFavouritePress | null;
  off: boolean;
  ctx: DashCtx;
  onAct: () => void;
  /** From 2.39, a scene's row: its mark says it plays on players and screens, and whether it asks first. */
  scene?: Pick<HomeSceneRow, 'media'> | null | undefined;
}) {
  const base = useHomeBase();
  const q = homeQuickWords(ctx.o.locale).favourites;
  const markId = useId();
  const mine = press?.key === tile.key ? press : null;
  const busy = mine?.state === 'sending';
  const warn = mine?.state === 'paused' || mine?.state === 'failed' || mine?.state === 'partly';
  const marked = !warn && !!scene?.media;
  const sub =
    mine?.state === 'sending'
      ? q.sending
      : mine?.state === 'applied'
        ? q.applied
        : mine?.state === 'partly'
          ? scenePartlyShort(mine, ctx.o)
          : mine?.state === 'paused'
            ? q.paused
            : mine?.state === 'failed'
              ? q.failed
              : tile.sub;
  const inner = (
    <>
      <span className={e.pair}>
        <Icon icon={FAVOURITE_ICONS[tile.icon]} size={24} />
        {tile.switch ? (
          <span className={e.switch} aria-hidden="true" />
        ) : tile.scene ? (
          <Icon icon={mine?.state === 'applied' ? Check : Play} size={15} />
        ) : tile.action.kind === 'open' ? (
          <Icon icon={ChevronRight} size={16} />
        ) : null}
      </span>
      <span className={e.tileText}>
        <b>{tile.title}</b>
        <small className={cx(warn && e.warn)}>
          {warn ? <Icon icon={TriangleAlert} size={13} /> : null}
          {marked ? <SceneMediaMark id={markId} row={scene} o={ctx.o} /> : null}
          {sub}
        </small>
      </span>
    </>
  );
  const className = cx(e.tile, tile.on && e.on);
  if (tile.action.kind === 'open')
    return (
      <Link
        to={`${base}/devices/${encodeURIComponent(tile.action.device)}` as never}
        className={className}
        aria-label={tile.label}
        data-dash-favourite={tile.key}
      >
        {inner}
      </Link>
    );
  return (
    <button
      type="button"
      className={className}
      aria-label={tile.label}
      aria-describedby={marked ? markId : undefined}
      aria-pressed={tile.switch ? tile.on : undefined}
      aria-busy={busy || undefined}
      disabled={off}
      onClick={() => {
        if (!busy) onAct();
      }}
      data-dash-favourite={tile.key}
    >
      {inner}
    </button>
  );
}

/** Every device the Home box reads, as Home's favourites picker reads them (the same cache). */
function useDevicesAll(ctx: DashCtx, enabled: boolean) {
  return useQuery({
    queryKey: homeBoxQueryKey('devices', { all: true }),
    queryFn: async () => {
      const rows: DeviceRow[] = [];
      let after: string | undefined;
      for (let page = 0; page < 8; page++) {
        const out = await ctx.api.call('devices', { limit: 200, ...(after ? { after } : {}) });
        rows.push(...out.rows);
        if (!out.next) break;
        after = out.next;
      }
      return { rows };
    },
    enabled,
  });
}

/** Manage: the viewer's own list, moved and removed in place, and the picker to add to it. */
function ManageFavourites({ ctx, close }: { ctx: DashCtx; close: () => void }) {
  const words = dashEverydayWords(ctx.o.locale);
  const w = words.favourites;
  const q = homeQuickWords(ctx.o.locale).favourites;
  const favourites = useHomeFavourites(ctx.app);
  const save = useHomeFavouritesSave(ctx.app);
  const [adding, setAdding] = useState(false);
  const [find, setFind] = useState('');
  const rows = favourites.data?.items ?? [];
  const tiles = useMemo(() => dashFavouriteTiles(rows, ctx.o), [rows, ctx.o]);
  const refs = favouriteRefsOf(rows);
  const full = refs.length >= 24;
  const devices = useDevicesAll(ctx, adding);
  const scenes = useHomeScenes(ctx.app, undefined, adding);
  const roomNames = useMemo(() => {
    const names = new Map<string, string>(ctx.view.rooms.map((r) => [r.room, r.name]));
    for (const d of devices.data?.rows ?? []) if (d.room && d.roomName) names.set(d.room, d.roomName);
    return names;
  }, [ctx.view.rooms, devices.data]);
  const choices = useMemo(
    () => favouriteChoices(devices.data?.rows ?? [], scenes.data ?? [], roomNames, refs, find, ctx.o.locale),
    [devices.data, scenes.data, roomNames, refs, find, ctx.o.locale],
  );
  const busy = save.isPending;
  const group = (heading: string, list: readonly FavouriteChoice[]) =>
    list.length ? (
      <section className={e.group}>
        <h4>{heading}</h4>
        {list.map((choice) => (
          <div key={choice.key} className={e.item} data-dash-favourite-choice={choice.key}>
            <Icon icon={FAVOURITE_ICONS[choice.icon]} size={21} />
            <span className={e.grow}>
              <b>{choice.title}</b>
              <small>{choice.sub}</small>
            </span>
            {choice.added ? (
              <span className={e.added}>
                <Icon icon={Check} size={15} />
                {q.pick.added}
              </span>
            ) : (
              <button
                type="button"
                className={e.btn}
                disabled={full || busy}
                aria-label={`${q.add}: ${choice.title}, ${choice.sub}`}
                onClick={() => save.mutate(withFavourite(refs, choice.ref))}
              >
                {q.add}
              </button>
            )}
          </div>
        ))}
      </section>
    ) : null;
  return (
    <Modal open onOpenChange={(o) => !o && close()} padded={false} className={e.sheet}>
      <SheetHead
        title={adding ? q.pick.title : w.manageTitle}
        onClose={close}
        back={adding ? () => setAdding(false) : undefined}
        ctx={ctx}
      />
      <div className={e.sheetBody}>
        {adding ? (
          <>
            <label className={e.find}>
              <Icon icon={Search} size={16} />
              <input
                type="search"
                value={find}
                placeholder={q.pick.find}
                aria-label={q.pick.find}
                onChange={(ev) => setFind(ev.target.value)}
              />
            </label>
            {!devices.data ? <p className={e.quiet}>{q.pick.loading}</p> : null}
            {devices.data && choices.scenes.length === 0 && choices.devices.length === 0 ? (
              <p className={e.quiet}>{fillQuick(q.pick.none, { find })}</p>
            ) : null}
            {full ? <p className={e.quiet}>{q.full}</p> : null}
            {group(q.pick.scenes, choices.scenes)}
            {group(q.pick.devices, choices.devices)}
          </>
        ) : (
          <>
            <p className={e.lead}>{w.manageLine}</p>
            <div>
              {tiles.map((t, i) => (
                <div key={t.key} className={e.item} data-dash-favourite-row={t.key}>
                  <Icon icon={FAVOURITE_ICONS[t.icon]} size={21} />
                  <span className={e.grow}>
                    <b>{t.title}</b>
                    <small>{t.sub}</small>
                  </span>
                  <button
                    type="button"
                    className={e.tap}
                    aria-label={fillQuick(q.earlier, { name: t.title })}
                    disabled={busy || i === 0}
                    onClick={() => save.mutate(movedFavourite(refs, t.key, -1))}
                  >
                    <Icon icon={ArrowUp} size={17} />
                  </button>
                  <button
                    type="button"
                    className={e.tap}
                    aria-label={fillQuick(q.later, { name: t.title })}
                    disabled={busy || i === tiles.length - 1}
                    onClick={() => save.mutate(movedFavourite(refs, t.key, 1))}
                  >
                    <Icon icon={ArrowDown} size={17} />
                  </button>
                  <button
                    type="button"
                    className={cx(e.tap, e.remove)}
                    aria-label={fillQuick(q.remove, { name: t.title })}
                    disabled={busy}
                    onClick={() => save.mutate(withoutFavourite(refs, t.key))}
                  >
                    <Icon icon={X} size={17} />
                  </button>
                </div>
              ))}
            </div>
            {full ? <p className={e.quiet}>{q.full}</p> : null}
            <div className={e.acts}>
              <button type="button" className={e.btn} disabled={full} onClick={() => setAdding(true)}>
                <Icon icon={Plus} size={16} />
                {w.add}
              </button>
              <button type="button" className={cx(e.btn, e.solid)} onClick={close}>
                {w.done}
              </button>
            </div>
          </>
        )}
        <div aria-live="polite">{save.isError ? <p className={e.warnLine}>{q.saveError}</p> : null}</div>
      </div>
    </Modal>
  );
}

/* Open now ------------------------------------------------------------------------------------------------------- */

function contactIcon(row: DashContactRow): LucideIcon {
  if (row.state === 'open') return DoorOpen;
  if (row.state === 'closed') return DoorClosed;
  return CircleHelp;
}

function ContactItem({ row, onOpen }: { row: DashContactRow; onOpen: () => void }) {
  const tone = row.state === 'open' ? e.lit : row.state === 'unknown' ? e.bad : e.ok;
  return (
    <button
      type="button"
      className={e.item}
      onClick={onOpen}
      aria-label={row.spoken}
      data-dash-contact={row.key}
      data-state={row.state}
    >
      <Icon icon={contactIcon(row)} size={21} className={tone} />
      <span className={e.grow}>
        <b>{row.name}</b>
        {row.line ? <small>{row.line}</small> : null}
      </span>
      <b className={cx(e.state, row.state !== 'closed' && tone)}>{row.stateText}</b>
      <Icon icon={ChevronRight} size={16} />
    </button>
  );
}

function OpenNow({ title, contacts, ctx }: { title: string; contacts: readonly string[]; ctx: DashCtx }) {
  const w = dashEverydayWords(ctx.o.locale);
  const view = useMemo(
    () => dashOpenNow(contacts, { ...ctx.view, rooms: ctx.widgetRooms ?? ctx.view.rooms }, ctx.o),
    [contacts, ctx.view, ctx.widgetRooms, ctx.o],
  );
  const [sheet, setSheet] = useState<{ all: boolean; key: string | null } | null>(null);
  const chosen = sheet?.key ? (view.all.find((r) => r.key === sheet.key) ?? null) : null;
  return (
    <Card
      icon={DoorOpen}
      title={title}
      kind="open_now"
      side={
        <button type="button" className={e.link} onClick={() => setSheet({ all: true, key: null })}>
          {w.common.viewAll}
        </button>
      }
    >
      <div>
        {view.attention.map((r) => (
          <ContactItem key={r.key} row={r} onOpen={() => setSheet({ all: false, key: r.key })} />
        ))}
        {view.allClosed ? (
          <div className={e.item} data-dash-all-closed="">
            <Icon icon={CircleCheck} size={21} className={e.ok} />
            <span className={e.grow}>
              <b>{view.allClosed.title}</b>
              {view.allClosed.line ? <small>{view.allClosed.line}</small> : null}
            </span>
          </div>
        ) : null}
      </div>
      <Foot icon={Check}>{view.foot}</Foot>
      {sheet ? (
        <Modal open onOpenChange={(o) => !o && setSheet(null)} padded={false} className={e.sheet}>
          {chosen ? (
            <ContactDetail
              row={chosen}
              ctx={ctx}
              close={() => setSheet(null)}
              back={sheet.all ? () => setSheet({ all: true, key: null }) : undefined}
            />
          ) : (
            <>
              <SheetHead title={w.openNow.allTitle} onClose={() => setSheet(null)} ctx={ctx} />
              <div className={e.sheetBody}>
                {view.all.map((r) => (
                  <ContactItem key={r.key} row={r} onOpen={() => setSheet({ all: true, key: r.key })} />
                ))}
              </div>
            </>
          )}
        </Modal>
      ) : null}
    </Card>
  );
}

function ContactDetail({
  row,
  ctx,
  close,
  back,
}: {
  row: DashContactRow;
  ctx: DashCtx;
  close: () => void;
  back?: (() => void) | undefined;
}) {
  const w = dashEverydayWords(ctx.o.locale);
  const base = useHomeBase();
  const page = useHomeDevice(ctx.api, row.device);
  const battery = page.data?.health?.battery;
  const facts = [
    row.room ?? (row.device ? w.common.notInRoom : null),
    battery != null ? fillQuick(w.openNow.battery, { percent: `${Math.round(battery)} %` }) : null,
  ].filter(Boolean);
  const tone = row.state === 'open' ? e.lit : row.state === 'unknown' ? e.bad : e.ok;
  return (
    <>
      <SheetHead title={row.name} onClose={close} back={back} ctx={ctx} />
      <div className={e.sheetBody} data-dash-contact-detail={row.key}>
        <div className={e.detailState}>
          <Icon icon={contactIcon(row)} size={21} className={tone} />
          <b className={tone}>{row.stateText}</b>
          {row.line ? <span>{row.line}</span> : null}
        </div>
        {row.explain ? <p className={e.lead}>{row.explain}</p> : null}
        {facts.length ? <p className={e.lead}>{facts.join(' · ')}</p> : null}
        {row.device ? (
          <Link
            to={`${base}/devices/${encodeURIComponent(row.device)}` as never}
            className={cx(e.btn, e.wide)}
            onClick={close}
          >
            {w.common.openDevice}
            <Icon icon={ChevronRight} size={16} />
          </Link>
        ) : null}
      </div>
    </>
  );
}

/* Device health -------------------------------------------------------------------------------------------------- */

function Health({ title, ctx }: { title: string; ctx: DashCtx }) {
  const words = dashEverydayWords(ctx.o.locale);
  const w = words.health;
  const health = useHomeHealth(ctx.app);
  const [all, setAll] = useState(false);
  const [room, setRoom] = useState<string | null>(null);
  const list = health.list;
  const view = useMemo(() => (list ? dashHealth(list, null, ctx.o) : null), [list, ctx.o]);
  const filtered = useMemo(
    () => (list && all ? dashHealth(list, room, ctx.o) : null),
    [list, all, room, ctx.o],
  );
  const more = view
    ? view.rows.length > DASH_HEALTH_CARD_ROWS || view.rooms.length > 1 || !!health.more
    : false;
  return (
    <Card
      icon={HeartPulse}
      title={title}
      kind="health"
      side={
        more ? (
          <button type="button" className={e.link} onClick={() => setAll(true)}>
            {words.common.viewAll}
          </button>
        ) : null
      }
    >
      {health.isError && !view ? (
        <Problem text={w.loadError} retry={health.refetch} ctx={ctx} />
      ) : !view ? (
        <p className={e.quiet}>{words.common.loading}</p>
      ) : (
        <>
          <div className={e.terminal}>
            <div>
              <div className={e.caps}>{w.offline}</div>
              <div className={cx(e.big, view.offline > 0 && e.bad)}>{view.offline}</div>
            </div>
            <div>
              <div className={e.caps}>{w.lowBattery}</div>
              <div className={cx(e.big, view.lowBattery > 0 && e.lit)}>{view.lowBattery}</div>
            </div>
          </div>
          <div className={e.rule}>
            {view.rows.slice(0, DASH_HEALTH_CARD_ROWS).map((r) => (
              <HealthItem key={r.device} row={r} />
            ))}
            {view.clear ? (
              <div className={e.item}>
                <Icon icon={CircleCheck} size={21} className={e.ok} />
                <span className={e.grow}>
                  <b>{view.clear}</b>
                </span>
              </div>
            ) : null}
          </div>
          <Foot>{view.foot}</Foot>
        </>
      )}
      {all && filtered ? (
        <Modal open onOpenChange={(o) => !o && setAll(false)} padded={false} className={e.sheet}>
          <SheetHead title={title} onClose={() => setAll(false)} ctx={ctx} />
          <div className={e.sheetBody}>
            {filtered.rooms.length > 1 || room ? (
              <label className={e.select}>
                <span>{w.room}</span>
                <select value={room ?? ''} onChange={(ev) => setRoom(ev.target.value || null)}>
                  <option value="">{w.allRooms}</option>
                  {filtered.rooms.map((r) => (
                    <option key={r.room} value={r.room}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <div>
              {filtered.rows.map((r) => (
                <HealthItem key={r.device} row={r} onOpen={() => setAll(false)} />
              ))}
              {filtered.clear ? <p className={e.quiet}>{filtered.clear}</p> : null}
            </div>
            {health.more ? (
              <button type="button" className={e.btn} disabled={health.loadingMore} onClick={health.more}>
                {w.more}
              </button>
            ) : null}
          </div>
        </Modal>
      ) : null}
    </Card>
  );
}

function HealthItem({
  row,
  onOpen,
}: {
  row: ReturnType<typeof dashHealth>['rows'][number];
  onOpen?: () => void;
}) {
  const base = useHomeBase();
  const offline = row.state === 'not_responding';
  return (
    <Link
      to={`${base}/devices/${encodeURIComponent(row.device)}` as never}
      className={e.item}
      aria-label={row.spoken}
      onClick={onOpen}
      data-dash-health={row.state}
    >
      <Icon icon={offline ? WifiOff : BatteryLow} size={21} className={offline ? e.bad : e.lit} />
      <span className={e.grow}>
        <b>{row.name}</b>
        <small>{row.line}</small>
      </span>
      {row.tail ? <span className={cx(e.num, e.lit)}>{row.tail}</span> : null}
      <Icon icon={ChevronRight} size={16} />
    </Link>
  );
}
