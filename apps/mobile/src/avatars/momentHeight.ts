/**
 * How tall Dusty stands in a quiet place (`DustyMoment`): as tall as the place wants on most phones, smaller on a short
 * screen, and left out on a very short one, so the words and the buttons keep their place. Pure, so it is tested
 * without React Native.
 */

/** Below this screen height he is drawn smaller, and below the second not at all. */
const SHORT_SCREEN = 700;
const TINY_SCREEN = 600;
const SHORT_HEIGHT = 110;

/** His height on a screen this tall (in points or dp), or null when the screen has no room for him. */
export function momentHeight(wanted: number, screenHeight: number): number | null {
  if (screenHeight < TINY_SCREEN) return null;
  if (screenHeight < SHORT_SCREEN) return Math.min(wanted, SHORT_HEIGHT);
  return wanted;
}
