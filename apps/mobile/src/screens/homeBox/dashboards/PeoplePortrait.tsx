/** A person's face and the icon that goes with where they are. */
import { HUMAN_INITIALS_COLOR, initialsFor, toneFor } from '@whombat/avatars';
import {
  type DashPeopleRow,
  firstName,
  type PeopleCardStatus,
  type peopleMobileWords,
} from '@whombat/client/home-box-app';
import { Image } from 'expo-image';
import Briefcase from 'lucide-react-native/icons/briefcase-business';
import GraduationCap from 'lucide-react-native/icons/graduation-cap';
import Heart from 'lucide-react-native/icons/heart';
import Navigation from 'lucide-react-native/icons/navigation';
import ShoppingBag from 'lucide-react-native/icons/shopping-bag';
import { useState } from 'react';
import { type DimensionValue, StyleSheet, View } from 'react-native';
import { Text } from '../../../theme/Text';
import { CircleHelp, Dumbbell, House, type LucideIcon, MapPin } from '../../../ui/icons';

export const placeIcons = {
  home: House,
  office: Briefcase,
  school: GraduationCap,
  gym: Dumbbell,
  shop: ShoppingBag,
  heart: Heart,
  pin: MapPin,
};
export const statusIcons: Record<PeopleCardStatus['icon'], LucideIcon> = {
  ...placeIcons,
  away: Navigation,
  unknown: CircleHelp,
};
export type MobileWords = ReturnType<typeof peopleMobileWords>;

/** A photo that can't be drawn counts as none. */
export function usePhoto(photo: string | undefined) {
  const [broken, setBroken] = useState<string | null>(null);
  return { photo: photo && photo !== broken ? photo : null, onError: () => setBroken(photo ?? null) };
}

/** Fills the space it is given: the photo, or the person's own tone with their initial. */
export function Face({
  person,
  photo,
  initial,
  raise = 0,
}: {
  person: Pick<DashPeopleRow, 'person' | 'name'>;
  photo: ReturnType<typeof usePhoto>;
  /** The size of the initial. */
  initial: number;
  /** Keeps the initial clear of words at the bottom. */
  raise?: DimensionValue;
}) {
  if (photo.photo)
    return (
      <Image
        source={{ uri: photo.photo }}
        accessible={false}
        contentFit="cover"
        contentPosition={{ top: '25%', left: '50%' }}
        cachePolicy="none"
        style={StyleSheet.absoluteFill}
        onError={photo.onError}
      />
    );
  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        {
          alignItems: 'center',
          justifyContent: 'center',
          paddingBottom: raise,
          backgroundColor: toneFor(person.person),
        },
      ]}
    >
      <Text
        size={initial}
        weight={600}
        tracking={-0.04}
        color={HUMAN_INITIALS_COLOR}
        maxFontSizeMultiplier={1}
      >
        {initialsFor(firstName(person.name))}
      </Text>
    </View>
  );
}

export function SquareFace({
  person,
  size,
  radius,
  dim = false,
}: {
  person: Pick<DashPeopleRow, 'person' | 'name' | 'photo'>;
  size: number;
  radius: number;
  /** Nothing recent is known, or they aren't on the card. */
  dim?: boolean;
}) {
  const photo = usePhoto(person.photo);
  return (
    <View
      style={{ width: size, height: size, borderRadius: radius, overflow: 'hidden', opacity: dim ? 0.55 : 1 }}
    >
      <Face person={person} photo={photo} initial={Math.round(size * 0.4)} />
    </View>
  );
}
