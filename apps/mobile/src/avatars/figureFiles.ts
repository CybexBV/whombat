/**
 * Dusty standing, as the phone bundles him (painted-dusty.md). Metro reads `@3x` as a scale and bundles each figure's 2×
 * and 3× files together, so a phone shows the one for its screen. Metro needs each `require` literal.
 */
import type { FigureName } from '@whombat/avatars/figures';
import { type AvatarLook, friendOf } from '@whombat/avatars/looks';
import type { ImageSourcePropType } from 'react-native';
import { LOOK_FIGURE_FILES } from './lookFiles';

export const FIGURE_FILES: Record<FigureName, ImageSourcePropType> = {
  morning: require('@whombat/avatars/art/figures/morning@3x.webp') as ImageSourcePropType,
  day: require('@whombat/avatars/art/figures/day@3x.webp') as ImageSourcePropType,
  evening: require('@whombat/avatars/art/figures/evening@3x.webp') as ImageSourcePropType,
  night: require('@whombat/avatars/art/figures/night@3x.webp') as ImageSourcePropType,
  resting: require('@whombat/avatars/art/figures/resting@3x.webp') as ImageSourcePropType,
  searching: require('@whombat/avatars/art/figures/searching@3x.webp') as ImageSourcePropType,
  planning: require('@whombat/avatars/art/figures/planning@3x.webp') as ImageSourcePropType,
  toolbox: require('@whombat/avatars/art/figures/toolbox@3x.webp') as ImageSourcePropType,
  crate: require('@whombat/avatars/art/figures/crate@3x.webp') as ImageSourcePropType,
  unplugged: require('@whombat/avatars/art/figures/unplugged@3x.webp') as ImageSourcePropType,
  puzzled: require('@whombat/avatars/art/figures/puzzled@3x.webp') as ImageSourcePropType,
  cheering: require('@whombat/avatars/art/figures/cheering@3x.webp') as ImageSourcePropType,
  welcome: require('@whombat/avatars/art/figures/welcome@3x.webp') as ImageSourcePropType,
};

/** A figure as the agent's `look` stands in it: the friend's own, or Dusty's where the friend has none (the welcome). */
export function figureFileFor(figure: FigureName, look?: AvatarLook | null): ImageSourcePropType {
  const friend = friendOf(look);
  return (friend ? LOOK_FIGURE_FILES[friend][figure] : undefined) ?? FIGURE_FILES[figure];
}
