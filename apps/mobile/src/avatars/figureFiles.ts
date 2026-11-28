/**
 * Dusty standing, as the phone bundles him (painted-dusty.md). Metro reads `@3x` as a scale and bundles each pose's 2×
 * and 3× files together, so a phone shows the one for its screen. Metro needs each `require` literal.
 */
import type { FigurePose } from '@whombat/avatars/figures';
import type { ImageSourcePropType } from 'react-native';

export const FIGURE_FILES: Record<FigurePose, ImageSourcePropType> = {
  morning: require('@whombat/avatars/art/figures/morning@3x.webp') as ImageSourcePropType,
  day: require('@whombat/avatars/art/figures/day@3x.webp') as ImageSourcePropType,
  evening: require('@whombat/avatars/art/figures/evening@3x.webp') as ImageSourcePropType,
  night: require('@whombat/avatars/art/figures/night@3x.webp') as ImageSourcePropType,
};
