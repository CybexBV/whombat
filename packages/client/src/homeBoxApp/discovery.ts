/**
 * Pure helpers for Home API 2.5: passive network discovery grouping, vendor labels, and minor checks, shared by web
 * and mobile so both present the same calm "Found on your network" experience.
 */
import {
  type BrandSlug,
  type DiscoveredDevice,
  type DiscoveryNeed,
  defaultBrandForMaker,
  HOME_DISCOVERY_MINOR,
  type HomeApiVersion,
  type Maker,
  type ManualProbeProblem,
} from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_DISCOVERY_WORDS } from '../i18n/messages/homeDiscovery';

/** Whether a Home box speaks Home API 2.5 (discovery, vendor brands, direct home management). */
export function homeDiscoverySpoken(api: HomeApiVersion | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_DISCOVERY_MINOR;
}

export function homeDiscoveryWords(locale?: string | null) {
  return clientTree(locale, HOME_DISCOVERY_WORDS);
}

const BRAND_LABELS: Readonly<Record<string, string>> = {
  shelly: 'Shelly',
  victron: 'Victron Energy',
  'victron-evcs': 'Victron EVCS',
  knx: 'KNX',
  menerga: 'Menerga',
  'home-assistant': 'Home Assistant',
  'philips-hue': 'Philips Hue',
  sonos: 'Sonos',
  esphome: 'ESPHome',
  zigbee: 'Zigbee',
  matter: 'Matter',
  homewizard: 'HomeWizard',
  p1: 'P1',
};

/** Human-readable vendor name for a brand slug (with legacy maker fallback). */
export function homeBrandLabel(brand?: string | null, maker?: Maker | null): string {
  const slug = (brand ?? (maker ? defaultBrandForMaker(maker) : '')).trim().toLowerCase();
  if (!slug) return '';
  if (Object.hasOwn(BRAND_LABELS, slug)) return BRAND_LABELS[slug] as string;
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => (part[0] ? part[0].toUpperCase() + part.slice(1) : part))
    .join(' ');
}

/**
 * Whether “Add selected” may add this found item. A Hue bridge has to be paired (its button pressed) and a Matter
 * device needs its setup code, so both keep their own way in and are never added in bulk.
 */
export function discoveryBulkAddable(item: DiscoveredDevice): boolean {
  if (item.state !== 'new' && item.state !== 'needs_step') return false;
  return item.maker !== 'hue' && item.maker !== 'matter';
}

export interface DiscoveryBrandGroup {
  readonly brand: BrandSlug;
  readonly label: string;
  readonly maker: Maker | null;
  readonly items: readonly DiscoveredDevice[];
}

export interface GroupedDiscovery {
  readonly homeAssistants: readonly DiscoveredDevice[];
  readonly supported: readonly DiscoveryBrandGroup[];
  readonly unsupported: readonly DiscoveredDevice[];
  readonly selectableCount: number;
}

/**
 * Group discovered items cleanly for first-run onboarding: Home Assistant first (for guided moves), then supported
 * devices grouped by vendor brand (largest groups first), then unsupported smart-home devices in a quiet fold.
 */
export function groupDiscoveredByBrand(items: readonly DiscoveredDevice[]): GroupedDiscovery {
  const homeAssistants: DiscoveredDevice[] = [];
  const unsupported: DiscoveredDevice[] = [];
  const byBrand = new Map<BrandSlug, { maker: Maker | null; items: DiscoveredDevice[] }>();
  let selectableCount = 0;

  for (const item of items) {
    if (item.category === 'home_assistant') {
      homeAssistants.push(item);
      continue;
    }
    if (item.category === 'unsupported') {
      unsupported.push(item);
      continue;
    }
    const existing = byBrand.get(item.brand);
    if (existing) existing.items.push(item);
    else byBrand.set(item.brand, { maker: item.maker, items: [item] });
    if (discoveryBulkAddable(item)) selectableCount += 1;
  }

  const supported: DiscoveryBrandGroup[] = [...byBrand.entries()]
    .map(([brand, group]) => ({
      brand,
      label: homeBrandLabel(brand, group.maker),
      maker: group.maker,
      items: group.items,
    }))
    .sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label));

  return { homeAssistants, supported, unsupported, selectableCount };
}

export function discoveryNeedText(need: DiscoveryNeed, locale?: string | null): string {
  return homeDiscoveryWords(locale).needs[need];
}

export function manualProbeProblemText(problem: ManualProbeProblem, locale?: string | null): string {
  return homeDiscoveryWords(locale).problems[problem];
}
