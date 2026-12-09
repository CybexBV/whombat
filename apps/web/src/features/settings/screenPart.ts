import { useDesk, useDeskScreens } from '@whombat/client/desk/react';
import { useAppServices } from '../../app/providers';
import { screenTabShown } from '../desk/screenTab';
import { useDeskHere } from '../desk/useDeskHere';

/**
 * Whether this Whombat has Screens, and of which kind: where the box has a screen (or one paired), or the runtime
 * answers `desk.screens` (screens of widgets: a tablet can be one). While the screen is still being asked, an address
 * that opens it keeps it.
 */
export function useScreenPart(
  burrow: string,
  asked: boolean,
  /** False: ask nothing (a member, whose session has no screens). */
  enabled = true,
): { shown: boolean; screens: boolean } {
  const { desk: service } = useAppServices();
  const here = useDeskHere(burrow);
  const desk = useDesk(here.api, enabled);
  const screens = useDeskScreens(here.api, enabled);
  // No desk to ask is an answer; a desk not asked yet (the bootstrap still on its way) isn't.
  const known =
    service === null ||
    ((desk.isError || desk.data !== undefined) && (screens.isError || screens.data !== undefined));
  return {
    shown: screenTabShown(desk.data) || screens.data !== undefined || (asked && !known),
    screens: screens.data !== undefined,
  };
}
