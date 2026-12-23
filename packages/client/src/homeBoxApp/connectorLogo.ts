/**
 * What stands for a connector on a tile: its maker's own mark, or a fitting icon where the maker doesn't allow its logo
 * in an app or where nobody makes the thing. The evidence for each maker is in `packages/brand/assets/marks/SOURCES.md`.
 *
 *   const logo = connectorLogo({ id: 'c-unifi-protect', brand: 'ubiquiti' });
 *   logo.mark    // 'unifi_protect', for `BrandMark`; null: draw `logo.icon` instead
 *   logo.scale   // how much of a tile's width the mark takes: more for one that is a word
 *   logo.color   // the maker's colour for the top of its page, or null: Home's own
 */
import { type BrandMarkName, brandMarkColor, HOME_WORDMARKS, homeBrandMarkName } from '@whombat/brand';
import type { ConnectorIcon } from './connectorStories';

export interface ConnectorLogo {
  mark: BrandMarkName | null;
  icon: ConnectorIcon;
  scale: number;
  color: string | null;
}

/**
 * Connectors shown with an icon, and why. A family Home ships has a mark or is listed here; a test fails when it has
 * neither, so nobody ships one without having looked.
 */
export const CONNECTOR_STAND_INS: Readonly<
  Record<string, { icon: ConnectorIcon; why: 'maker_rules' | 'no_maker' }>
> = {
  'c-knx': { icon: 'Cable', why: 'maker_rules' },
  'c-solaredge': { icon: 'Sun', why: 'maker_rules' },
  'c-motion-blinds': { icon: 'Blinds', why: 'maker_rules' },
  'c-heos': { icon: 'Speaker', why: 'maker_rules' },
  'c-av-receiver': { icon: 'Volume2', why: 'no_maker' },
  'c-pjlink': { icon: 'Projector', why: 'no_maker' },
  'c-home-screen': { icon: 'Tv', why: 'no_maker' },
  'c-onvif': { icon: 'Cctv', why: 'no_maker' },
  'c-p1': { icon: 'Gauge', why: 'no_maker' },
};

export function connectorLogo(family: { id: string; brand: string; maker?: string | null }): ConnectorLogo {
  const mark = homeBrandMarkName(family.brand, family.maker === 'connector' ? null : family.maker);
  const own = Object.hasOwn(CONNECTOR_STAND_INS, family.id) ? CONNECTOR_STAND_INS[family.id] : undefined;
  return {
    mark,
    icon: own?.icon ?? 'Cpu',
    scale: mark && HOME_WORDMARKS.has(mark) ? 0.82 : 0.6,
    color: mark && brandMarkColor(mark),
  };
}
