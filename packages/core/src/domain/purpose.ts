/**
 * Whombat purposes and identity accents (docs/decisions/unified-app.md): each Whombat can declare what job it is
 * deployed for — Home, Homelab, Helpdesk, Software development, Finance or General — along with an accent colour so
 * multiple Whombats stay unmistakable inside the unified `app.whombat.com` view.
 *
 * A purpose sets calm, sensible defaults (local network reach, automatic LAN scanning, production-grade approval
 * emphasis, starting Finance, suggested connections) and never locks features out: owners can still change any setting
 * or switch purposes later.
 */
import { z } from 'zod';

export const BURROW_PURPOSES = ['home', 'homelab', 'helpdesk', 'software', 'finance', 'general'] as const;
export const BurrowPurpose = z.enum(BURROW_PURPOSES);
export type BurrowPurpose = z.infer<typeof BurrowPurpose>;

export const BURROW_ACCENTS = ['green', 'blue', 'amber', 'purple', 'teal', 'slate'] as const;
export const BurrowAccent = z.enum(BURROW_ACCENTS);
export type BurrowAccent = z.infer<typeof BurrowAccent>;

export const BURROW_PURPOSE_ICONS = ['home', 'server', 'headset', 'code', 'receipt', 'sparkles'] as const;
export type BurrowPurposeIcon = (typeof BURROW_PURPOSE_ICONS)[number];

/** Whether a Whombat holds sensitive production or customer work that deserves stronger confirmation emphasis. */
export type BurrowIsolationRisk = 'standard' | 'production';

export interface BurrowPurposePreset {
  readonly id: BurrowPurpose;
  readonly defaultAccent: BurrowAccent;
  readonly icon: BurrowPurposeIcon;
  /** Default value of `agentsReachLan` when this purpose's defaults are applied. */
  readonly agentsReachLanDefault: boolean;
  /** Whether a newly set up Whombat should automatically scan the local network for smart-home and LAN devices. */
  readonly autoLanScan: boolean;
  /** Recommended update channel for this purpose (`production` for sensitive/team boxes, null = no preference). */
  readonly recommendedChannel: 'production' | null;
  /** Emphasize the Whombat's identity on approval cards and prefer stricter ask-first defaults. */
  readonly strictApprovals: boolean;
  /** Turn on the Finance module when applying defaults for this purpose. */
  readonly enableFinance: boolean;
  readonly isolationRisk: BurrowIsolationRisk;
  /** Catalog entries highlighted first for this purpose. */
  readonly suggestedCatalogIds: readonly string[];
}

export const BURROW_PURPOSE_PRESETS: Readonly<Record<BurrowPurpose, BurrowPurposePreset>> = Object.freeze({
  home: Object.freeze({
    id: 'home',
    defaultAccent: 'green',
    icon: 'home',
    agentsReachLanDefault: true,
    autoLanScan: true,
    recommendedChannel: null,
    strictApprovals: false,
    enableFinance: false,
    isolationRisk: 'standard',
    suggestedCatalogIds: Object.freeze(['homeassistant', 'unifi_protect', 'unifi_network']),
  }),
  homelab: Object.freeze({
    id: 'homelab',
    defaultAccent: 'blue',
    icon: 'server',
    agentsReachLanDefault: true,
    autoLanScan: true,
    recommendedChannel: null,
    strictApprovals: false,
    enableFinance: false,
    isolationRisk: 'standard',
    suggestedCatalogIds: Object.freeze(['proxmox', 'unifi_network', 'pihole', 'synology']),
  }),
  helpdesk: Object.freeze({
    id: 'helpdesk',
    defaultAccent: 'amber',
    icon: 'headset',
    agentsReachLanDefault: false,
    autoLanScan: false,
    recommendedChannel: 'production',
    strictApprovals: true,
    enableFinance: false,
    isolationRisk: 'production',
    suggestedCatalogIds: Object.freeze(['freshdesk', 'freshservice', 'imap']),
  }),
  software: Object.freeze({
    id: 'software',
    defaultAccent: 'purple',
    icon: 'code',
    agentsReachLanDefault: false,
    autoLanScan: false,
    recommendedChannel: null,
    strictApprovals: false,
    enableFinance: false,
    isolationRisk: 'standard',
    suggestedCatalogIds: Object.freeze(['t3code', 'github', 'fusebox', 'ai_gateway']),
  }),
  finance: Object.freeze({
    id: 'finance',
    defaultAccent: 'teal',
    icon: 'receipt',
    agentsReachLanDefault: false,
    autoLanScan: false,
    recommendedChannel: 'production',
    strictApprovals: true,
    enableFinance: true,
    isolationRisk: 'production',
    suggestedCatalogIds: Object.freeze(['moneybird', 'paperless', 'imap']),
  }),
  general: Object.freeze({
    id: 'general',
    defaultAccent: 'slate',
    icon: 'sparkles',
    agentsReachLanDefault: true,
    autoLanScan: true,
    recommendedChannel: null,
    strictApprovals: false,
    enableFinance: false,
    isolationRisk: 'standard',
    suggestedCatalogIds: Object.freeze(['imap', 'google', 'microsoft']),
  }),
});

export const BURROW_PURPOSE_LIST: readonly BurrowPurposePreset[] = Object.freeze(
  BURROW_PURPOSES.map((id) => BURROW_PURPOSE_PRESETS[id]),
);

/** The preset for a burrow's purpose, falling back to `general` when unset. */
export function purposePreset(purpose: BurrowPurpose | null | undefined): BurrowPurposePreset {
  return purpose ? BURROW_PURPOSE_PRESETS[purpose] : BURROW_PURPOSE_PRESETS.general;
}

/** The burrow's effective accent colour: its explicit pick, else its purpose's default accent. */
export function burrowAccentOf(
  burrow: { purpose?: BurrowPurpose | null; accent?: BurrowAccent | null } | null | undefined,
): BurrowAccent {
  if (burrow?.accent) return burrow.accent;
  return purposePreset(burrow?.purpose).defaultAccent;
}

/** Whether automatic LAN network discovery runs for this burrow (off by default for isolated roles). */
export function burrowAutoLanScanOn(burrow: { purpose?: BurrowPurpose | null } | null | undefined): boolean {
  return purposePreset(burrow?.purpose).autoLanScan;
}

/** Whether approvals on this burrow should carry a production-isolation highlight. */
export function burrowIsolationRisk(
  burrow: { purpose?: BurrowPurpose | null } | null | undefined,
): BurrowIsolationRisk {
  return purposePreset(burrow?.purpose).isolationRisk;
}

const HELPDESK_CATALOG_IDS = new Set(['freshdesk', 'freshservice']);
const FINANCE_CATALOG_IDS = new Set(['moneybird', 'paperless']);
const SOFTWARE_CATALOG_IDS = new Set([
  't3code',
  'github',
  'github_actions',
  'gitlab',
  'forgejo',
  'tracker',
  'fusebox',
  'ai_gateway',
]);
const HOME_CATALOG_IDS = new Set(['homeassistant', 'unifi_protect', 'victron', 'esphome', 'frigate']);

/**
 * When a person sets up a service or feature that normally lives better on a dedicated isolated Whombat (for example
 * connecting Freshdesk on a Home Whombat, or turning on Finance on a Homelab), returns the purpose worth suggesting.
 * Returns null when the action matches this Whombat's current purpose (or no suggestion applies).
 */
export function splitSuggestionFor(
  currentPurpose: BurrowPurpose | null | undefined,
  target: { catalogId?: string | null; feature?: 'finance' | 'helpdesk' | 'software' | null },
): BurrowPurpose | null {
  const current = currentPurpose ?? 'general';
  if (target.feature === 'finance' || (target.catalogId && FINANCE_CATALOG_IDS.has(target.catalogId))) {
    return current === 'finance' ? null : 'finance';
  }
  if (target.feature === 'helpdesk' || (target.catalogId && HELPDESK_CATALOG_IDS.has(target.catalogId))) {
    return current === 'helpdesk' ? null : 'helpdesk';
  }
  if (target.feature === 'software' || (target.catalogId && SOFTWARE_CATALOG_IDS.has(target.catalogId))) {
    return current === 'software' || current === 'homelab' ? null : 'software';
  }
  if (target.catalogId && HOME_CATALOG_IDS.has(target.catalogId)) {
    return current === 'helpdesk' || current === 'finance' ? 'home' : null;
  }
  return null;
}
