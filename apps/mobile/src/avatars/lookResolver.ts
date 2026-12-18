/**
 * Optional product hook for avatar art (`DustyFigure`, `WhombatAvatar`).
 * Whombat registers its daily paintings and alternate agent looks at startup (`boot/whombat.tsx`), while Whombat Home
 * falls back directly to Dusty's figures and bust art without bundling Whombat-only art assets.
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
