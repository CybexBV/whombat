import { describe, expect, it } from 'vitest';
import { Burrow } from './burrow.js';
import { CATALOG_IDS } from './connections-catalog/ids.js';
import {
  BURROW_ACCENTS,
  BURROW_PURPOSE_LIST,
  BURROW_PURPOSES,
  burrowAccentOf,
  burrowAutoLanScanOn,
  burrowIsolationRisk,
  purposePreset,
  splitSuggestionFor,
} from './purpose.js';

describe('Whombat purpose and identity accents', () => {
  it('defines presets for all six purposes with distinct default accents', () => {
    expect(BURROW_PURPOSES).toEqual(['home', 'homelab', 'helpdesk', 'software', 'finance', 'general']);
    expect(BURROW_PURPOSE_LIST).toHaveLength(6);
    const accents = new Set(BURROW_PURPOSE_LIST.map((p) => p.defaultAccent));
    expect(accents.size).toBe(BURROW_ACCENTS.length);
  });

  it('isolates helpdesk, software and finance from automatic LAN discovery and LAN reach by default', () => {
    for (const id of ['helpdesk', 'software', 'finance'] as const) {
      const preset = purposePreset(id);
      expect(preset.agentsReachLanDefault).toBe(false);
      expect(preset.autoLanScan).toBe(false);
      expect(burrowAutoLanScanOn({ purpose: id })).toBe(false);
    }
    for (const id of ['home', 'homelab', 'general'] as const) {
      const preset = purposePreset(id);
      expect(preset.agentsReachLanDefault).toBe(true);
      expect(preset.autoLanScan).toBe(true);
      expect(burrowAutoLanScanOn({ purpose: id })).toBe(true);
    }
    expect(burrowAutoLanScanOn(undefined)).toBe(true);
    expect(burrowIsolationRisk({ purpose: 'helpdesk' })).toBe('production');
    expect(burrowIsolationRisk({ purpose: 'finance' })).toBe('production');
    expect(burrowIsolationRisk({ purpose: 'homelab' })).toBe('standard');
  });

  it('resolves accent from explicit choice before purpose default', () => {
    expect(burrowAccentOf({ purpose: 'helpdesk' })).toBe('amber');
    expect(burrowAccentOf({ purpose: 'helpdesk', accent: 'purple' })).toBe('purple');
    expect(burrowAccentOf({})).toBe('slate');
    expect(burrowAccentOf(null)).toBe('slate');
  });

  it('every suggested catalog ID in presets and split suggestions exists in CATALOG_IDS', () => {
    const valid = new Set<string>(CATALOG_IDS);
    for (const preset of BURROW_PURPOSE_LIST) {
      for (const id of preset.suggestedCatalogIds) {
        expect(valid.has(id), `unknown catalog id ${id} in preset ${preset.id}`).toBe(true);
      }
    }
    expect(valid.has('homeassistant')).toBe(true);
    expect(valid.has('moneybird')).toBe(true);
    expect(valid.has('paperless')).toBe(true);
    expect(valid.has('t3code')).toBe(true);
  });

  it('suggests splitting when adding an isolated workload onto another purpose', () => {
    expect(splitSuggestionFor('home', { catalogId: 'freshdesk' })).toBe('helpdesk');
    expect(splitSuggestionFor('home', { catalogId: 'imap' })).toBeNull();
    expect(splitSuggestionFor('helpdesk', { catalogId: 'freshdesk' })).toBeNull();
    expect(splitSuggestionFor('home', { feature: 'finance' })).toBe('finance');
    expect(splitSuggestionFor('home', { catalogId: 'moneybird' })).toBe('finance');
    expect(splitSuggestionFor('home', { catalogId: 'paperless' })).toBe('finance');
    expect(splitSuggestionFor('finance', { feature: 'finance' })).toBeNull();
    expect(splitSuggestionFor('home', { catalogId: 't3code' })).toBe('software');
    expect(splitSuggestionFor('home', { catalogId: 'github' })).toBe('software');
    expect(splitSuggestionFor('software', { catalogId: 't3code' })).toBeNull();
    expect(splitSuggestionFor('homelab', { catalogId: 't3code' })).toBeNull();
    expect(splitSuggestionFor('helpdesk', { catalogId: 'homeassistant' })).toBe('home');
    expect(splitSuggestionFor('finance', { catalogId: 'frigate' })).toBe('home');
  });

  it('parses optional purpose and accent on Burrow while tolerating older burrows without them', () => {
    const base = {
      id: 'bur_1',
      name: 'Helpdesk',
      slug: 'helpdesk',
      timeZone: 'Europe/Amsterdam',
      createdAt: '2026-12-05T10:00:00.000Z',
    };
    expect(Burrow.parse(base)).toMatchObject({ name: 'Helpdesk' });
    expect(Burrow.parse({ ...base, purpose: 'helpdesk', accent: 'amber' })).toMatchObject({
      purpose: 'helpdesk',
      accent: 'amber',
    });
  });
});
