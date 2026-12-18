/**
 * Optional product hook for assistant avatar art (`DustyFigure`, `WhombatAvatar`).
 * Whombat registers Dusty's art, daily paintings and alternate agent looks at startup (`boot/whombat.tsx`), while
 * Whombat Home (which has no assistant) leaves it unset so Home builds bundle no assistant WebP art.
 */
import type { AvatarCrop, AvatarLook, FaceState } from '@whombat/avatars';
import type { DailyFigure } from '@whombat/avatars/daily';
import type { FigureName } from '@whombat/avatars/figures';
import type { ImageSourcePropType } from 'react-native';

export interface AvatarArtResolver {
  figure(pose: FigureName | DailyFigure, look?: AvatarLook | null): ImageSourcePropType;
  avatar(state: FaceState, size: number, crop: AvatarCrop, look?: AvatarLook | null): ImageSourcePropType;
}

let custom: AvatarArtResolver | null = null;

export function registerAvatarArt(resolver: AvatarArtResolver): void {
  custom = resolver;
}

export function registeredAvatarArt(): AvatarArtResolver | null {
  return custom;
}
