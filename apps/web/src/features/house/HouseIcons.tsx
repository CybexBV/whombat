import type { HouseCapabilityKind } from '@whombat/core';
import {
  AlertTriangle,
  ArrowLeft,
  Bath,
  Bed,
  Blinds,
  Car,
  ChefHat,
  ChevronRight,
  DoorClosed,
  Droplet,
  Fan,
  Fence,
  Film,
  Flame,
  Gamepad2,
  Home,
  Lamp,
  Lightbulb,
  type LucideIcon,
  Plus,
  Power,
  Settings,
  SlidersHorizontal,
  Sofa,
  Thermometer,
  TreePine,
  X,
} from 'lucide-react';

const ROOM_ICONS: Record<string, LucideIcon> = {
  chef: ChefHat,
  kitchen: ChefHat,
  sofa: Sofa,
  living: Sofa,
  door: DoorClosed,
  entry: DoorClosed,
  drop: Droplet,
  water: Droplet,
  wash: Droplet,
  film: Film,
  tv: Film,
  desk: Lamp,
  office: Lamp,
  attic: Home,
  bed: Bed,
  bath: Bath,
  game: Gamepad2,
  tree: TreePine,
  cabin: TreePine,
  car: Car,
  garage: Car,
  gate: Fence,
  flame: Flame,
  tech: Flame,
  bulb: Lightbulb,
  therm: Thermometer,
  sliders: SlidersHorizontal,
  home: Home,
};

export function HouseGlyph({ name, size = 20 }: { name?: string | null; size?: number }) {
  const Icon = (name ? ROOM_ICONS[name] : undefined) ?? Home;
  return <Icon size={size} strokeWidth={1.8} aria-hidden="true" />;
}

const DEVICE_ICONS: Partial<Record<HouseCapabilityKind, LucideIcon>> = {
  light: Lightbulb,
  switch: Power,
  fan: Fan,
  cover: Blinds,
  climate: Thermometer,
  valve: Droplet,
};

/** A pinned device's icon, by what it is: a bulb only for a light, blinds for a cover, a thermometer for climate. */
export function DeviceGlyph({ kind, size = 20 }: { kind: HouseCapabilityKind; size?: number }) {
  const Icon = DEVICE_ICONS[kind] ?? SlidersHorizontal;
  return <Icon size={size} strokeWidth={1.8} aria-hidden="true" />;
}

export function DoorGlyph({ doorKind, size = 20 }: { doorKind: string; size?: number }) {
  const Icon = doorKind === 'pulse' ? Fence : doorKind === 'cover' ? Car : DoorClosed;
  return <Icon size={size} strokeWidth={1.8} aria-hidden="true" />;
}

export {
  AlertTriangle as WarnGlyph,
  ArrowLeft as BackGlyph,
  ChevronRight as RowArrowGlyph,
  Flame as TechGlyph,
  Home as HomeGlyph,
  Lightbulb as BulbGlyph,
  Plus as PlusGlyph,
  Settings as GearGlyph,
  X as CloseGlyph,
};
