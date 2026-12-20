import { describe, expect, it } from 'vitest';
import {
  chatPageShape,
  dividerAt,
  listWidthFor,
  PAGE_MIN_WIDTH,
  type ShapeInput,
  screenShape,
  shareOf,
} from '../data/screenShape';

function layout(width: number, extra: Partial<ShapeInput> = {}) {
  const shape = screenShape({
    width,
    height: 768,
    insets: { top: 24, right: 0, bottom: 20, left: 0 },
    barSide: null,
    folds: [],
    occlusions: [],
    ...extra,
  });
  const pages = chatPageShape(shape);
  const sidebar = pages.content.left - shape.content.left;
  const available = pages.content.right - pages.content.left;
  return { shape, pages, sidebar, available };
}

describe('channel navigation beside the conversation list', () => {
  it('uses the drawer on a phone and on two pages that need the whole width', () => {
    for (const width of [390, 466, 840, 851, 900]) {
      const { shape, pages, sidebar } = layout(width);
      expect(sidebar).toBe(0);
      expect(pages).toBe(shape);
    }
    const inset = layout(950, { insets: { top: 0, right: 40, bottom: 0, left: 0 } });
    expect(inset.sidebar).toBe(0);
  });

  it('can fit a sidebar next to a single list after the app rail', () => {
    for (const width of [600, 669, 800, 839]) {
      const { shape, pages, sidebar, available } = layout(width);
      expect(shape.barWidth).toBe(72);
      expect(pages.pages).toBe(1);
      expect(sidebar).toBeGreaterThanOrEqual(208);
      expect(pages.listWidth).toBe(available);
      expect(available).toBeGreaterThanOrEqual(PAGE_MIN_WIDTH);
    }
  });

  it.each([950, 960, 1024, 1366])('fits both pages after the rail and sidebar at %i points', (width) => {
    const { shape, pages, sidebar, available } = layout(width);
    expect(pages.pages).toBe(2);
    expect(sidebar).toBeGreaterThanOrEqual(208);
    expect(sidebar + available + shape.barWidth).toBe(width);
    for (const share of [null, 0.1, 0.45, 0.8]) {
      const list = listWidthFor(pages, share);
      expect(list).toBeGreaterThanOrEqual(PAGE_MIN_WIDTH);
      expect(available - list).toBeGreaterThanOrEqual(PAGE_MIN_WIDTH);
    }
    const left = dividerAt(pages, 0);
    const right = dividerAt(pages, width);
    expect(right).toBeGreaterThan(left);
    expect(listWidthFor(pages, shareOf(pages, right))).toBeCloseTo(right, 0);
  });

  it('keeps the Duo clock clear and cannot snap the divider through the list minimum', () => {
    const { pages, sidebar, available } = layout(951, {
      height: 669,
      barSide: 'right',
      insets: { top: 0, right: 84, bottom: 34, left: 0 },
      folds: [{ x: 475.5, y: 0, width: 0, height: 669 }],
    });
    expect(pages.content.right).toBe(867);
    expect(sidebar).toBeGreaterThanOrEqual(208);
    expect(pages.fold).toBeNull();
    expect(dividerAt(pages, 475.5 - sidebar)).toBe(PAGE_MIN_WIDTH);
    expect(available - listWidthFor(pages, null)).toBeGreaterThanOrEqual(PAGE_MIN_WIDTH);
  });

  it('snaps to a usable hinge in window coordinates, including after a saved split', () => {
    const tight = layout(1200, { folds: [{ x: 600, width: 0, y: 0, height: 768 }] });
    expect(tight.sidebar).toBe(208);
    expect(tight.pages.content.left + tight.pages.listWidth).toBe(600);
    const { pages } = layout(1440, { folds: [{ x: 700, width: 40, y: 0, height: 768 }] });
    const snapped = dividerAt(pages, 710 - pages.content.left);
    expect(pages.content.left + snapped).toBe(720);
    expect(listWidthFor(pages, shareOf(pages, snapped))).toBe(snapped);
  });
});
