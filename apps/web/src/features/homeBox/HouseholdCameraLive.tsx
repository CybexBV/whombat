/**
 * Live view of a camera on the web (Home API 2.40, `docs/contracts/home-cameras.md`): the Home box's own JPEG frames in
 * the household sheet, one camera at a time, from `useHomeCameraLive` (`@whombat/client/home-box-app`). Each checked
 * frame is drawn on a canvas from memory alone: no address of any kind, nothing to save, drag, copy or put in history,
 * and the last frame is wiped the moment the view stops. The view stops when the person stops it or closes the sheet,
 * the tab is hidden or left, the session changes, their access ends, or its time is up; it never opens again by itself.
 * Stop is the view's privacy control, so the sheet's buttons stay pinned in sight below what scrolls, at any text size.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type CameraLiveQuality,
  fillWords,
  homeAppErrorText,
  homeCameraLiveStopText,
  homeCameraLiveTime,
  homeCameraLiveUntil,
  homeCamerasWords,
} from '@whombat/client/home-box-app';
import type { HomeCameraLiveFrame, HomeCameraLiveState } from '@whombat/client/home-box-app/react';
import { CircleAlert, Square, Video } from 'lucide-react';
import { type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import c from './HouseholdCameras.module.css';
import { Button, Notice, Sheet } from './householdParts';

/** The camera a live sheet is open for, and the live-view qualities its row lists. */
export interface HouseholdCameraLiveOpen {
  key: string;
  source: string;
  camera: string;
  name: string;
  qualities: readonly CameraLiveQuality[];
}

/** Whether the page is in sight: a hidden or left tab stops live view at once. */
export function usePageShown(): boolean {
  const [shown, setShown] = useState(
    () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
  );
  useEffect(() => {
    const check = () => setShown(document.visibilityState !== 'hidden');
    const gone = () => setShown(false);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pagehide', gone);
    window.addEventListener('pageshow', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pagehide', gone);
      window.removeEventListener('pageshow', check);
    };
  }, []);
  return shown;
}

/**
 * Draws a checked frame on the canvas, from its bytes in memory, and wipes the canvas when the frame goes. A frame the
 * browser can't decode is left undrawn.
 */
function FrameCanvas({ frame, label }: { frame: HomeCameraLiveFrame; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const at = canvas.current;
    if (!at) return;
    let gone = false;
    const copy = new Uint8Array(frame.bytes.length);
    copy.set(frame.bytes);
    void createImageBitmap(new Blob([copy], { type: 'image/jpeg' })).then(
      (bitmap) => {
        if (gone) {
          bitmap.close();
          return;
        }
        at.width = bitmap.width;
        at.height = bitmap.height;
        at.getContext('2d')?.drawImage(bitmap, 0, 0);
        bitmap.close();
        at.dataset.cameraFrame = String(frame.number);
      },
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [frame]);
  // Leaving wipes what was drawn, so nothing of the last frame stays in the page.
  useEffect(
    () => () => {
      const at = canvas.current;
      if (!at) return;
      at.getContext('2d')?.clearRect(0, 0, at.width, at.height);
      at.width = 0;
      at.height = 0;
    },
    [],
  );
  return (
    <canvas
      ref={canvas}
      className={c.liveCanvas}
      role="img"
      aria-label={label}
      onContextMenu={(e) => e.preventDefault()}
      data-camera-live-canvas=""
    />
  );
}

export function HouseholdCameraLiveSheet({
  open,
  state,
  quality,
  onQuality,
  onWatch,
  onStop,
  onClose,
  canWatch,
  returnTo,
  o,
}: {
  open: HouseholdCameraLiveOpen | null;
  state: HomeCameraLiveState;
  quality: CameraLiveQuality;
  /** The person chose a quality: while watching, the view opens again in it. */
  onQuality: (q: CameraLiveQuality) => void;
  onWatch: () => void;
  onStop: () => void;
  onClose: () => void;
  /** Live view may open now for this camera in `quality`. */
  canWatch: boolean;
  returnTo: RefObject<HTMLElement | null>;
  o: HomeViewOptions;
}) {
  const w = useMemo(() => homeCamerasWords(o.locale), [o.locale]);
  const legend = useId();
  const mine = open !== null && state.status !== 'idle' && state.key === open.key;
  const watching = mine && (state.status === 'opening' || state.status === 'live');
  const live = mine && state.status === 'live' ? state : null;
  const frame = live?.frame ?? null;
  // Said politely when it changes: never each frame, which comes several times a second.
  const status = !mine
    ? ''
    : state.status === 'opening'
      ? w.live.opening
      : live
        ? frame
          ? fillWords(w.live.on, { time: homeCameraLiveUntil(live.until, o) })
          : w.live.waiting
        : '';
  const closed = mine && state.status === 'stopped' && state.why === 'closed';
  const problem =
    mine && state.status === 'stopped'
      ? state.why === 'lost' && state.error !== undefined
        ? `${homeCameraLiveStopText('lost', o)} ${homeAppErrorText(state.error, o)}`
        : homeCameraLiveStopText(state.why, o)
      : null;
  return (
    <Sheet
      open={open !== null}
      onClose={onClose}
      title={open ? fillWords(w.live.title, { name: open.name }) : ''}
      returnTo={returnTo}
      data="camera-live"
      actions={
        <>
          {watching ? (
            <Button icon={Square} onClick={onStop}>
              {w.live.stop}
            </Button>
          ) : (
            <Button icon={Video} onClick={onWatch} disabled={!canWatch}>
              {w.live.again}
            </Button>
          )}
          <Button primary onClick={onClose}>
            {w.live.close}
          </Button>
        </>
      }
    >
      {/* What scrolls: the sheet's buttons come right after it, pinned at its foot (HouseholdCameras.module.css). */}
      <div className={c.liveBody} data-camera-live-body="">
        <p className={c.status} role="status" aria-atomic="true" data-camera-live-status="">
          {status}
        </p>
        {watching ? (
          <figure className={c.live} data-camera-live="">
            <div className={c.liveFrame}>
              {frame && open ? (
                <FrameCanvas frame={frame} label={fillWords(w.live.alt, { name: open.name })} />
              ) : null}
            </div>
            {frame ? (
              <figcaption className={c.liveTime}>
                {fillWords(w.live.frameAt, { time: homeCameraLiveTime(frame.taken, o) })}
              </figcaption>
            ) : null}
          </figure>
        ) : null}
        {problem ? (
          <Notice
            icon={closed ? Square : CircleAlert}
            role={closed ? 'status' : 'alert'}
            tone={closed ? 'plain' : 'warn'}
            data="camera-live-stopped"
          >
            {problem}
          </Notice>
        ) : null}
        {open && open.qualities.length > 1 ? (
          <fieldset className={c.qualities} aria-labelledby={legend}>
            <legend id={legend} className={c.legend}>
              {w.live.quality}
            </legend>
            {open.qualities.map((q) => (
              <label key={q} className={c.option}>
                <input
                  type="radio"
                  name={`${legend}-quality`}
                  checked={quality === q}
                  onChange={() => onQuality(q)}
                />
                {w.live[q]}
              </label>
            ))}
          </fieldset>
        ) : null}
        <p className={c.private} data-camera-live-private="">
          {w.live.private}
        </p>
      </div>
    </Sheet>
  );
}
