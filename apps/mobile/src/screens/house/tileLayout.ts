/** The gap between For you tiles on the phone, as the reference's two-column grid has it. */
export const HOUSE_TILE_GAP = 10;

/** The narrowest a tile may be at the phone's own text size, two to a row; larger text needs it wider. */
const HOUSE_TILE_MIN = 140;

/** The House page's side padding, which the tile row sits inside. */
export const HOUSE_PAGE_GUTTER = 16;

/**
 * One For you tile's width: half the row less the gap, so tiles sit two to a row and an odd last tile keeps its
 * half instead of stretching across. With text so large that a name's longest word wouldn't fit half a row, one tile
 * to a row, so words wrap between them and never inside one. Before the row is measured it is taken as the page's
 * width less the page's padding, so the first frame already has the columns the measured row keeps.
 */
export function houseTileWidth(rowWidth: number, fontScale = 1, pageWidth = 0): number | `${number}%` {
  const row = rowWidth > 0 ? rowWidth : pageWidth - 2 * HOUSE_PAGE_GUTTER;
  if (row <= 0) return fontScale > 1 ? '100%' : '48%';
  const half = Math.floor((row - HOUSE_TILE_GAP) / 2);
  return half >= HOUSE_TILE_MIN * Math.max(1, fontScale) ? half : row;
}
