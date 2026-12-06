import { monoFigureParts } from '@whombat/client/i18n';
import { nativeFontFamilies } from '@whombat/tokens';
import type { ReactNode } from 'react';
import { Platform, Text as RNText, type TextProps as RNTextProps } from 'react-native';
import { useTheme } from './theme';
import { type FontFamily, type FontWeight, textMetrics } from './type';

export interface TextProps extends RNTextProps {
  /** Font size in dp (the mock's px). Default 15. */
  size?: number;
  weight?: FontWeight;
  mono?: boolean;
  /** Unitless line height (CSS); omitted = `normal`. */
  lh?: number;
  /** Letter-spacing in em. */
  tracking?: number;
  color?: string;
  uppercase?: boolean;
}

/** Text in the Whombat type system: tokens fonts by weight, CSS line boxes, `ink` by default. */
export function Text({
  size = 15,
  weight = 400,
  mono = false,
  lh,
  tracking,
  color,
  uppercase,
  style,
  children,
  ...rest
}: TextProps) {
  const theme = useTheme();
  const family: FontFamily = mono ? 'mono' : 'sans';
  return (
    <RNText
      maxFontSizeMultiplier={1.6}
      {...rest}
      style={[
        textMetrics({ size, weight, family, lineHeight: lh, tracking }),
        {
          color: color ?? theme.colors.ink,
          includeFontPadding: false,
          ...(uppercase ? { textTransform: 'uppercase' as const } : null),
        },
        style,
      ]}
    >
      {mono
        ? Platform.OS === 'ios'
          ? tightCommas(children, size, nativeFontFamilies.mono[weight])
          : plainFigureMarks(children, nativeFontFamilies.sans[weight])
        : children}
    </RNText>
  );
}

/**
 * On iOS a mono text's decimal commas stay in DM Mono, pulled in to the digits beside them: a nested run in another
 * font there, or one that doesn't name its font, draws the whole number in the sans font, not just the comma. The
 * digit before a comma and the comma are tightened, which closes the gap on both sides of it. A lone zero keeps DM
 * Mono's slash.
 */
function tightCommas(children: ReactNode, size: number, mono: string): ReactNode {
  const one = (child: ReactNode, key?: number): ReactNode => {
    if (typeof child !== 'string' && typeof child !== 'number') return child;
    const parts = monoFigureParts(String(child));
    if (!parts.some((p) => p.plain && p.text === ',')) return child;
    const out: ReactNode[] = [];
    parts.forEach((part, i) => {
      if (!(part.plain && part.text === ',')) {
        out.push(part.text);
        return;
      }
      // A decimal comma always follows a digit, so the part before it is text ending in one.
      const before = out.pop();
      const digits = typeof before === 'string' ? before : '';
      if (digits.length > 1) out.push(digits.slice(0, -1));
      out.push(
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text, in their order
        <RNText
          key={`${key ?? 0}:${i}`}
          style={{ fontFamily: mono, letterSpacing: Math.round(-0.22 * size * 100) / 100 }}
        >
          {`${digits.slice(-1)},`}
        </RNText>,
      );
    });
    return out;
  };
  return Array.isArray(children) ? children.map((child, i) => one(child, i)) : one(children);
}

/**
 * On Android, a mono text's decimal commas and lone zeros in the sans font: DM Mono's comma reads as a gap (“21 , 4”) and its
 * slashed zero as “Ø” (“Ø kWh”). Only plain strings are looked at; anything else is left as it is.
 */
function plainFigureMarks(children: ReactNode, sans: string): ReactNode {
  const one = (child: ReactNode, key?: number): ReactNode => {
    if (typeof child !== 'string' && typeof child !== 'number') return child;
    const parts = monoFigureParts(String(child));
    if (parts.length === 1 && !parts[0]?.plain) return child;
    return parts.map((part, i) =>
      part.plain ? (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text, in their order
        <RNText key={`${key ?? 0}:${i}`} style={{ fontFamily: sans }}>
          {part.text}
        </RNText>
      ) : (
        part.text
      ),
    );
  };
  return Array.isArray(children) ? children.map((child, i) => one(child, i)) : one(children);
}
