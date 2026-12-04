import { formatHouseCause } from '@whombat/client/house';
import type { ProjectedHouseCapability } from '@whombat/core';

/**
 * The line under a light in the phone's room sheet: why it is on (“On since 18:42 · you”), or “Off”. Kept out of
 * the sheet's component so it can be tested without React Native.
 */
export function houseLightLine(
  cap: Pick<ProjectedHouseCapability, 'state'>,
  isOn: boolean,
  locale: string,
  meName?: string | undefined,
): string {
  return formatHouseCause(cap.state.cause, cap.state.lastChanged, isOn, locale, { meName });
}
