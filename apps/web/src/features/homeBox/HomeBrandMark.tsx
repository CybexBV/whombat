/**
 * Vendor logo and fallback mark for Whombat Home on the web (Home API 2.6, HOM-145): draws bundled offline SVGs from
 * `@whombat/brand` inside a calm neutral tile on cards or inline on filter chips and device rows, falling back to a
 * device-kind Lucide icon when a brand has no cleared logo (KNX, Menerga, or an unknown future vendor).
 */
import { homeBrandMarkName } from '@whombat/brand';
import { BrandMark } from '@whombat/brand/react';
import { homeBrandLabel } from '@whombat/client/home-box-app';
import {
  Blinds,
  Cable,
  CircleDot,
  Cpu,
  DoorOpen,
  Fence,
  Gauge,
  Lightbulb,
  Lock,
  type LucideIcon,
  Plug,
  Thermometer,
  Warehouse,
  Wind,
  Zap,
} from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import styles from './HomeDiscovery.module.css';

const KIND_ICONS: Record<string, LucideIcon> = {
  light: Lightbulb,
  blind: Blinds,
  climate: Thermometer,
  valve: Thermometer,
  contact: DoorOpen,
  gate: Fence,
  garage: Warehouse,
  lock: Lock,
  sensor: Gauge,
  button: CircleDot,
  power: Plug,
  energy: Zap,
  charger: Zap,
  ventilation: Wind,
  interface: Cable,
};

export function HomeBrandMark({
  brand,
  maker,
  kind,
  size = 18,
  tile = false,
  className,
}: {
  brand?: string | null;
  maker?: string | null;
  kind?: string | null;
  size?: number;
  /** Wrap inside a uniform rounded neutral tile (36px for discovery and vendor cards). */
  tile?: boolean;
  className?: string;
}) {
  const mark = homeBrandMarkName(brand, maker);
  const label = homeBrandLabel(brand, (maker as never) ?? null);
  const fallbackIcon =
    (kind && KIND_ICONS[kind]) ||
    (maker === 'knx' ? Cable : maker === 'menerga' ? Wind : maker === 'p1' ? Gauge : Cpu);

  const inner = mark ? <BrandMark mark={mark} size={size} /> : <Icon icon={fallbackIcon} size={size} />;

  if (tile) {
    return (
      <span
        className={cx(styles.brandTile, className)}
        role="img"
        aria-label={label || undefined}
        data-home-brand={brand ?? maker ?? 'unknown'}
      >
        {inner}
      </span>
    );
  }

  return (
    <span
      className={cx(styles.brandInline, className)}
      aria-hidden="true"
      data-home-brand={brand ?? maker ?? 'unknown'}
    >
      {inner}
    </span>
  );
}
