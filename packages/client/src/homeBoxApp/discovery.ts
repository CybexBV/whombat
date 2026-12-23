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
import type { HomeAppApi } from './api';

/** Whether a Home box speaks Home API 2.5 (discovery, vendor brands, direct home management). */
export function homeDiscoverySpoken(api: HomeApiVersion | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_DISCOVERY_MINOR;
}

export function homeDiscoveryWords(locale?: string | null) {
  return clientTree(locale, HOME_DISCOVERY_WORDS);
}

const BRAND_LABELS: Readonly<Record<string, string>> = {
  airgradient: 'AirGradient',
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
  'unifi-protect': 'UniFi Protect',
  heos: 'HEOS',
  onvif: 'ONVIF',
  pjlink: 'PJLink',
  mqtt: 'MQTT',
  frigate: 'Frigate',
  unifi: 'UniFi',
  ubiquiti: 'UniFi',
  'victron-gx': 'Victron GX',
  solaredge: 'SolarEdge',
  nibe: 'NIBE',
  orcon: 'Orcon',
  'motion-blinds': 'Motion Blinds',
  wled: 'WLED',
  'androidtv-remote': 'Android TV',
  'apple-tv': 'Apple TV',
  cast: 'Google Cast',
  homekit: 'HomeKit',
};

/** A maker's name for its slug (with legacy maker fallback). What is no name comes in the person's language. */
export function homeBrandLabel(brand?: string | null, maker?: Maker | null, locale?: string | null): string {
  const slug = (brand ?? (maker ? defaultBrandForMaker(maker) : '')).trim().toLowerCase();
  if (!slug) return '';
  if (Object.hasOwn(BRAND_LABELS, slug)) return BRAND_LABELS[slug] as string;
  const said: Readonly<Record<string, string>> = homeDiscoveryWords(locale).brand;
  if (Object.hasOwn(said, slug)) return said[slug] as string;
  return slug
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => (part[0] ? part[0].toUpperCase() + part.slice(1) : part))
    .join(' ');
}

/**
 * Whether “Add selected” may add this found item. A Hue bridge has to be paired (its button pressed) and a Matter
 * device needs its setup code, so both keep their own way in and are never added in bulk.
 */
export function discoveryBulkAddable(item: DiscoveredDevice): boolean {
  if (item.support === 'can_learn') return false;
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

/** A learnable device always gets its own question. It can never enter Add selected. */
export function groupDiscoveredForTeaching(items: readonly DiscoveredDevice[], canTeach: boolean) {
  const learnable: DiscoveredDevice[] = [];
  const others: DiscoveredDevice[] = [];
  for (const item of items) {
    if (item.support === 'none' || (item.support === 'can_learn' && item.state === 'added')) continue;
    if (canTeach && item.support === 'can_learn' && (item.state === 'new' || item.state === 'needs_step')) {
      learnable.push(item);
    } else others.push(item);
  }
  return { grouped: groupDiscoveredByBrand(others), learnable };
}

/** A scan can fill the first page with built-in devices. Follow Home’s cursor to the learnable ones too. */
export async function readHomeDiscovery(api: HomeAppApi, includeIgnored: boolean) {
  const first = await api.call('discovery', { includeIgnored });
  if (!first.next) return first;
  const items = new Map(first.items.map((item) => [item.id, item]));
  const cursors = new Set<string>();
  let after = first.next;
  while (after && !cursors.has(after)) {
    cursors.add(after);
    const page = await api.call('discovery', { includeIgnored, after });
    for (const item of page.items) items.set(item.id, item);
    after = page.next ?? '';
  }
  return { ...first, items: [...items.values()], next: null };
}

export function discoveryNeedText(need: DiscoveryNeed, locale?: string | null): string {
  return homeDiscoveryWords(locale).needs[need];
}

export function manualProbeProblemText(problem: ManualProbeProblem, locale?: string | null): string {
  return homeDiscoveryWords(locale).problems[problem];
}
