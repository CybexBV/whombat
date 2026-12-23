/**
 * What stands for a connector on a tile: its maker's own mark, or a fitting icon where nobody makes the thing or its maker
 * has no mark here. Where each mark comes from is in `packages/brand/assets/marks/SOURCES.md`.
 *
 *   const logo = connectorLogo({ id: 'c-unifi-protect', brand: 'ubiquiti' });
 *   logo.marks   // ['unifi_protect'], for `BrandMark`; empty: draw `logo.icon` instead
 *   logo.scale   // how much of a tile's width a mark takes: more for one that is a word
 *   logo.color   // the maker's colour for the top of its page, or null: Home's own
 */
import { type BrandMarkName, brandMarkColor, HOME_WORDMARKS, homeBrandMarkName } from '@whombat/brand';
import type { ConnectorIcon } from './connectorStories';

export interface ConnectorLogo {
  /** One, or two words above each other for a connector that reads the devices of two makers. */
  marks: readonly BrandMarkName[];
  icon: ConnectorIcon;
  scale: number;
  color: string | null;
}

/** Where the middle of each of two marks is, from the tile's middle and as a part of its width. The upper word is taller. */
export const LOGO_PAIR_AT = [-0.13, 0.17] as const;

/** Connectors for the devices of two makers. */
const PAIRS: Readonly<Record<string, readonly BrandMarkName[]>> = {
  'c-av-receiver': ['denon', 'marantz'],
};

/**
 * Connectors shown with an icon, because nobody makes the thing. A family Home ships has a mark or is listed here; a test
 * fails when it has neither, so nobody ships one without having looked.
 */
export const CONNECTOR_STAND_INS: Readonly<Record<string, ConnectorIcon>> = {
  'c-pjlink': 'Projector',
  'c-home-screen': 'Tv',
  'c-onvif': 'Cctv',
  'c-p1': 'Gauge',
};

/** What found devices are called, model and name, which tells a Marantz receiver from a Denon. */
export const calledWords = (items: readonly { name: string; model?: string | null }[]): string =>
  items.map(({ model, name }) => `${model ?? ''} ${name}`).join(' ');

/** `called`: `calledWords` of what was found, where the logo stands for those devices. */
export function connectorLogo(
  family: { id: string; brand: string; maker?: string | null },
  called?: string | null,
): ConnectorLogo {
  const mark = homeBrandMarkName(family.brand, family.maker === 'connector' ? null : family.maker, called);
  const pair = Object.hasOwn(PAIRS, family.id) ? PAIRS[family.id] : undefined;
  const marks = mark ? [mark] : (pair ?? []);
  const own = Object.hasOwn(CONNECTOR_STAND_INS, family.id) ? CONNECTOR_STAND_INS[family.id] : undefined;
  return {
    marks,
    icon: own ?? 'Cpu',
    scale: marks.some((m) => HOME_WORDMARKS.has(m)) ? 0.82 : 0.6,
    color: mark && brandMarkColor(mark),
  };
}
