/**
 * Zooming into a picture in the full-screen viewer, on the web and on the phone: pinch, wheel, double tap and drag all
 * come down to “this point of the picture now sits under that point of the screen, at this scale”.
 *
 * Positions are in screen pixels from the centre of the stage (the area the picture shows in). The picture is drawn
 * fitted (scale 1) and centred, then moved by `x`, `y` and scaled by `scale` around its own centre. The picture never
 * gets smaller than fitted and never leaves a gap at an edge it could fill.
 *
 * The phone runs these on its UI thread during a gesture, so each one is a worklet; elsewhere the marker is a plain
 * string and does nothing.
 */

export interface ZoomView {
  scale: number;
  x: number;
  y: number;
}

export interface ZoomSize {
  width: number;
  height: number;
}

export interface ZoomPoint {
  x: number;
  y: number;
}

/** The picture fitted to the stage. */
export const ZOOM_FIT: ZoomView = { scale: 1, x: 0, y: 0 };
/** As far in as a picture goes, in times its fitted size. */
export const ZOOM_MAX = 6;
/** Where a double tap or double click goes from fitted. */
export const ZOOM_DOUBLE = 2.5;
/** One press of zoom in or out. */
export const ZOOM_STEP = 1.5;

/** The view kept within bounds: scale between fitted and `ZOOM_MAX`, the picture covering what it can of the stage. */
export function clampZoomView(view: ZoomView, picture: ZoomSize, stage: ZoomSize): ZoomView {
  'worklet';
  const scale = Math.min(ZOOM_MAX, Math.max(1, view.scale));
  if (scale === 1) return ZOOM_FIT;
  const roomX = Math.max(0, (picture.width * scale - stage.width) / 2);
  const roomY = Math.max(0, (picture.height * scale - stage.height) / 2);
  return {
    scale,
    x: Math.min(roomX, Math.max(-roomX, view.x)),
    y: Math.min(roomY, Math.max(-roomY, view.y)),
  };
}

/**
 * The view after a gesture that started at `start`: the point of the picture that was under `from` is under `to`, at
 * `scale`. A pinch passes the fingers' midpoint then and now; a drag keeps the scale; a wheel or button passes the same
 * point twice.
 */
export function zoomAround(
  start: ZoomView,
  scale: number,
  from: ZoomPoint,
  to: ZoomPoint,
  picture: ZoomSize,
  stage: ZoomSize,
): ZoomView {
  'worklet';
  const next = Math.min(ZOOM_MAX, Math.max(1, scale));
  const ratio = next / start.scale;
  return clampZoomView(
    { scale: next, x: to.x - (from.x - start.x) * ratio, y: to.y - (from.y - start.y) * ratio },
    picture,
    stage,
  );
}

/** A double tap or double click: back to fitted when zoomed in, else in on that point. */
export function toggleZoom(view: ZoomView, at: ZoomPoint, picture: ZoomSize, stage: ZoomSize): ZoomView {
  'worklet';
  if (view.scale > 1.01) return ZOOM_FIT;
  return zoomAround(view, ZOOM_DOUBLE, at, at, picture, stage);
}

/** Whether the picture is zoomed in (a drag then moves it rather than doing what it would do on the page). */
export function isZoomed(view: ZoomView): boolean {
  'worklet';
  return view.scale > 1.01;
}
