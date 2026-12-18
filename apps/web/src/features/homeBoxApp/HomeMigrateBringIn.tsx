/**
 * Step 2 of Migrate from Home Assistant: Bring in, on one page. Home reads Home Assistant by itself as the page opens
 * (with its configuration folder where a Whombat reads it, once the person picked their Home Assistant through one) and
 * shows what comes in and what stays. Under it, quietly, the person can add the folder as a zip from this computer:
 * Home reads it beside its own connection and shows it, and nothing comes in until Bring in. Bring in reads again
 * first when the read got too old. Where the Home box counts them, it also says which of Home Assistant's calls Home
 * can't make yet. Brought in shows the rooms by floor with Home's guesses in place: each counts as right, with Change
 * beside it. Until Take over, Home only reads.
 */

import { Link } from '@tanstack/react-router';
import { homeWhereFrom } from '@whombat/client/home-box';
import { useHomeDevices, useHomeOverview } from '@whombat/client/home-box/react';
import {
  type HomeMoveCard,
  type HomeMoveFloorView,
  type HomeMoveGuessView,
  type HomeMoveRow,
  homeMoveBringInView,
  homeMoveBroughtInView,
  homeMoveFavouritesLine,
  homeMoveFileShown,
  homeMoveFileView,
  homeMoveFreshLine,
  homeMoveHead,
} from '@whombat/client/home-box-app';
import {
  useHomeDevicePlace,
  useHomeImportReview,
  useHomeMigrationSet,
  useHomeMoveBringIn,
  useHomeMoveBroughtIn,
  useHomeMoveFavourites,
  useHomeMoveLook,
  useHomeReviewCheck,
} from '@whombat/client/home-box-app/react';
import {
  Cable,
  Check,
  CircleHelp,
  CircleMinus,
  Eye,
  Folder,
  FolderCheck,
  FolderInput,
  Home as HomeIcon,
  Info,
  RefreshCw,
  Star,
  TriangleAlert,
  X,
  Zap,
} from 'lucide-react';
import { type ChangeEvent, Fragment, type ReactNode, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { ImportOperationsNote } from '../homeBox/HomeOperationReview';
import m from './HomeMigrate.module.css';
import {
  Card,
  Foot,
  Head,
  type MoveCtx,
  MoveIcon,
  Note,
  Primary,
  Quiet,
  Row,
  Spin,
  Split,
  useMoveWhombats,
} from './HomeMigrateBits';
import { NO_WHOMBATS } from './homeMigrateLook';

/* Bring in ---------------------------------------------------------------------------------------------------------- */

export function BringInScreen({ ctx }: { ctx: MoveCtx }) {
  const { here, o, w, m: mig } = ctx;
  // The person's Whombats are asked for the folder only once the person picked a Home Assistant through one.
  const look = useHomeMoveLook(here.box);
  const found = useMoveWhombats(here, look.asked);
  const whombats = look.asked ? found.whombats : NO_WHOMBATS;
  const looking = look.asked && found.looking;
  const overview = useHomeOverview(here.api);
  const bring = useHomeMoveBringIn(here.app, { whombats, looking, migration: mig, locale: o.locale ?? null });
  const p = bring.preview;
  const view = p ? homeMoveBringInView(p, overview.data, o) : null;
  const again = mig.takeOver !== null;
  const file = homeMoveFileShown({
    api: here.state.phase === 'open' ? here.state.api : here.version,
    role: ctx.role,
    bytes: !!here.app?.callWithBytes,
    preview: p,
    held: bring.file.held,
  });
  const submit = () =>
    bring.commit.mutate(undefined, {
      onSuccess: (out) => {
        if (out.brought) ctx.go({ step: 'brought_in' });
      },
      onError: ctx.fail,
    });
  const lead = view?.lead ?? w.bringIn.lead;
  const sub = view ? (
    <span>
      {view.read}
      {view.yaml ? ` · ${view.yaml}` : null}
    </span>
  ) : null;

  return (
    <div data-home-migrate-step="bring_in">
      <Head head={homeMoveHead(2, o)} kick={w.kick} title={w.bringIn.title} lead={lead} sub={sub} />
      <div className={m.body}>
        {bring.reading && !p ? (
          <p className={m.quiet} role="status" data-home-migrate-reading="">
            <Spin />
            <span>{w.bringIn.reading}</span>
          </p>
        ) : null}
        {bring.readFailed ? (
          <div data-home-migrate-read-failed="">
            <Note warn icon={TriangleAlert}>
              {w.bringIn.readFailed}
            </Note>
            <div className={m.linkrow}>
              <button type="button" className={cx(m.btn, m.sm)} onClick={bring.again}>
                <Icon icon={RefreshCw} size={15} />
                {w.bringIn.readAgain}
              </button>
            </div>
          </div>
        ) : null}
        {p && bring.fresh ? <Note icon={RefreshCw}>{homeMoveFreshLine(p, o)}</Note> : null}
        {view && again && view.adds === 0 ? <Note icon={Check}>{view.nothingNew}</Note> : null}
        {view ? (
          <>
            <div className={m.two}>
              <Card icon={<Icon icon={HomeIcon} size={18} />} title={view.rooms.title} sub={view.rooms.sub}>
                {view.rooms.floors.length ? (
                  <Floors floors={view.rooms.floors} />
                ) : view.rooms.note ? (
                  <div className={m.cardline} style={{ borderTop: 0 }}>
                    <Icon icon={Info} size={17} />
                    <span>{view.rooms.note}</span>
                  </div>
                ) : null}
              </Card>
              <div className={m.col}>
                <RowsCard icon={<Icon icon={Cable} size={18} />} card={view.devices} testid="devices" />
                {view.look ? (
                  <RowsCard
                    icon={<Icon icon={CircleHelp} size={18} />}
                    tone="warn"
                    card={view.look}
                    testid="look"
                  />
                ) : null}
              </div>
            </div>
            <div className={m.two}>
              {view.routines ? (
                <RowsCard icon={<Icon icon={Zap} size={18} />} card={view.routines} testid="routines" />
              ) : null}
              <RowsCard
                icon={<Icon icon={CircleMinus} size={18} />}
                card={view.leftOut}
                quiet
                testid="left-out"
              />
            </div>
            {/* What the read counted of Home Assistant's calls; only a Home box from 2.28 says, else nothing shows. */}
            <ImportOperationsNote answer={p} locale={o.locale ?? null} />
            {file ? (
              <FilePart
                file={bring.file}
                locale={o.locale ?? null}
                still={bring.commit.isPending || bring.reading}
              />
            ) : null}
          </>
        ) : null}
      </div>
      <Foot
        ctx={ctx}
        back={() => ctx.go({ step: 'connect' })}
        primary={
          view ? (
            <Primary
              busy={bring.commit.isPending || bring.reading || bring.file.busy}
              onClick={submit}
              testid="bring-in"
            >
              {bring.commit.isPending ? w.bringIn.bringing : view.submit}
            </Primary>
          ) : null
        }
      />
    </div>
  );
}

/**
 * Home Assistant's configuration folder as a zip from this computer, quietly under what comes in: chosen with the
 * browser's file chooser, read by Home beside its own connection and shown. Nothing is brought in by choosing it.
 */
function FilePart({
  file,
  locale,
  still,
}: {
  file: ReturnType<typeof useHomeMoveBringIn>['file'];
  locale: string | null;
  /** Bring in or a read is under way: nothing to choose meanwhile. */
  still: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const view = homeMoveFileView(file.state, locale);
  const picked = (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.currentTarget.files?.[0] ?? null;
    // The same file can be chosen again after it was fixed.
    event.currentTarget.value = '';
    if (!chosen) return;
    file.choose({
      name: chosen.name,
      size: chosen.size,
      read: async (limit) => new Uint8Array(await chosen.slice(0, limit).arrayBuffer()),
    });
  };
  return (
    <div className={m.file} data-home-migrate-file="">
      <Quiet icon={file.held ? FolderCheck : Folder}>{view.line}</Quiet>
      {view.busy ? (
        <p className={m.quiet} role="status">
          <Spin />
          <span>{view.busy}</span>
        </p>
      ) : null}
      {view.problem ? (
        <Note warn icon={TriangleAlert}>
          {view.problem}
        </Note>
      ) : null}
      {still || (!view.choose && !view.leaveOut) ? null : (
        <div className={m.linkrow}>
          {view.choose ? (
            <button
              type="button"
              className={m.qlink}
              onClick={() => input.current?.click()}
              data-home-migrate-file-choose=""
            >
              <Icon icon={FolderInput} size={16} />
              {view.choose}
            </button>
          ) : null}
          {view.leaveOut ? (
            <button
              type="button"
              className={m.qlink}
              onClick={file.leaveOut}
              data-home-migrate-file-leave-out=""
            >
              <Icon icon={X} size={16} />
              {view.leaveOut}
            </button>
          ) : null}
        </div>
      )}
      <input
        ref={input}
        type="file"
        accept=".zip,application/zip,application/x-zip-compressed"
        hidden
        tabIndex={-1}
        aria-hidden="true"
        onChange={picked}
        data-home-migrate-file-input=""
      />
    </div>
  );
}

function RowsCard({
  icon,
  tone,
  card,
  quiet = false,
  testid,
}: {
  icon: ReactNode;
  tone?: 'warn' | null;
  card: HomeMoveCard;
  quiet?: boolean;
  testid: string;
}) {
  return (
    <Card icon={icon} tone={tone ?? null} title={card.title} sub={card.sub} testid={testid}>
      {card.rows.map((r: HomeMoveRow, i) => (
        <Row
          key={r.key}
          first={i === 0}
          quiet={quiet}
          icon={r.icon}
          tone={r.tone}
          title={r.title}
          line={
            r.line || r.mono ? (
              <>
                {r.line}
                {r.line && r.mono ? <br /> : null}
                {r.mono ? <Split s={r.mono} /> : null}
              </>
            ) : null
          }
          count={r.count}
          testid={r.key}
        />
      ))}
    </Card>
  );
}

function Floors({ floors }: { floors: HomeMoveFloorView[] }) {
  return (
    <>
      {floors.map((f, i) => (
        <Fragment key={f.key}>
          <div className={cx(m.flr, i === 0 && m.first)}>
            <b>{f.name}</b>
            <span>{f.line}</span>
          </div>
          {f.rooms.map((r) => (
            <div key={r.room} className={m.rmrow}>
              <span>{r.name}</span>
              <span className={m.c}>{r.devices}</span>
            </div>
          ))}
        </Fragment>
      ))}
    </>
  );
}

/* Brought in -------------------------------------------------------------------------------------------------------- */

export function BroughtInScreen({ ctx }: { ctx: MoveCtx }) {
  const { here, o, w, m: mig } = ctx;
  const overview = useHomeOverview(here.api);
  const review = useHomeImportReview(here.app);
  const devices = useHomeDevices(here.api, { limit: 200 });
  const at = useHomeMoveBroughtIn(here.app).data ?? null;
  const favourites = useHomeMoveFavourites();
  const set = useHomeMigrationSet(here.app);
  const [before, setBefore] = useState<Record<string, string>>({});
  const you = here.state.phase === 'open' ? (here.state.you?.name ?? null) : null;
  const rows = useMemo(() => new Map((devices.data?.rows ?? []).map((d) => [d.id, d])), [devices.data]);
  const view = homeMoveBroughtInView(overview.data, review.data, at, {
    ...o,
    you,
    where: (id) => {
      const d = rows.get(id);
      return d ? homeWhereFrom(d, o.locale) : null;
    },
    before: (item) => before[item] ?? null,
    state: mig.state,
  });
  const fav = favourites ? homeMoveFavouritesLine(favourites.before, favourites.after, o) : null;
  const rooms = useMemo(
    () =>
      (overview.data?.floors ?? []).map((f) => ({
        floor: f.name,
        rooms: f.rooms.map((r) => ({ id: r.id, name: r.name })),
      })),
    [overview.data],
  );
  const roomName = (id: string | null) =>
    id ? (rooms.flatMap((f) => f.rooms).find((r) => r.id === id)?.name ?? null) : null;
  const next = () => {
    // An older app left the move after Bring in without pausing control: Home only reads from here on.
    if (mig.state === 'setting_up')
      return set.mutate({ do: 'shadow' }, { onSuccess: () => ctx.go({}), onError: ctx.fail });
    ctx.go({});
  };
  const guesses = (list: HomeMoveGuessView[]) =>
    list.map((g) => (
      <Guess
        key={g.item}
        ctx={ctx}
        g={g}
        rooms={rooms}
        onMoved={(from) => {
          const name = roomName(from);
          if (name) setBefore((b) => ({ ...b, [g.item]: name }));
        }}
      />
    ));

  return (
    <div data-home-migrate-step="brought_in">
      <Head head={homeMoveHead(2, o)} kick={w.kick} title={view.title} sub={view.sub} lead={view.lead} />
      <div className={m.body}>
        {fav ? (
          <section className={cx(m.card, m.favline)} data-home-migrate-favourites="">
            <span className={m.ic}>
              <Icon icon={Star} size={18} />
            </span>
            <div className={m.tx}>{fav}</div>
          </section>
        ) : null}
        <Card icon={<Icon icon={HomeIcon} size={18} />} title={view.rooms} sub={view.roomsSub} testid="rooms">
          {view.floors.map((f, i) => (
            <Fragment key={f.key}>
              <div className={cx(m.flr, i === 0 && m.first)}>
                <b>{f.name}</b>
                <span>{f.line}</span>
              </div>
              {f.rooms.map((r) => (
                <Fragment key={r.room}>
                  <div className={m.rmrow}>
                    <span>{r.name}</span>
                    <span className={m.c}>{r.devices}</span>
                  </div>
                  {guesses(r.guesses)}
                </Fragment>
              ))}
            </Fragment>
          ))}
          {view.loose ? (
            <>
              <div className={cx(m.flr, view.floors.length === 0 && m.first)}>
                <b>{view.loose.title}</b>
              </div>
              {guesses(view.loose.guesses)}
            </>
          ) : null}
        </Card>
        {view.quiet ? <Quiet icon={Eye}>{view.quiet}</Quiet> : null}
      </div>
      <Foot
        ctx={ctx}
        // Back is the step before, Connect, as on the phone: Bring in's first page would only read again.
        back={() => ctx.go({ step: 'connect' })}
        primary={
          <Primary busy={set.isPending} onClick={next} testid="brought-in">
            {w.continue}
          </Primary>
        }
      />
    </div>
  );
}

/**
 * One of Home's guesses, in place under its room. Change: another room for a device (Move), the device's or the room's
 * own page for its kind or floor, or Keep apart for two rooms Home made one.
 */
function Guess({
  ctx,
  g,
  rooms,
  onMoved,
}: {
  ctx: MoveCtx;
  g: HomeMoveGuessView;
  rooms: { floor: string; rooms: { id: string; name: string }[] }[];
  onMoved: (from: string | null) => void;
}) {
  const { here, w } = ctx;
  const id = useId();
  const [open, setOpen] = useState(false);
  const [picked, setTo] = useState(g.room ?? '');
  // A device in no room: the picker shows the first room, and Move goes there unless another is picked.
  const to = picked || (rooms[0]?.rooms[0]?.id ?? '');
  const place = useHomeDevicePlace(here.app);
  const check = useHomeReviewCheck(here.app);
  const sm = cx(m.btn, m.sm);
  const change =
    g.change === 'device' && g.device ? (
      <Link to={`${here.base}/devices/${g.device}` as never} className={sm} data-home-migrate-change="device">
        {w.change}
      </Link>
    ) : g.change === 'room' && g.room ? (
      <Link to={`${here.base}/rooms/${g.room}` as never} className={sm} data-home-migrate-change="room">
        {w.change}
      </Link>
    ) : g.change === 'place' || g.change === 'apart' ? (
      <button
        type="button"
        className={sm}
        aria-expanded={open}
        onClick={() => setOpen((x) => !x)}
        data-home-migrate-change={g.change}
      >
        {w.change}
      </button>
    ) : null;
  return (
    <div className={m.gs} data-home-migrate-guess={g.item}>
      <span className={cx(m.gl, g.checked && m.ok)}>
        <MoveIcon icon={g.icon} size={15} />
      </span>
      <div className={m.w}>
        <b>{g.title}</b>
        {g.src ? <span className={m.src}>{g.src}</span> : null}
        {g.by ? (
          <p className={m.by}>
            <Icon icon={Check} size={14} />
            {g.by}
          </p>
        ) : null}
        <p>{g.says}</p>
      </div>
      {change}
      {open && g.change === 'place' && g.device ? (
        <div className={m.pick}>
          <label htmlFor={`${id}-room`}>{w.guess.moveTo}</label>
          <select
            id={`${id}-room`}
            value={to}
            onChange={(e) => setTo(e.target.value)}
            disabled={place.isPending}
            data-home-migrate-room-pick=""
          >
            {rooms.map((f) => (
              <optgroup key={f.floor} label={f.floor}>
                {f.rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <button
            type="button"
            className={cx(m.btn, m.sm, m.pri)}
            disabled={place.isPending || !to || to === g.room}
            onClick={() =>
              place.mutate(
                { device: g.device as string, room: to, item: g.item },
                {
                  onSuccess: () => {
                    onMoved(g.room);
                    setOpen(false);
                  },
                  onError: ctx.fail,
                },
              )
            }
            data-home-migrate-move=""
          >
            {place.isPending ? <Spin /> : null}
            {w.guess.move}
          </button>
        </div>
      ) : null}
      {open && g.change === 'apart' ? (
        <div className={m.pick}>
          <span>{w.guess.keepApartLine}</span>
          <button
            type="button"
            className={cx(m.btn, m.sm, m.pri)}
            disabled={check.isPending}
            onClick={() =>
              check.mutate(
                { item: g.item, answer: 'keep_apart' },
                { onSuccess: () => setOpen(false), onError: ctx.fail },
              )
            }
            data-home-migrate-keep-apart=""
          >
            {check.isPending ? <Spin /> : null}
            {w.guess.keepApart}
          </button>
        </div>
      ) : null}
    </div>
  );
}
