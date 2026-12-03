import {
  Bath,
  BedDouble,
  Car,
  ChefHat,
  DoorClosed,
  DoorOpen,
  Droplets,
  Fence,
  Flame,
  House,
  Laptop,
  Lock,
  type LucideIcon,
  Sofa,
  Trees,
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
    case 'tree':
    case 'garden':
    case 'outdoor':
      return Trees;
    case 'car':
    case 'garage':
      return Car;
    case 'drop':
    case 'water':
      return Droplets;
    case 'flame':
    case 'heat':
      return Flame;
    case 'zap':
    case 'energy':
      return Zap;
    case 'shed':
    case 'warehouse':
      return Warehouse;
    case 'wrench':
    case 'utility':
    case 'technical':
      return Wrench;
    case 'door':
    case 'hall':
      return DoorClosed;
    default:
      return House;
  }
}

/** Maps a door kind and open state to a Lucide native icon component. */
export function doorIconComponent(
  doorKind: 'lock' | 'cover' | 'pulse' | 'alarm',
  open: boolean | null,
): LucideIcon {
  if (doorKind === 'lock') return Lock;
  if (doorKind === 'cover') return Car;
  if (doorKind === 'pulse') return Fence;
  return open ? DoorOpen : DoorClosed;
}
