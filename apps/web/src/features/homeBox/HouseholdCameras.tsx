/**
 * Cameras on Home on the web (Home API 2.31, `docs/contracts/home-cameras.md`): each camera's row with what goes on now
 * and its last event, and for a person whose own grant opens it, Snapshot and, from 2.41 on the home network, Live
 * view. The picture shows in the household sheet only once Home's pieces came in order with the size and SHA-256 it
 * named, from memory alone (a blob URL revoked as soon as the picture goes): never saved, dragged, copied or put in
 * history. It goes when the sheet closes, after two minutes, when the person's access ends, the session changes or
 * another Home box opens. Live view is the Home box's own frames in a sheet of its own (`HouseholdCameraLive.tsx`); a
 * stream's address is never opened. Everything words and decides comes from `@whombat/client/home-box-app`.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type CameraLiveQuality,
  type CameraSnapshotQuality,
  fillWords,
  type HomeApiVersion,
  type HomeAppApi,
  type HomeCameraRowView,
  type HomeRole,
  type HomeRoute,
  homeAppErrorText,
  homeCameraClearedText,
  homeCameraRowView,
  homeCameraSnapshotRefusalText,
  homeCameraSpoiledText,
  homeCameraStreamNotice,
  homeCamerasWords,
  homeCameraTime,
} from '@whombat/client/home-box-app';
import {
  type HomeCameraSnapshotState,
  useHomeCameraLive,
  useHomeCameraSnapshot,
  useHomeCameras,
} from '@whombat/client/home-box-app/react';
import { BellRing, Camera, Cctv, CircleAlert, RefreshCw, ShieldCheck, Video, WifiOff } from 'lucide-react';
import { type ReactNode, type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useHomeBoxHere } from '../homeBoxApp/context';
import { HomeAddMediaRow } from '../homeBoxApp/HomeConnectRows';
import { type HouseholdCameraLiveOpen, HouseholdCameraLiveSheet, usePageShown } from './HouseholdCameraLive';
import c from './HouseholdCameras.module.css';
import { Button, Card, MoreButton, Notice, Row, Sheet } from './householdParts';

/** Who asks, how and in which session: what every camera card needs of the open Home box. */
export interface HomeCamerasPlace {
  app: HomeAppApi | null;
  box: string;
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null;
  role: HomeRole | null;
  route: HomeRoute | null;
  connected: boolean;
  /** The open session's person, role and route; null while none is open. */
  session: string | null;
}

/** The open Home box as the camera cards read it; null on a Whombat's own Home. */
export function useHomeCamerasPlace(): HomeCamerasPlace | null {
  const here = useHomeBoxHere();
  const state = here?.state;
  const open = state?.phase === 'open' ? state : null;
  const session = open ? `${open.you.person}|${open.you.role}|${open.route}` : null;
  return useMemo(
    () =>
      here
        ? {
            app: here.app,
            box: here.box,
            version: open?.api ?? here.version,
            role: here.role,
            route: open?.route ?? null,
            connected: open !== null,
            session,
          }
        : null,
    [here, open, session],
  );
}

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

type Open = {
  key: string;
  source: string;
  camera: string;
  name: string;
  qualities: readonly CameraSnapshotQuality[];
};

/** Cameras on the open Home box's Home page, from 2.31. */
export function HouseholdCamerasHere({ o }: { o: HomeViewOptions }) {
  const place = useHomeCamerasPlace();
  return place ? <HouseholdCameras place={place} o={o} /> : null;
}

export function HouseholdCameras({ place, o }: { place: HomeCamerasPlace; o: HomeViewOptions }) {
  const w = useMemo(() => homeCamerasWords(o.locale), [o.locale]);
  const cams = useHomeCameras(place.app, {
    version: place.version,
    role: place.role,
    route: place.route,
    connected: place.connected,
  });
  const snap = useHomeCameraSnapshot(place.app, { box: place.box, session: place.session, rows: cams.rows });
  const pageShown = usePageShown();
  const { access } = cams;
  const live = useHomeCameraLive(place.app, {
    box: place.box,
    session: place.session,
    allowed: access.view === 'shown' && access.live,
    shown: pageShown,
    rows: cams.rows,
  });
  const [open, setOpen] = useState<Open | null>(null);
  const [quality, setQuality] = useState<CameraSnapshotQuality>('standard');
  const [liveOpen, setLiveOpen] = useState<HouseholdCameraLiveOpen | null>(null);
  const [liveQuality, setLiveQuality] = useState<CameraLiveQuality>('low');
  const opener = useRef<HTMLElement | null>(null);
  const views = useMemo(
    () => (cams.rows ?? []).map((row) => homeCameraRowView(row, access, cams.now, o)),
    [cams.rows, access, cams.now, o],
  );
  // Another Home box: its sheets close with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the box matters here
  useEffect(() => {
    setOpen(null);
    setLiveOpen(null);
  }, [place.box]);
  if (access.view === 'older') return null;
  if (cams.error)
    return (
      <Card title={w.title} data="cameras">
        <Notice
          icon={WifiOff}
          role="alert"
          data="cameras-failed"
          action={<Button onClick={cams.readAgain}>{w.readAgain}</Button>}
        >
          {homeAppErrorText(cams.error, o)}
        </Notice>
      </Card>
    );
  // Nothing to show until Home lists a camera: no card for a home without any, only the owner's way to add one.
  if (!views.length) return cams.rows && place.connected ? <HomeAddMediaRow what="cameras" /> : null;

  const take = (v: Open, q: CameraSnapshotQuality) => {
    setQuality(q);
    void snap.take(v, q);
  };
  const show = (v: HomeCameraRowView) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const q = v.snapshot.includes('standard') ? 'standard' : (v.snapshot[0] as CameraSnapshotQuality);
    const at: Open = { key: v.key, source: v.source, camera: v.camera, name: v.name, qualities: v.snapshot };
    setOpen(at);
    take(at, q);
  };
  const close = () => {
    snap.close();
    setOpen(null);
  };
  // Live view of one camera at a time, in its own sheet; the lighter quality first.
  const watch = (v: HomeCameraRowView) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    close();
    const q: CameraLiveQuality = v.live.includes('low') ? 'low' : (v.live[0] as CameraLiveQuality);
    const at: HouseholdCameraLiveOpen = {
      key: v.key,
      source: v.source,
      camera: v.camera,
      name: v.name,
      qualities: v.live,
    };
    setLiveOpen(at);
    setLiveQuality(q);
    live.watch(at, q);
  };
  const closeLive = () => {
    live.clear();
    setLiveOpen(null);
  };
  const liveRow = liveOpen ? views.find((v) => v.key === liveOpen.key) : undefined;
  const away = access.connected && views.some((v) => v.snapshotAway);
  const stream = homeCameraStreamNotice(views, access, o);
  return (
    <>
      <Card title={w.title} data="cameras" className={c.card}>
        {!access.connected ? (
          <Notice icon={WifiOff} role="status" data="cameras-offline">
            {w.offline}
          </Notice>
        ) : away ? (
          <Notice icon={ShieldCheck} data="cameras-route">
            {w.snapshot.route}
          </Notice>
        ) : null}
        {views.map((v) => (
          <Row
            key={v.key}
            icon={v.glyph === 'doorbell' ? BellRing : Cctv}
            tone={v.busy ? 'amber' : undefined}
            title={v.name}
            detail={v.detail}
            data={`camera:${v.key}`}
            end={rowEnd(
              v.live.length ? (
                <Button
                  icon={Video}
                  onClick={() => watch(v)}
                  label={fillWords(w.live.watchOf, { name: v.name })}
                  className={c.end}
                >
                  {w.live.watch}
                </Button>
              ) : null,
              v.snapshot.length ? (
                <Button
                  icon={Camera}
                  onClick={() => show(v)}
                  disabled={snap.taking}
                  label={fillWords(w.snapshot.takeOf, { name: v.name })}
                  className={c.end}
                >
                  {w.snapshot.take}
                </Button>
              ) : null,
            )}
          />
        ))}
        {stream ? (
          <Notice icon={Video} data="cameras-stream">
            {stream.text}
          </Notice>
        ) : null}
        {cams.hasMore ? (
          <MoreButton onClick={cams.more} disabled={cams.readingMore}>
            {w.more}
          </MoreButton>
        ) : null}
      </Card>
      <SnapshotSheet
        open={open}
        state={snap.state}
        quality={quality}
        onQuality={setQuality}
        onAgain={() => open && take(open, quality)}
        onClose={close}
        returnTo={opener}
        canTake={access.view === 'shown' && access.snapshot}
        o={o}
      />
      <HouseholdCameraLiveSheet
        open={liveOpen}
        state={live.state}
        quality={liveQuality}
        onQuality={(q) => {
          setLiveQuality(q);
          if (liveOpen && live.watching) live.watch(liveOpen, q);
        }}
        onWatch={() => liveOpen && live.watch(liveOpen, liveQuality)}
        onStop={live.stop}
        onClose={closeLive}
        canWatch={pageShown && !!liveRow?.live.includes(liveQuality)}
        returnTo={opener}
        o={o}
      />
    </>
  );
}

/** What ends a camera's row: Live view and Snapshot together, or the one there is. */
function rowEnd(watch: ReactNode, snapshot: ReactNode): ReactNode {
  if (!watch) return snapshot ?? undefined;
  return (
    <span className={c.ends} data-camera-row-ends="">
      {watch}
      {snapshot}
    </span>
  );
}

function SnapshotSheet({
  open,
  state,
  quality,
  onQuality,
  onAgain,
  onClose,
  returnTo,
  canTake,
  o,
}: {
  open: Open | null;
  state: HomeCameraSnapshotState;
  quality: CameraSnapshotQuality;
  onQuality: (q: CameraSnapshotQuality) => void;
  onAgain: () => void;
  onClose: () => void;
  returnTo: RefObject<HTMLElement | null>;
  canTake: boolean;
  o: HomeViewOptions;
}) {
  const w = useMemo(() => homeCamerasWords(o.locale), [o.locale]);
  const mine = open !== null && 'key' in state && state.key === open.key;
  const picture = mine && state.status === 'shown' ? state.picture : null;
  const url = usePictureUrl(picture?.bytes ?? null);
  const legend = useId();
  const time = picture ? homeCameraTime(picture.taken, o) : null;
  const status =
    mine && state.status === 'taking'
      ? state.count && state.count > 1
        ? fillWords(w.snapshot.piece, { done: String(state.done), count: String(state.count) })
        : w.snapshot.taking
      : time
        ? fillWords(w.snapshot.takenAt, { time })
        : '';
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
  return (
    <Sheet
      open={open !== null}
      onClose={onClose}
      title={open ? fillWords(w.snapshot.title, { name: open.name }) : ''}
      returnTo={returnTo}
      data="camera-snapshot"
      actions={
        <>
          <Button
            icon={RefreshCw}
            onClick={onAgain}
            disabled={!canTake || (mine && state.status === 'taking')}
          >
            {w.snapshot.again}
          </Button>
          <Button primary onClick={onClose}>
            {w.snapshot.close}
          </Button>
        </>
      }
    >
      <p className={c.status} role="status" aria-atomic="true" data-camera-status="">
        {status}
      </p>
      {picture && url ? (
        <figure className={c.frame} data-camera-picture="">
          <img
            className={c.picture}
            src={url}
            alt={fillWords(w.snapshot.alt, { name: open?.name ?? '', time: time ?? '' })}
            draggable={false}
            onContextMenu={(e) => e.preventDefault()}
            onCopy={(e) => e.preventDefault()}
          />
        </figure>
      ) : null}
      {problem ? (
        <Notice icon={CircleAlert} role="alert" data={`camera-${state.status}`}>
          {problem}
        </Notice>
      ) : null}
      {open && open.qualities.length > 1 ? (
        <fieldset className={c.qualities} aria-labelledby={legend}>
          <legend id={legend} className={c.legend}>
            {w.snapshot.quality}
          </legend>
          {open.qualities.map((q) => (
            <label key={q} className={c.option}>
              <input
                type="radio"
                name={`${legend}-quality`}
                checked={quality === q}
                onChange={() => onQuality(q)}
              />
              {w.snapshot[q]}
            </label>
          ))}
        </fieldset>
      ) : null}
      <p className={c.private}>{w.snapshot.private}</p>
    </Sheet>
  );
}
