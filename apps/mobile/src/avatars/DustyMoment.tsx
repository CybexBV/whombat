/**
 * Dusty standing in one of the app's quiet places (painted-dusty.md): an empty list, a search that found nothing, a
 * problem, a rare first win. One per screen, never beside his own head, and decorative: the words beside him say what
 * the place is. He gets smaller on a short screen and steps aside on a very short one, so the words and the buttons
 * keep their place.
 */
import type { FigureName } from '@whombat/avatars/figures';
import { useWindowDimensions, View } from 'react-native';
import { DustyFigure } from './DustyFigure';
import { momentHeight } from './momentHeight';

/** Room under him for his ground, before the place's own gap to the words. */
const UNDER = 8;

/** `momentHeight` for this phone's screen, following a turn or a fold. */
export function useMomentHeight(wanted: number): number | null {
  return momentHeight(wanted, useWindowDimensions().height);
}

/** `align`: centred in a centred place, at the start of one that reads from the left. */
export function DustyMoment({
  pose,
  height = 140,
  align = 'center',
}: {
  pose: FigureName;
  height?: number;
  align?: 'center' | 'start';
}) {
  const size = useMomentHeight(height);
  if (size === null) return null;
  return (
    <View style={{ alignSelf: align === 'center' ? 'center' : 'flex-start', paddingBottom: UNDER }}>
      <DustyFigure pose={pose} height={size} />
    </View>
  );
}
