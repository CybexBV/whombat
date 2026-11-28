/**
 * Dusty standing, the whole of him (docs/decisions/painted-dusty.md): the picture an empty new chat shows. One pose per
 * time of day, so the page feels lived in without anything moving. Pure and self-contained, so the web, the phones and
 * their tests all read it.
 */

/** The poses, by time of day: a mug in the morning, paws in his pockets by day, a wave by lamplight, a yawn at night. */
export const FIGURE_POSES = ['morning', 'day', 'evening', 'night'] as const;
export type FigurePose = (typeof FIGURE_POSES)[number];

/**
 * Dusty in the app's quiet moments, each saying what the place is for: `resting` on a stool when nothing needs the
 * person, `searching` under a shading paw when a search found nothing, `planning` in his notebook before the first
 * automation, `toolbox` before the first server or connection, `crate` before the first file, `unplugged` when the app
 * can't reach the person's Whombat, `puzzled` when something went wrong, `cheering` for a rare first win, `welcome` on
 * the first screen.
 */
export const FIGURE_MOMENTS = [
  'resting',
  'searching',
  'planning',
  'toolbox',
  'crate',
  'unplugged',
  'puzzled',
  'cheering',
  'welcome',
] as const;
export type FigureMoment = (typeof FIGURE_MOMENTS)[number];

/** Every figure: the time-of-day poses and the moments. */
export const FIGURES = [...FIGURE_POSES, ...FIGURE_MOMENTS] as const;
export type FigureName = FigurePose | FigureMoment;

/** Every figure is 2:3 (its master is 1024 × 1536, his feet on one line near the bottom in every one). */
export const FIGURE_RATIO = 2 / 3;

/**
 * The pose for an hour of the device's own clock (0–23): morning from 5, day from 11, evening from 17, night from 22.
 * Anything that isn't an hour shows the day pose.
 */
export function figurePoseAt(hour: number): FigurePose {
  if (!Number.isFinite(hour)) return 'day';
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (h >= 5 && h < 11) return 'morning';
  if (h >= 11 && h < 17) return 'day';
  if (h >= 17 && h < 22) return 'evening';
  return 'night';
}
