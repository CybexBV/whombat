import type { HouseCapabilityKind } from '@whombat/core';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import {
  Bath,
  BedDouble,
  Blinds,
  Car,
  ChefHat,
  DoorClosed,
  DoorOpen,
  Droplet,
  Fan,
  Fence,
  Film,
  Flame,
  Gamepad2,
  House,
  Laptop,
  Lightbulb,
  type LucideIcon,
  Power,
  SlidersHorizontal,
  Sofa,
  Thermometer,
  TreePine,
  Utensils,
  Warehouse,
  Wrench,
  Zap,
} from '../../ui/icons';

/** Maps a House room icon key to a Lucide native icon component. */
export function roomIconComponent(icon?: string | null): LucideIcon {
  switch (icon) {
    case 'kitchen':
    case 'chef':
      return ChefHat;
    case 'sofa':
    case 'living':
      return Sofa;
    case 'dining':
    case 'utensils':
      return Utensils;
    case 'bed':
    case 'bedroom':
      return BedDouble;
    case 'bath':
    case 'bathroom':
      return Bath;
    case 'desk':
    case 'office':
      return Laptop;
    case 'film':
    case 'tv':
      return Film;
    case 'game':
      return Gamepad2;
    case 'tree':
    case 'garden':
    case 'outdoor':
    case 'cabin':
      return TreePine;
    case 'car':
    case 'garage':
      return Car;
    case 'drop':
    case 'water':
    case 'wash':
      return Droplet;
    case 'flame':
    case 'heat':
    case 'tech':
    case 'technical':
      return Flame;
    case 'gate':
      return Fence;
    case 'bulb':
      return Lightbulb;
    case 'therm':
      return Thermometer;
    case 'sliders':
      return SlidersHorizontal;
    case 'zap':
    case 'energy':
      return Zap;
    case 'shed':
    case 'warehouse':
      return Warehouse;
    case 'wrench':
    case 'utility':
      return Wrench;
    case 'door':
    case 'hall':
    case 'entry':
      return DoorClosed;
    default:
      return House;
  }
}

/** A pinned device's icon, by what it is: a bulb only for a light, blinds for a cover, a thermometer for climate. */
export function deviceIconComponent(kind: HouseCapabilityKind): LucideIcon {
  switch (kind) {
    case 'light':
      return Lightbulb;
    case 'switch':
      return Power;
    case 'fan':
      return Fan;
    case 'cover':
      return Blinds;
    case 'climate':
      return Thermometer;
    case 'valve':
      return Droplet;
    default:
      return SlidersHorizontal;
  }
}

/** Maps a door kind and open state to a Lucide native icon component. */
export function doorIconComponent(
  doorKind: 'lock' | 'cover' | 'pulse' | 'alarm',
  open: boolean | null,
): LucideIcon {
  if (doorKind === 'pulse') return Fence;
  if (doorKind === 'cover') return Car;
  if (doorKind === 'lock') return DoorClosed;
  return open ? DoorOpen : DoorClosed;
}

/** Mono 500 11px .06em uppercase group/section label matching `#samphone-1`. */
export function HouseSectionLabel({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text
      mono
      size={11}
      weight={500}
      tracking={0.06}
      uppercase
      color={theme.colors.mut}
      accessibilityRole="header"
    >
      {children}
    </Text>
  );
}
