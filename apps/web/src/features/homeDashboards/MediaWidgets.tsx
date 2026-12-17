/**
 * The Media player and Doorbell and camera widgets of a Home dashboard on the web (Home API 2.38, the mock in
 * docs/design-handoff/home-dashboard-widgets/). Both read what the Home page's own cards read, as the person viewing:
 *
 * - **Media player**: the page room's player (or the one chosen in the card), with its playback and source as Home last
 *   heard them, and only the controls its `may` offers this person: its remote keys for previous, play or pause and
 *   next, mute, and a volume up to its ceiling. Each press is one action sent once; a player set to “Ask me” asks first.
 * - **Doorbell and camera**: a camera's last event and when, and its picture only when the person asks for it with their
 *   own grant: joined and checked by `useHomeCameraSnapshot`, held in memory alone and dropped after two minutes, on
 *   Hide, or when the card goes. Live view never opens a stream the app can't show.
 *
 * Every word and decision comes from `@whombat/client/home-box-app` (`dashMediaWidgets.ts`, `media.ts`, `cameras.ts`).
 */
import { homeMediaNames, homeMediaWords } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import {
  type DashboardSection,
  dashCameraCardView,
  dashCameraPick,
  dashMediaCardView,
  dashMediaKeyAct,
  dashMediaPick,
  dashMediaVolumeAct,
  dashMediaWords,
  fillWords,
  HOME_CAMERA_PICTURE_SHOW_MS,
  homeAppErrorText,
  homeCameraClearedText,
  homeCameraKey,
  homeCameraSnapshotRefusalText,
  homeCameraSpoiledText,
  homeCamerasWords,
  homeCameraTime,
  homeMediaAskText,
  homeMediaOutcome,
  homeMediaPlayerView,
  type MediaAct,
} from '@whombat/client/home-box-app';
import {
  useHomeCameraSnapshot,
  useHomeCameras,
  useHomeMedia,
  useHomeMediaAct,
} from '@whombat/client/home-box-app/react';
import {
  BellRing,
  Camera,
  ChevronDown,
  CircleAlert,
  LockKeyhole,
  type LucideIcon,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Speaker,
  Square,
  Video,
  Volume2,
  VolumeX,
  WifiOff,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { type HomeCamerasPlace, useHomeCamerasPlace } from '../homeBox/HouseholdCameras';
import type { DashCtx } from './dashboardSections';
import { DashSlider } from './dashParts';
import m from './MediaWidgets.module.css';

/** The Media player or Doorbell and camera widget, as its kind says. */
export function MediaWidgets({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  const place = useHomeCamerasPlace();
  if (widget.kind === 'camera') return <CameraCard title={widget.title ?? null} ctx={ctx} place={place} />;
  if (widget.kind === 'media') return <PlayerCard title={widget.title ?? null} ctx={ctx} place={place} />;
  return null;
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
  title: ReactNode;
  side?: ReactNode;
  kind: string;
  children: ReactNode;
}) {
  return (
    <section className={m.card} data-dash-widget={kind}>
      <div className={m.head}>
        <Icon icon={icon} size={21} className={m.headIcon} />
        <h2 className={m.title}>{title}</h2>
        {side ? <div className={m.side}>{side}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** The quiet line of a card with nothing to draw, or a problem with its way out. */
function Quiet({
  icon,
  text,
  alert = false,
  action,
}: {
  icon: LucideIcon;
  text: string;
  alert?: boolean;
  action?: ReactNode;
}) {
  return (
    <div className={m.quiet} role={alert ? 'alert' : undefined}>
      <Icon icon={icon} size={16} />
      <span className={m.grow}>{text}</span>
      {action}
    </div>
  );
}

/** The in-card choice of player or camera, when Home lists more than one. */
function Choose({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly { key: string; name: string }[];
  onChange: (key: string) => void;
}) {
  return (
    <select
      className={m.choose}
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      data-dash-choose=""
    >
      {options.map((o) => (
        <option key={o.key} value={o.key}>
          {o.name}
        </option>
      ))}
    </select>
  );
}

/** The names of the home's rooms: the dashboard's own, then the overview's (which the dashboard reads already). */
function useRoomNames(ctx: DashCtx): (id: string) => string | null {
  const overview = useHomeOverview(ctx.api);
  const floors = overview.data?.floors;
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const f of floors ?? []) for (const r of f.rooms) names.set(r.id, r.name);
    for (const r of ctx.view.rooms) names.set(r.room, r.name);
    return (id: string) => names.get(id) ?? null;
  }, [floors, ctx.view.rooms]);
}

/* Media player -------------------------------------------------------------------------------------------------- */

function PlayerCard({
  title,
  ctx,
  place,
}: {
  title: string | null;
  ctx: DashCtx;
  place: HomeCamerasPlace | null;
}) {
  const { o } = ctx;
  const w = useMemo(() => dashMediaWords(o.locale), [o.locale]);
  const mw = useMemo(() => homeMediaWords(o.locale), [o.locale]);
  const media = useHomeMedia(place?.app ?? null, {
    version: place?.version,
    role: place?.role,
    route: place?.route,
    connected: place?.connected ?? false,
  });
  const action = useHomeMediaAct(place?.app ?? null, {
    box: place?.box ?? '',
    session: place?.session ?? null,
  });
  const roomName = useRoomNames(ctx);
  const { access, rows, groups } = media;
  const names = useMemo(() => homeMediaNames(rows ?? [], groups, roomName), [rows, groups, roomName]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [asking, setAsking] = useState<MediaAct | null>(null);
  const [volume, setVolume] = useState<{ key: string; percent: number } | null>(null);
  const answer = useRef<HTMLDivElement>(null);
  const pageRoom = ctx.view.dashboard.pages.find((p) => p.key === ctx.view.page)?.room ?? null;
  const key = dashMediaPick(rows ?? [], pageRoom, chosen);
  const row = rows?.find((r) => r.player === key) ?? null;
  const card = useMemo(
    () =>
      row
        ? dashMediaCardView(homeMediaPlayerView(row, { access, groups, names, now: media.now }, o), o)
        : null,
    [row, access, groups, names, media.now, o],
  );
  // A question belongs to the player it was asked about; a volume being set shows until Home says how it is.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the player matters here
  useEffect(() => setAsking(null), [key]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new reading replaces the volume being set
  useEffect(() => setVolume(null), [row?.volume, key]);
  useEffect(() => {
    if (asking) answer.current?.querySelector('button')?.focus();
  }, [asking]);

  const head = (side?: ReactNode) => ({ icon: Speaker, title: title ?? w.media.title, kind: 'media', side });
  if (access.view === 'older')
    return (
      <Card {...head()}>
        <Quiet icon={CircleAlert} text={w.media.older} />
      </Card>
    );
  if (media.error)
    return (
      <Card {...head()}>
        <Quiet
          icon={WifiOff}
          alert
          text={homeAppErrorText(media.error, o)}
          action={
            <button type="button" className={m.link} onClick={media.readAgain}>
              {mw.readAgain}
            </button>
          }
        />
      </Card>
    );
  if (!card || !row)
    return (
      <Card {...head()}>
        <Quiet icon={Speaker} text={rows === null && place?.connected ? w.media.reading : w.media.none} />
      </Card>
    );

  const mine = action.state.status !== 'idle' && action.state.player === card.key;
  const outcome = mine ? homeMediaOutcome(action.state, names, o) : null;
  const off = ctx.canSwitch === false || card.blocked !== null || action.sending || asking !== null;
  const send = (act: MediaAct) => {
    if (off) return;
    if (card.ask) setAsking(act);
    else void action.act(card.key, act, { confirmed: false });
  };
  const sure = () => {
    if (!asking || action.sending) return;
    const act = asking;
    setAsking(null);
    void action.act(card.key, act, { confirmed: true });
  };
  const shownVolume = volume?.key === card.key ? volume.percent : (card.volume?.now ?? 0);
  const choices = (rows ?? []).map((r) => ({
    key: r.player,
    name: rows && rows.length > 1 ? `${r.name} · ${names.room(r.room) ?? r.room}` : r.name,
  }));
  const status =
    mine && action.state.status === 'sending'
      ? fillWords(mw.control.sending, { name: card.name })
      : outcome && !outcome.urgent
        ? outcome.text
        : '';
  return (
    <Card
      {...head(
        choices.length > 1 ? (
          <Choose label={w.media.choose} value={card.key} options={choices} onChange={setChosen} />
        ) : (
          card.roomName
        ),
      )}
    >
      <div className={m.now} data-media-player={card.key}>
        <div className={m.cover} aria-hidden="true" />
        <div className={m.grow}>
          <small className={m.small}>{card.status}</small>
          <div className={m.track}>{card.name}</div>
          <small className={m.small}>{card.sub}</small>
        </div>
      </div>
      {card.previous || card.toggle || card.next ? (
        <div className={m.transport}>
          {card.previous ? (
            <Tap
              icon={SkipBack}
              label={w.media.previous}
              off={off}
              onPress={() => send(dashMediaKeyAct('previous'))}
            />
          ) : null}
          {card.toggle ? (
            <Tap
              solid
              icon={card.toggle === 'pause' ? Pause : card.toggle === 'stop' ? Square : Play}
              label={w.media[card.toggle]}
              off={off}
              onPress={() => card.toggle && send(dashMediaKeyAct(card.toggle))}
            />
          ) : null}
          {card.next ? (
            <Tap
              icon={SkipForward}
              label={w.media.next}
              off={off}
              onPress={() => send(dashMediaKeyAct('next'))}
            />
          ) : null}
        </div>
      ) : null}
      {card.volume || card.mute ? (
        <div className={m.volume}>
          {card.mute ? (
            <Tap
              icon={card.mute.muted ? VolumeX : Volume2}
              label={card.mute.muted ? w.media.unmute : w.media.mute}
              pressed={card.mute.muted === true}
              off={off}
              onPress={() => send({ kind: 'set_mute', muted: card.mute?.muted !== true })}
            />
          ) : (
            <span className={m.volIcon} aria-hidden="true">
              <Icon icon={Volume2} size={20} />
            </span>
          )}
          {card.volume?.set ? (
            <div className={m.grow}>
              <DashSlider
                value={shownVolume}
                max={card.volume.max}
                label={w.media.volume}
                valueText={(v) => fillWords(w.media.percent, { percent: String(v) })}
                lit={false}
                disabled={off}
                onSet={(v) => {
                  const act = dashMediaVolumeAct(v, card.volume?.max ?? 0);
                  if (!act) return;
                  setVolume({ key: card.key, percent: v });
                  send(act);
                }}
              />
            </div>
          ) : card.volume?.step ? (
            <div className={cx(m.grow, m.steps)}>
              <button
                type="button"
                className={m.btn}
                disabled={off}
                onClick={() => send({ kind: 'step_volume', direction: 'down', stepPct: 5 })}
              >
                {w.media.softer}
              </button>
              <button
                type="button"
                className={m.btn}
                disabled={off}
                onClick={() => send({ kind: 'step_volume', direction: 'up', stepPct: 5 })}
              >
                {w.media.louder}
              </button>
            </div>
          ) : (
            <span className={m.grow} />
          )}
          {card.volume && card.volume.now !== null ? (
            <span className={m.num} title={fillWords(w.media.ceiling, { max: String(card.volume.max) })}>
              {fillWords(w.media.percent, { percent: String(shownVolume) })}
            </span>
          ) : null}
        </div>
      ) : null}
      {card.stale ? <small className={m.small}>{card.stale}</small> : null}
      {card.note ? <Quiet icon={card.blocked === 'look' ? CircleAlert : WifiOff} text={card.note} /> : null}
      {asking ? (
        <div className={m.ask} ref={answer} data-media-ask="">
          <p>{homeMediaAskText(card.key, asking, names, o)}</p>
          <div className={m.row}>
            <button type="button" className={cx(m.btn, m.solid)} onClick={sure}>
              {mw.control.askYes}
            </button>
            <button type="button" className={m.btn} onClick={() => setAsking(null)}>
              {mw.control.askNo}
            </button>
          </div>
        </div>
      ) : null}
      <p className={m.status} role="status" aria-atomic="true">
        {status}
      </p>
      {outcome?.urgent ? <Quiet icon={CircleAlert} alert text={outcome.text} /> : null}
    </Card>
  );
}

function Tap({
  icon,
  label,
  onPress,
  off,
  solid = false,
  pressed,
}: {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  off: boolean;
  solid?: boolean;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      className={cx(m.tap, solid && m.tapSolid)}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={off}
      onClick={onPress}
    >
      <Icon icon={icon} size={solid ? 22 : 20} />
    </button>
  );
}

/* Doorbell and camera ------------------------------------------------------------------------------------------- */

/** A picture's bytes as an address only this page holds, revoked when the picture goes. */
function usePictureUrl(bytes: Uint8Array | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!bytes) {
      setUrl(null);
      return;
    }
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    const made = URL.createObjectURL(new Blob([copy], { type: 'image/jpeg' }));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [bytes]);
  return url;
}

function CameraCard({
  title,
  ctx,
  place,
}: {
  title: string | null;
  ctx: DashCtx;
  place: HomeCamerasPlace | null;
}) {
  const { o } = ctx;
  const w = useMemo(() => dashMediaWords(o.locale), [o.locale]);
  const cw = useMemo(() => homeCamerasWords(o.locale), [o.locale]);
  const cams = useHomeCameras(place?.app ?? null, {
    version: place?.version,
    role: place?.role,
    route: place?.route,
    connected: place?.connected ?? false,
  });
  const snap = useHomeCameraSnapshot(place?.app ?? null, {
    box: place?.box ?? '',
    session: place?.session ?? null,
    rows: cams.rows,
  });
  const [chosen, setChosen] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const statusId = useId();
  const key = dashCameraPick(cams.rows ?? [], chosen);
  const row = cams.rows?.find((r) => homeCameraKey(r) === key) ?? null;
  const card = useMemo(
    () => (row ? dashCameraCardView(row, cams.access, cams.now, o) : null),
    [row, cams.access, cams.now, o],
  );
  const state = snap.state;
  const mine = card !== null && 'key' in state && state.key === card.key;
  const picture = mine && state.status === 'shown' ? state.picture : null;
  const url = usePictureUrl(picture?.bytes ?? null);
  const { close } = snap;
  // Another camera: the picture and the live note of the one before go.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the camera matters here
  useEffect(() => {
    close();
    setLive(false);
  }, [key]);

  const head = (side?: ReactNode) => ({ icon: Video, title: title ?? w.camera.title, kind: 'camera', side });
  if (cams.access.view === 'older')
    return (
      <Card {...head()}>
        <Quiet icon={CircleAlert} text={w.camera.older} />
      </Card>
    );
  if (cams.error)
    return (
      <Card {...head()}>
        <Quiet
          icon={WifiOff}
          alert
          text={homeAppErrorText(cams.error, o)}
          action={
            <button type="button" className={m.link} onClick={cams.readAgain}>
              {cw.readAgain}
            </button>
          }
        />
      </Card>
    );
  if (!card)
    return (
      <Card {...head()}>
        <Quiet
          icon={Video}
          text={cams.rows === null && place?.connected ? w.camera.reading : w.camera.none}
        />
      </Card>
    );

  const off = ctx.canSwitch === false;
  const taking = mine && state.status === 'taking';
  const time = picture ? homeCameraTime(picture.taken, o) : null;
  const problem = !mine
    ? null
    : state.status === 'refused'
      ? homeCameraSnapshotRefusalText(state.why, o)
      : state.status === 'spoiled'
        ? homeCameraSpoiledText(state.why, o)
        : state.status === 'cleared'
          ? homeCameraClearedText(state.why, o)
          : state.status === 'failed'
            ? homeAppErrorText(state.error, o)
            : null;
  const progress = taking
    ? state.count && state.count > 1
      ? fillWords(cw.snapshot.piece, { done: String(state.done), count: String(state.count) })
      : cw.snapshot.taking
    : '';
  const take = () => {
    if (!card.snapshot || off || snap.taking) return;
    setLive(false);
    void snap.take(card, card.snapshot);
  };
  const choices = (cams.rows ?? []).map((r) => ({ key: homeCameraKey(r), name: r.name }));
  const dot = card.status === 'live' ? m.dotOk : card.status === 'disconnected' ? m.dotBad : m.dotWarn;
  const liveButton = card.live ? (
    <button
      type="button"
      className={m.btn}
      aria-expanded={live}
      aria-controls={statusId}
      onClick={() => setLive((v) => !v)}
    >
      {w.camera.live}
    </button>
  ) : null;
  return (
    <Card
      {...head(
        <>
          <span className={cx(m.dot, dot)} aria-hidden="true" />
          <span>{card.statusText}</span>
        </>,
      )}
      title={
        choices.length > 1 ? (
          <span className={m.cameraChoice}>
            <span>{title ?? card.name}</span>
            <Icon icon={ChevronDown} size={15} />
            <Choose label={w.camera.choose} value={card.key} options={choices} onChange={setChosen} />
          </span>
        ) : (
          (title ?? card.name)
        )
      }
    >
      {picture && url ? (
        <figure className={m.frame} data-camera-picture="">
          <img
            className={m.picture}
            src={url}
            alt={fillWords(cw.snapshot.alt, { name: card.name, time: time ?? '' })}
            draggable={false}
            onContextMenu={(e) => e.preventDefault()}
            onCopy={(e) => e.preventDefault()}
          />
          <figcaption className={m.stamp}>{`${card.name} · ${time ?? ''}`}</figcaption>
        </figure>
      ) : (
        <div className={m.hidden} data-camera-hidden="">
          <div className={m.meta}>
            <Icon icon={LockKeyhole} size={16} />
            {w.camera.hidden}
          </div>
          {card.snapshot ? (
            <button
              type="button"
              className={m.btn}
              onClick={take}
              disabled={off || snap.taking}
              aria-label={fillWords(w.camera.viewOf, { name: card.name })}
            >
              <Icon icon={Camera} size={17} />
              {w.camera.view}
            </button>
          ) : card.whyText ? (
            <small className={m.small}>{card.whyText}</small>
          ) : null}
        </div>
      )}
      <p className={m.status} role="status" aria-atomic="true">
        {progress}
      </p>
      {problem ? <Quiet icon={CircleAlert} alert text={problem} /> : null}
      {picture ? (
        <small className={m.small}>
          {fillWords(w.camera.private, { minutes: String(Math.round(HOME_CAMERA_PICTURE_SHOW_MS / 60_000)) })}
        </small>
      ) : null}
      <div className={m.bottom}>
        <div className={m.item}>
          <Icon
            icon={card.event?.doorbell ? BellRing : Video}
            size={21}
            className={cx(m.headIcon, row?.active.length ? m.lit : undefined)}
          />
          <span className={m.grow}>
            <b>{card.event?.title ?? w.camera.noEvents}</b>
            <small className={m.small}>{card.event?.sub ?? w.camera.quiet}</small>
          </span>
          {picture ? (
            <>
              <button type="button" className={m.link} onClick={snap.close}>
                {w.camera.hide}
              </button>
              {liveButton}
            </>
          ) : !card.snapshot ? (
            liveButton
          ) : null}
        </div>
        <div id={statusId} role="status" aria-live="polite">
          {live && card.liveText ? <Quiet icon={Video} text={card.liveText} /> : null}
        </div>
      </div>
    </Card>
  );
}
