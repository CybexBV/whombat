import { readFileSync } from 'node:fs';
import { CATALOG_CONNECTABLE, HOST_OS_MARKS } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  BRAND_MARKS,
  buildLogo,
  HOME_MARKS,
  homeBrandMarkName,
  isBrandMark,
  isSmallSymbol,
  renderLogoSvg,
  SYMBOL_SMALL_PATH,
} from './index.js';

describe('buildLogo', () => {
  it('uses the small symbol at 32px and below', () => {
    expect(isSmallSymbol(32)).toBe(true);
    expect(isSmallSymbol(33)).toBe(false);
    const small = renderLogoSvg(buildLogo({ height: 16, color: '#2b221d' }));
    expect(small).toContain(SYMBOL_SMALL_PATH);
    expect(small).not.toContain('<mask');
    const full = renderLogoSvg(buildLogo({ height: 64, color: '#2b221d', idPrefix: 'x' }));
    expect(full).toContain('<mask id="x-mask" maskUnits="userSpaceOnUse"');
    expect(full).toContain('mask="url(#x-mask)"');
  });
});

describe('marks', () => {
  it('draw every server mark the contracts can answer (CT-399, MK-01)', () => {
    expect(HOST_OS_MARKS.filter((m) => !isBrandMark(m))).toEqual([]);
  });

  it('draw every connections catalog entry (MK-02)', () => {
    expect(CATALOG_CONNECTABLE.map((e) => e.id).filter((id) => !isBrandMark(id))).toEqual([]);
  });

  it('resolves smart-home vendor slugs cleanly and returns null for unknown or trademark-restricted brands', () => {
    expect(HOME_MARKS.filter((m) => !isBrandMark(m))).toEqual([]);
    expect(homeBrandMarkName('shelly')).toBe('shelly');
    expect(homeBrandMarkName('victron')).toBe('victron');
    expect(homeBrandMarkName('victron-evcs')).toBe('victron_evcs');
    expect(homeBrandMarkName(null, 'charger')).toBe('victron');
    expect(homeBrandMarkName('home-assistant')).toBe('homeassistant');
    expect(homeBrandMarkName('philips-hue')).toBe('philips_hue');
    expect(homeBrandMarkName('sonos')).toBe('sonos');
    expect(homeBrandMarkName('knx')).toBeNull();
    expect(homeBrandMarkName('menerga')).toBeNull();
    expect(homeBrandMarkName('unknown-vendor')).toBeNull();
  });

  it('draws no Home Connect mark, whose maker allows its logo only with written consent, and keeps the evidence', () => {
    expect(BRAND_MARKS.filter((m) => /home_?connect/i.test(m))).toEqual([]);
    for (const slug of ['home_connect', 'home-connect', 'homeconnect', 'Home Connect']) {
      expect(homeBrandMarkName(slug)).toBeNull();
      expect(homeBrandMarkName(null, slug)).toBeNull();
    }
    const sources = readFileSync(new URL('../assets/marks/SOURCES.md', import.meta.url), 'utf8');
    const notDrawn = sources.slice(sources.indexOf('## Not drawn'));
    expect(notDrawn).toContain('**Home Connect**');
    expect(notDrawn).toContain('<https://developer.home-connect.com/developer_agreement>');
    expect(notDrawn).toContain('<https://developer.home-connect.com/how_it_works>');
    // Nothing under “Not drawn” is a mark file, so the licence notices never take it for one.
    expect(notDrawn).not.toMatch(/^\| `/m);
  });
});
