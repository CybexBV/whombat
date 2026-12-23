/**
 * Offline vendor brand mark for Whombat Home on mobile (HOM-145): draws bundled SVGs from `@whombat/brand` with zero
 * remote fetches, falling back cleanly to a neutral device-kind icon whenever a brand has no mark (a P1 port) or is
 * unknown. Always decorative; vendor name is rendered beside it.
 */
import { HOME_WORDMARKS, homeBrandMarkName } from '@whombat/brand';
import type { DeviceKind, Maker } from '@whombat/client/home-box';
import { View } from 'react-native';
import { useTheme } from '../../theme/theme';
import { BrandMark } from '../../ui/BrandMark';
import {
  Blinds,
  Box,
  Cable,
  Car,
  CircleDot,
  DoorClosed,
  Fan,
  Fence,
  Gauge,
  Lightbulb,
  Lock,
  type LucideIcon,
  Plug,
  Thermometer,
  Warehouse,
  Zap,
} from '../../ui/icons';

function fallbackIcon(kind?: DeviceKind | null, maker?: Maker | null): LucideIcon {
  switch (kind) {
    case 'light':
      return Lightbulb;
    case 'power':
      return Plug;
    case 'blind':
      return Blinds;
    case 'climate':
    case 'valve':
      return Thermometer;
    case 'sensor':
      return Gauge;
    case 'contact':
      return DoorClosed;
    case 'gate':
      return Fence;
    case 'garage':
      return Warehouse;
    case 'lock':
      return Lock;
    case 'button':
      return CircleDot;
    case 'energy':
      return Zap;
    case 'charger':
      return Car;
    case 'ventilation':
      return Fan;
    case 'interface':
      return Cable;
    default:
      if (maker === 'charger') return Car;
      if (maker === 'victron') return Zap;
      // A P1 port is the meter's own socket, with no maker behind it: a plain meter.
      if (maker === 'p1') return Gauge;
      return Box;
  }
}

export function HomeBrandMark({
  brand,
  maker,
  kind,
  called,
  size = 18,
  tile = false,
  color,
}: {
  brand?: string | null;
  maker?: Maker | null;
  kind?: DeviceKind | null;
  /** What the device is called, model and name: it tells a Marantz receiver from a Denon. */
  called?: string | null;
  size?: number;
  tile?: boolean;
  color?: string;
}) {
  const theme = useTheme();
  const mark = homeBrandMarkName(brand, maker, called);
  // A word needs most of the tile's width to be read.
  const drawn = tile && mark && HOME_WORDMARKS.has(mark) ? 30 : size;
  const Fallback = fallbackIcon(kind, maker);
  const iconColor = color ?? theme.colors.ink2;
  const graphic = mark ? (
    <BrandMark mark={mark} size={drawn} color={color ?? theme.colors.ink} />
  ) : (
    <Fallback size={size} color={iconColor} strokeWidth={1.75} />
  );

  if (tile) {
    return (
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          width: 36,
          height: 36,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf2,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {graphic}
      </View>
    );
  }

  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {graphic}
    </View>
  );
}
