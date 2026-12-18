/** Human initials / photo avatar for React Native, kept apart from agent WebP art (`Avatars.tsx`). */
import { HUMAN_INITIALS_COLOR, initialsFontSize, normalizeInitials, toneFor } from '@whombat/avatars';
import { useState } from 'react';
import { Image, type ImageSourcePropType, View, type ViewStyle } from 'react-native';
import { Text } from '../theme/Text';

export interface HumanAvatarProps {
  initials: string;
  tone?: string;
  size: number;
  label?: string;
  /**
   * Their photo (contracts CT-265 `Person.avatarUrl`, as an `<Image>` source: `usePhotoSource`). Drawn round over the
   * initials, `cover`; the initials show while it loads and stay when it fails.
   */
  src?: ImageSourcePropType | null;
  style?: ViewStyle;
}

/** The key a photo source is remembered by (a new photo has a new URL, CT-265). */
function sourceKey(src: ImageSourcePropType): string {
  const first = Array.isArray(src) ? src[0] : src;
  return typeof first === 'object' && first && 'uri' in first ? String(first.uri) : String(first);
}

export function HumanAvatar({ initials, tone, size, label, src = null, style }: HumanAvatarProps) {
  const text = normalizeInitials(initials);
  const key = src ? sourceKey(src) : null;
  const [shown, setShown] = useState<{ key: string; ok: boolean } | null>(null);
  const loaded = key !== null && shown?.key === key && shown.ok;
  const failed = key !== null && shown?.key === key && !shown.ok;
  return (
    <View
      accessible={!!label}
      accessibilityRole={label ? 'image' : undefined}
      accessibilityLabel={label}
      importantForAccessibility={label ? 'yes' : 'no-hide-descendants'}
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: tone ?? toneFor(text),
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        },
        style,
      ]}
    >
      {loaded ? null : (
        <Text size={initialsFontSize(size)} weight={600} color={HUMAN_INITIALS_COLOR}>
          {text}
        </Text>
      )}
      {src && key && !failed ? (
        <Image
          source={src}
          resizeMode="cover"
          onLoad={() => setShown({ key, ok: true })}
          onError={() => setShown({ key, ok: false })}
          style={{ position: 'absolute', top: 0, left: 0, width: size, height: size, borderRadius: size / 2 }}
        />
      ) : null}
    </View>
  );
}
