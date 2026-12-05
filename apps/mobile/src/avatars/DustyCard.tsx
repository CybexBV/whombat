/**
 * Dusty's card (painted-dusty.md): a painted picture of Dusty, or the friend the Whombat's agent looks like, looking
 * after that kind of thing, at 36:17, the full width up to 520; `small` (up to 280) on a chat card or an Inbox item
 * about that thing. The `screen` card draws the service's own mark on its blank screen. Decorative, so screen readers
 * skip it: the words beside it say what it is.
 */
import { CARD_RATIO, cardScreenBox, type DustyCardId } from '@whombat/avatars/cards';
import { useAgentLook } from '@whombat/avatars/look-context';
import type { AvatarLook } from '@whombat/avatars/looks';
import type { ThingCard } from '@whombat/client';
import { Image as PictureView } from 'expo-image';
import { memo, useState } from 'react';
import { View } from 'react-native';
import { useTheme } from '../theme/theme';
import { BrandMark } from '../ui/BrandMark';
import { cardFileFor } from './cardFiles';

/** The client's choice is one of the avatars' cards (a compile-time check that the two lists agree). */
const asCard = (card: ThingCard['card']): DustyCardId => card;

/** On a tablet or an unfolded phone the card stops growing here, so it doesn't push the page down. */
export const CARD_MAX_WIDTH = 520;
/** On a chat card or an Inbox item: small enough that the words stay the news. */
export const CARD_SMALL_WIDTH = 280;

export const DustyCard = memo(function DustyCard({
  card,
  small = false,
  look,
}: {
  card: ThingCard | null;
  small?: boolean;
  /** Which character is on it. Default: the look of the Whombat on screen, else Dusty. */
  look?: AvatarLook | null;
}) {
  const theme = useTheme();
  const around = useAgentLook();
  const [width, setWidth] = useState(0);
  if (!card) return null;
  const id = asCard(card.card);
  const box = card.card === 'screen' && width > 0 ? cardScreenBox(width) : null;
  return (
    <View
      testID={`dusty-card-${id}`}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={{
        width: '100%',
        maxWidth: small ? CARD_SMALL_WIDTH : CARD_MAX_WIDTH,
        aspectRatio: CARD_RATIO,
        borderRadius: theme.radii.card,
        overflow: 'hidden',
        // The picture's own dark ground while it loads.
        backgroundColor: theme.colors.sf2,
      }}
    >
      <PictureView
        source={cardFileFor(id, look ?? around)}
        style={{ width: '100%', height: '100%' }}
        contentFit="cover"
        accessible={false}
      />
      {box && card.card === 'screen' ? (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: box.left,
            top: box.top,
            width: box.width,
            height: box.height,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {/* The screen is lit in both themes: marks drawn in the text colour stay dark. */}
          <BrandMark mark={card.mark} size={box.mark} color={theme.colors.avatarInk} />
        </View>
      ) : null}
    </View>
  );
});
