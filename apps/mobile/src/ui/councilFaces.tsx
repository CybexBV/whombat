/**
 * The council's faces, small: its painted elders' smiling heads (one per seat, `@whombat/avatars` `elderAt`) in
 * overlapping rounds, as the council's room seats them at its table. Beside “What the council decided”, a point's
 * council advice and T3 Code's line while the council reviews. Decoration only: the words beside them say it is the
 * council.
 */
import { elderAt } from '@whombat/avatars';
import { Image as PictureView } from 'expo-image';
import { View } from 'react-native';
import { ELDER_FACE_FILES } from '../avatars/elderFiles';
import { useTheme } from '../theme/theme';

export function CouncilFaces({
  size = 22,
  count = 3,
  overlap = 5,
  ring,
}: {
  size?: number;
  count?: number;
  /** How far each face sits over the one before it. */
  overlap?: number;
  /** The ring between the faces: the surface they sit on (the page's by default). */
  ring?: string;
}) {
  const theme = useTheme();
  return (
    <View
      style={{ flexDirection: 'row' }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {Array.from({ length: count }, (_, seat) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: the seats never reorder
          key={seat}
          style={{
            width: size + 4,
            height: size + 4,
            marginLeft: seat === 0 ? 0 : -overlap,
            borderRadius: (size + 4) / 2,
            borderWidth: 2,
            borderColor: ring ?? theme.colors.bg,
            backgroundColor: theme.colors.sf2,
            overflow: 'hidden',
          }}
        >
          <PictureView
            source={ELDER_FACE_FILES[elderAt(seat)]}
            style={{ width: size, height: size }}
            transition={0}
          />
        </View>
      ))}
    </View>
  );
}
