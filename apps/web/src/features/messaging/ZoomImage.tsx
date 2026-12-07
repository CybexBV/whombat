/**
 * A picture in the lightbox that zooms: the wheel or a trackpad pinch zooms on the pointer, two fingers pinch on a
 * touch screen, a double click or double tap zooms in on that point (and back out), and a drag moves the picture
 * while zoomed in. Zoom in and Zoom out sit over the picture's corner for the mouse and keyboard. The math is
 * `@whombat/client`'s, which the phone's viewer shares.
 */
import {
  isZoomed,
  toggleZoom,
  ZOOM_FIT,
  ZOOM_MAX,
  ZOOM_STEP,
  type ZoomPoint,
  type ZoomView,
  zoomAround,
} from '@whombat/client';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { liveT } from '../../i18n/live';
import styles from './MessageAttachments.module.css';

/** Two taps this close in time and place are a double tap. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;
/** A press that moves less than this is a tap, not a drag. */
const TAP_SLOP_PX = 6;

interface Gesture {
  start: ZoomView;
  from: ZoomPoint;
  /** The fingers' distance when a pinch started; 0 for a one-pointer drag. */
  distance: number;
  moved: boolean;
}

export function ZoomImage({ src, alt }: { src: string | null; alt: string }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [view, setView] = useState<ZoomView>(ZOOM_FIT);
  // A step (button, double click, wheel notch) glides; a finger or a drag follows at once.
  const [glide, setGlide] = useState(false);
  const [dragging, setDragging] = useState(false);
  const viewRef = useRef(view);
  viewRef.current = view;
  const pointers = useRef(new Map<number, ZoomPoint>());
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef<{ at: number; point: ZoomPoint } | null>(null);
  // A touch screen also sends a double click after a double tap, which the tap has handled already.
  const lastPointer = useRef('mouse');

  // Another picture starts fitted.
  // biome-ignore lint/correctness/useExhaustiveDependencies: resets when the picture changes
  useEffect(() => setView(ZOOM_FIT), [src]);

  const sizes = () => {
    const stage = stageRef.current;
    const image = imageRef.current;
    if (!stage || !image) return null;
    // The image's layout size is its fitted size: the transform doesn't change it.
    return {
      stage: { width: stage.clientWidth, height: stage.clientHeight },
      picture: { width: image.offsetWidth, height: image.offsetHeight },
    };
  };

  /** A screen position as a point from the stage's centre. */
  const pointOf = (clientX: number, clientY: number): ZoomPoint => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
  };

  const zoomTo = (scale: number, at: ZoomPoint, smooth: boolean) => {
    const s = sizes();
    if (!s) return;
    setGlide(smooth);
    setView(zoomAround(viewRef.current, scale, at, at, s.picture, s.stage));
  };

  const toggleAt = (at: ZoomPoint) => {
    const s = sizes();
    if (!s) return;
    setGlide(true);
    setView(toggleZoom(viewRef.current, at, s.picture, s.stage));
  };

  // The wheel needs a listener that may cancel the page's scroll (React's is passive). A trackpad pinch arrives as a
  // wheel with Ctrl held, in finer steps.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const lines = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1;
      const delta = event.deltaY * lines * (event.ctrlKey ? 0.01 : 0.002);
      const rect = stage.getBoundingClientRect();
      const at = {
        x: event.clientX - rect.left - rect.width / 2,
        y: event.clientY - rect.top - rect.height / 2,
      };
      const image = imageRef.current;
      if (!image) return;
      setGlide(false);
      setView((current) =>
        zoomAround(
          current,
          current.scale * Math.exp(-delta),
          at,
          at,
          { width: image.offsetWidth, height: image.offsetHeight },
          { width: stage.clientWidth, height: stage.clientHeight },
        ),
      );
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, []);

  /** Starts (or restarts, when a finger comes or goes) the gesture from the view as it is now. */
  const begin = () => {
    const points = [...pointers.current.values()];
    const [a, b] = points;
    if (!a) {
      gesture.current = null;
      return;
    }
    const moved = gesture.current?.moved ?? false;
    gesture.current = b
      ? { start: viewRef.current, from: midpoint(a, b), distance: Math.hypot(a.x - b.x, a.y - b.y), moved }
      : { start: viewRef.current, from: a, distance: 0, moved };
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if ((event.target as HTMLElement).closest('button')) return;
    lastPointer.current = event.pointerType;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, pointOf(event.clientX, event.clientY));
    if (pointers.current.size === 1) gesture.current = null;
    begin();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, pointOf(event.clientX, event.clientY));
    const g = gesture.current;
    const s = sizes();
    if (!g || !s) return;
    const [a, b] = [...pointers.current.values()];
    if (!a) return;
    const to = b ? midpoint(a, b) : a;
    if (!g.moved && Math.hypot(to.x - g.from.x, to.y - g.from.y) < TAP_SLOP_PX && !b) return;
    g.moved = true;
    // One pointer on a fitted picture does nothing (no picture to move).
    if (!b && !isZoomed(g.start)) return;
    const scale =
      b && g.distance > 0 ? (g.start.scale * Math.hypot(a.x - b.x, a.y - b.y)) / g.distance : g.start.scale;
    setGlide(false);
    setDragging(true);
    setView(zoomAround(g.start, scale, g.from, to, s.picture, s.stage));
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    const point = pointOf(event.clientX, event.clientY);
    const wasTap = pointers.current.size === 1 && !gesture.current?.moved;
    pointers.current.delete(event.pointerId);
    if (pointers.current.size === 0) setDragging(false);
    begin();
    // A mouse has its own double click; a finger or a pen gets its double tap here.
    if (event.type !== 'pointerup' || event.pointerType === 'mouse' || !wasTap) return;
    const last = lastTap.current;
    if (
      last &&
      event.timeStamp - last.at < DOUBLE_TAP_MS &&
      Math.hypot(point.x - last.point.x, point.y - last.point.y) < DOUBLE_TAP_PX
    ) {
      lastTap.current = null;
      toggleAt(point);
    } else {
      lastTap.current = { at: event.timeStamp, point };
    }
  };

  const zoomed = isZoomed(view);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: pinch and drag on the picture; the buttons zoom for the keyboard
    <div
      ref={stageRef}
      className={cx(styles.zoomStage, zoomed && styles.zoomed, dragging && styles.dragging)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={(event) => {
        if (lastPointer.current !== 'mouse' || (event.target as HTMLElement).closest('button')) return;
        toggleAt(pointOf(event.clientX, event.clientY));
      }}
    >
      <img
        ref={imageRef}
        className={cx(styles.full, glide && styles.glide)}
        src={src ?? undefined}
        alt={alt}
        draggable={false}
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
      />
      <div className={styles.zoomControls}>
        <button
          type="button"
          className={styles.zoomButton}
          aria-label={liveT('messages.zoomOut')}
          title={liveT('messages.zoomOut')}
          disabled={!zoomed}
          onClick={() => zoomTo(view.scale / ZOOM_STEP, { x: 0, y: 0 }, true)}
        >
          <ZoomOut size={16} strokeWidth={1.75} aria-hidden />
        </button>
        <button
          type="button"
          className={styles.zoomButton}
          aria-label={liveT('messages.zoomIn')}
          title={liveT('messages.zoomIn')}
          disabled={view.scale >= ZOOM_MAX}
          onClick={() => zoomTo(view.scale * ZOOM_STEP, { x: 0, y: 0 }, true)}
        >
          <ZoomIn size={16} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
    </div>
  );
}

function midpoint(a: ZoomPoint, b: ZoomPoint): ZoomPoint {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
