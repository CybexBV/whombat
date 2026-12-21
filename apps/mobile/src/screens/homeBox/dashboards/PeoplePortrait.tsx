import { initialsFor, toneFor } from '@whombat/avatars';
import type { DashPeopleRow, peopleMobileWords } from '@whombat/client/home-box-app';
import { brandColors, homeDusk } from '@whombat/tokens';
import { Image } from 'expo-image';
import Briefcase from 'lucide-react-native/icons/briefcase-business';
import GraduationCap from 'lucide-react-native/icons/graduation-cap';
import Heart from 'lucide-react-native/icons/heart';
import Navigation from 'lucide-react-native/icons/navigation';
import ShoppingBag from 'lucide-react-native/icons/shopping-bag';
import { useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { HumanAvatar } from '../../../avatars/HumanAvatar';
import { Text } from '../../../theme/Text';
import { CircleHelp, Dumbbell, House, LockKeyhole, MapPin } from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';
import type { DashCtx } from './sections';

export const placeIcons = {
  home: House,
  office: Briefcase,
  school: GraduationCap,
  gym: Dumbbell,
  shop: ShoppingBag,
  heart: Heart,
  pin: MapPin,
};
export type MobileWords = ReturnType<typeof peopleMobileWords>;

export function portraitStatus(
  row: DashPeopleRow,
  w: DashCtx['w']['people'],
  m: MobileWords,
  sharing: boolean,
) {
  if (row.you && !sharing) return { icon: LockKeyhole, label: m.stopped };
  if (row.place)
    return { icon: placeIcons[row.place.icon], label: row.place.id === 'home' ? w.home : row.place.name };
  if (row.location?.place) return { icon: MapPin, label: row.location.place };
  return {
    icon: row.state === 'unknown' ? CircleHelp : row.state === 'home' ? House : Navigation,
    label: w[row.state],
  };
}

export function Portrait({
  row,
  w,
  m,
  sharing,
  onPress,
  accessibilityLabel,
}: {
  row: DashPeopleRow;
  w: DashCtx['w']['people'];
  m: MobileWords;
  sharing: boolean;
  onPress: () => void;
  accessibilityLabel: string;
}) {
  const { width, fontScale } = useWindowDimensions();
  const [broken, setBroken] = useState(false);
  const { icon: Glyph, label } = portraitStatus(row, w, m, sharing);
  const name = row.name.trim().split(/\s+/)[0] || row.name;
  const height = Math.max(145, Math.min(200, width * 0.44), 125 * Math.min(fontScale, 1.6));
  return (
    <Touchable
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      ringRadius={15}
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: height,
        borderRadius: 15,
        backgroundColor: brandColors.cocoa,
        overflow: 'hidden',
        justifyContent: 'flex-end',
        padding: 11,
      }}
    >
      {row.photo && !broken ? (
        <Image
          source={{ uri: row.photo }}
          accessible={false}
          contentFit="cover"
          contentPosition={{ top: '30%', left: '50%' }}
          cachePolicy="none"
          style={StyleSheet.absoluteFill}
          onError={() => setBroken(true)}
        />
      ) : (
        <View
          style={[
            StyleSheet.absoluteFill,
            { alignItems: 'center', justifyContent: 'center', paddingBottom: 48 },
          ]}
        >
          <HumanAvatar
            size={Math.round(height * 0.48)}
            initials={initialsFor(row.name)}
            tone={toneFor(row.person)}
          />
        </View>
      )}
      <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" pointerEvents="none">
        <Defs>
          <LinearGradient id="portrait" x1="0" x2="0" y1="0" y2="1">
            <Stop offset="0" stopColor={brandColors.night} stopOpacity={0} />
            <Stop offset="0.43" stopColor={brandColors.night} stopOpacity={0.04} />
            <Stop offset="0.79" stopColor={brandColors.night} stopOpacity={0.83} />
            <Stop offset="1" stopColor={brandColors.night} stopOpacity={0.98} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#portrait)" />
      </Svg>
      <View
        style={[StyleSheet.absoluteFill, { borderWidth: 1, borderRadius: 15, borderColor: homeDusk.edge }]}
      />
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4 }}>
        <Text
          size={19}
          color={homeDusk.ink}
          tracking={-0.025}
          weight={600}
          style={{ flexShrink: 1 }}
          numberOfLines={1}
        >
          {name}
        </Text>
        {row.you ? (
          <Text color={homeDusk.ink} size={12} weight={500}>
            · {w.you}
          </Text>
        ) : null}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 5 }}>
        <Glyph color={homeDusk.offInk} size={15} />
        <Text size={14} color={homeDusk.offInk} weight={500} style={{ flexShrink: 1 }} numberOfLines={2}>
          {label}
        </Text>
      </View>
    </Touchable>
  );
}
