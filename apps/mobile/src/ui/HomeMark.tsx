/**
 * Shared Whombat Home mark (house on Home's wood tone with optional state dot), kept apart from `homeBoxApp/parts.tsx`
 * so Whombat's account/passkey screens can show the mark without loading Home's full form/part kit.
 */
import { View } from 'react-native';
import { useTheme } from '../theme/theme';
import { House } from './icons';

/** `a` at `share` (0–1) over `b`, both `#rrggbb` (the tokens' colours); `a` itself for any other colour. */
export function mixColor(a: string, b: string, share: number): string {
  const hex = /^#([0-9a-f]{6})$/i;
  const x = hex.exec(a)?.[1];
  const y = hex.exec(b)?.[1];
  if (!x || !y) return a;
  const channel = (i: number) => {
    const p = Number.parseInt(x.slice(i, i + 2), 16);
    const q = Number.parseInt(y.slice(i, i + 2), 16);
    return Math.round(p * share + q * (1 - share))
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(0)}${channel(2)}${channel(4)}`;
}

/** Home's wood tone for a home's mark: the wall at 16 % over the surface, the glyph 72 % toward ink. */
export function useHomeTint(surface?: string): { fill: string; glyph: string } {
  const theme = useTheme();
  const wall = theme.room.roomWall;
  return {
    fill: mixColor(wall, surface ?? theme.colors.sf, 0.16),
    glyph: mixColor(wall, theme.colors.ink, 0.72),
  };
}

/**
 * A Home box's mark: a house on Home's wood tone, round like a Whombat's letter mark, with its state dot (green while a
 * way reaches it, grey when none does, none while a join waits), ringed in the surface's colour. Decorative.
 */
export function HomeMark({
  size = 36,
  dot = null,
  ring,
}: {
  size?: number;
  dot?: 'on' | 'off' | null;
  /** The surface around the mark, which also rings the dot. Default `sf`. */
  ring?: string;
}) {
  const theme = useTheme();
  const around = ring ?? theme.colors.sf;
  const tint = useHomeTint(around);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: tint.fill,
      }}
    >
      <House size={size >= 36 ? 18 : 16} color={tint.glyph} strokeWidth={2} />
      {dot ? (
        <View
          style={{
            position: 'absolute',
            right: -1,
            bottom: -1,
            width: 10,
            height: 10,
            borderRadius: 5,
            borderWidth: 2,
            borderColor: around,
            backgroundColor: dot === 'on' ? theme.colors.ok : theme.colors.mut,
          }}
        />
      ) : null}
    </View>
  );
}
