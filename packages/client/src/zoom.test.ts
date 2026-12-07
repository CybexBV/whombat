import { describe, expect, it } from 'vitest';
import { clampZoomView, toggleZoom, ZOOM_DOUBLE, ZOOM_FIT, ZOOM_MAX, zoomAround } from './zoom';

const picture = { width: 400, height: 300 };
const stage = { width: 600, height: 300 };

describe('zoom', () => {
  it('keeps the point under the cursor where it was', () => {
    const at = { x: 100, y: 50 };
    const view = zoomAround(ZOOM_FIT, 2, at, at, picture, stage);
    expect(view).toEqual({ scale: 2, x: -100, y: -50 });
    // The picture's point under the cursor: (at - offset) / scale, the same as before at scale 1.
    expect((at.x - view.x) / view.scale).toBe(at.x);
  });

  it('never goes below fitted or above the maximum', () => {
    expect(
      zoomAround({ scale: 2, x: 50, y: 20 }, 0.5, { x: 0, y: 0 }, { x: 0, y: 0 }, picture, stage),
    ).toEqual(ZOOM_FIT);
    expect(zoomAround(ZOOM_FIT, 100, { x: 0, y: 0 }, { x: 0, y: 0 }, picture, stage).scale).toBe(ZOOM_MAX);
  });

  it('keeps the picture covering the stage while dragging', () => {
    // At 2x the picture is 800×600 in a 600×300 stage: 100 px of room sideways, 150 up and down.
    const start = { scale: 2, x: 0, y: 0 };
    expect(zoomAround(start, 2, { x: 0, y: 0 }, { x: 500, y: -500 }, picture, stage)).toEqual({
      scale: 2,
      x: 100,
      y: -150,
    });
    expect(clampZoomView({ scale: 1.2, x: 40, y: 0 }, picture, stage)).toEqual({ scale: 1.2, x: 0, y: 0 });
  });

  it('follows the fingers of a pinch that also moves', () => {
    const view = zoomAround(ZOOM_FIT, 2, { x: 0, y: 0 }, { x: 30, y: 20 }, picture, stage);
    expect(view).toEqual({ scale: 2, x: 30, y: 20 });
  });

  it('double tap zooms in on the point, and out again', () => {
    const at = { x: 40, y: 20 };
    const zoomed = toggleZoom(ZOOM_FIT, at, picture, stage);
    expect(zoomed.scale).toBe(ZOOM_DOUBLE);
    expect((at.x - zoomed.x) / zoomed.scale).toBeCloseTo(at.x);
    expect(toggleZoom(zoomed, at, picture, stage)).toEqual(ZOOM_FIT);
  });
});
