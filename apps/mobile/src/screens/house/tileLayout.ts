/** The gap between For you tiles on the phone, as the reference's two-column grid has it. */
export const HOUSE_TILE_GAP = 10;

/**
 * One For you tile's width: half the row less the gap, so tiles sit two to a row and an odd last tile keeps its
 * half instead of stretching across. Before the row is measured, a share close enough not to wrap.
 */
export function houseTileWidth(rowWidth: number): number | `${number}%` {
  if (rowWidth <= 0) return '48%';
  return Math.floor((rowWidth - HOUSE_TILE_GAP) / 2);
}
