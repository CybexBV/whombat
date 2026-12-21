/** The preview and the encoder use the same integer, 4:5 rectangle in oriented image pixels. */
export type PhotoSize = { width: number; height: number };
export type Frame = { zoom: number; x: number; y: number };
export const centred: Frame = { zoom: 1, x: 0.5, y: 0.5 };
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function cropRect(size: PhotoSize, frame: Frame) {
  const scale = Math.min(size.width / 4, size.height / 5);
  if (!Number.isFinite(scale) || scale < 1) throw new Error('portrait');
  const unit = Math.max(1, Math.floor(scale / clamp(frame.zoom, 1, 4)));
  const width = 4 * unit;
  const height = 5 * unit;
  return {
    width,
    height,
    originX: clamp(Math.round(size.width * frame.x - width / 2), 0, size.width - width),
    originY: clamp(Math.round(size.height * frame.y - height / 2), 0, size.height - height),
  };
}

/** Keep the pixel under the fingers in place while zooming. Coordinates are fractions of the frame. */
export function moveFrame(
  size: PhotoSize,
  frame: Frame,
  zoom: number,
  dx = 0,
  dy = 0,
  x = 0.5,
  y = 0.5,
): Frame {
  zoom = clamp(zoom, 1, 4);
  const old = cropRect(size, frame);
  const next = cropRect(size, { ...frame, zoom });
  const left = old.originX + old.width * x - next.width * (x + dx);
  const top = old.originY + old.height * y - next.height * (y + dy);
  return {
    zoom,
    x: (clamp(left, 0, size.width - next.width) + next.width / 2) / size.width,
    y: (clamp(top, 0, size.height - next.height) + next.height / 2) / size.height,
  };
}
