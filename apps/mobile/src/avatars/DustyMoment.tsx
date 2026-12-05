/**
 * Dusty standing in one of the app's quiet places (painted-dusty.md): an empty list, a search that found nothing, a
 * problem, a rare first win. One per screen, never beside his own head, and decorative: the words beside him say what
 * the place is. He gets smaller on a short screen and steps aside on a very short one and while the keyboard is up, so
 * the words and the buttons keep their place.
 */
import type { AvatarLook } from '@whombat/avatars/looks';
import { useEffect, useState } from 'react';
import { Keyboard, Platform, useWindowDimensions, View } from 'react-native';
import { DustyFigure, type ShownFigure } from './DustyFigure';
import { momentHeight } from './momentHeight';

/** Room under him for his ground, before the place's own gap to the words. */
const UNDER = 8;

/** `momentHeight` for this phone's screen, following a turn or a fold. */
export function useMomentHeight(wanted: number): number | null {
  return momentHeight(wanted, useWindowDimensions().height);
}

/**
 * Whether the keyboard is up. While someone types (a search that found nothing, with the field still focused) he
 * would push the hint and the button under the keyboard.
 */
function useKeyboardUp(): boolean {
  const [up, setUp] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    // iOS says it before the keyboard moves, so he leaves with it; Android only once it is there.
    const ios = Platform.OS === 'ios';
    const shown = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', () => setUp(true));
    const hidden = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setUp(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return up;
}

/** `align`: centred in a centred place, at the start of one that reads from the left. */
export function DustyMoment({
  pose,
  height = 140,
  align = 'center',
  look,
}: {
  pose: ShownFigure;
  height?: number;
  align?: 'center' | 'start';
  /** Which character stands there. Default: the look of the Whombat on screen, else Dusty. */
  look?: AvatarLook | null;
}) {
  const size = useMomentHeight(height);
  const keyboardUp = useKeyboardUp();
  if (size === null || keyboardUp) return null;
  return (
    <View style={{ alignSelf: align === 'center' ? 'center' : 'flex-start', paddingBottom: UNDER }}>
      <DustyFigure pose={pose} height={size} look={look} />
    </View>
  );
}
