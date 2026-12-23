import { readFileSync } from 'node:fs';
import { CATALOG_CONNECTABLE, HOST_OS_MARKS } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  BRAND_MARKS,
  brandMarkColor,
  buildLogo,
  HOME_MARKS,
  HOME_SYMBOL_PATH,
  HOME_SYMBOL_SMALL_PATH,
  homeBrandMarkName,
  isBrandMark,
  isSmallSymbol,
  renderLogoSvg,
  SYMBOL_PATH,
  SYMBOL_SMALL_PATH,
} from './index.js';

describe('buildLogo', () => {
  it('uses screen pixels for the detail while keeping the same layout size', () => {
    const logo = (pixelRatio: number) =>
      buildLogo({ product: 'home', height: 16, pixelRatio, color: 'currentColor' });
    expect(logo(2).children[0]?.attrs.d).toBe(HOME_SYMBOL_SMALL_PATH);
    expect(logo(3).children[0]?.attrs.d).toBe(HOME_SYMBOL_PATH);
    expect(logo(3).attrs).toEqual(logo(2).attrs);
  });

  it('uses the small symbol at 32px and below', () => {
    expect(isSmallSymbol(32)).toBe(true);
    expect(isSmallSymbol(33)).toBe(false);
    for (const [product, full, small] of [
      ['whombat', SYMBOL_PATH, SYMBOL_SMALL_PATH],
      ['home', HOME_SYMBOL_PATH, HOME_SYMBOL_SMALL_PATH],
    ] as const) {
      for (const variant of ['symbol', 'lockup'] as const) {
        const render = (height: number) =>
          renderLogoSvg(buildLogo({ product, variant, height, color: '#2b221d' }));
        expect(render(32)).toContain(small);
        expect(render(33)).toContain(full);
        expect(render(33)).toContain('fill-rule="evenodd"');
        const name = product === 'home' ? 'whombat-home' : 'whombat';
        const stem = variant === 'symbol' ? 'symbol' : 'logo-horizontal';
        const file = new URL(`../assets/svg/${name}-${stem}-ink.svg`, import.meta.url);
        expect(readFileSync(file, 'utf8')).toBe(render(variant === 'symbol' ? 92 : 112.5));
      }
    }
  });
});

describe('marks', () => {
  it('draw every server mark the contracts can answer (CT-399, MK-01)', () => {
    expect(HOST_OS_MARKS.filter((m) => !isBrandMark(m))).toEqual([]);
  });

  it('draw every connections catalog entry (MK-02)', () => {
    expect(CATALOG_CONNECTABLE.map((e) => e.id).filter((id) => !isBrandMark(id))).toEqual([]);
  });

  it('resolves smart-home vendor slugs cleanly and returns null for unknown brands', () => {
    expect(HOME_MARKS.filter((m) => !isBrandMark(m))).toEqual([]);
    expect(homeBrandMarkName('shelly')).toBe('shelly');
    expect(homeBrandMarkName('victron')).toBe('victron');
    expect(homeBrandMarkName('victron-evcs')).toBe('victron_evcs');
    expect(homeBrandMarkName(null, 'charger')).toBe('victron');
    expect(homeBrandMarkName('home-assistant')).toBe('homeassistant');
    expect(homeBrandMarkName('philips-hue')).toBe('philips_hue');
    expect(homeBrandMarkName('sonos')).toBe('sonos');
    expect(homeBrandMarkName('menerga')).toBe('menerga');
    expect(homeBrandMarkName('unknown-vendor')).toBeNull();
  });

  it('draws Ubiquiti’s mark for UniFi Protect, whichever of its names a Home box says', () => {
    for (const slug of ['ubiquiti', 'unifi', 'unifi-protect'])
      expect(homeBrandMarkName(slug)).toBe('unifi_protect');
  });

  it('gives a maker’s own colour, and none for a mark that follows the text', () => {
    expect(brandMarkColor('philips_hue')).toBe('#0065D3');
    expect(brandMarkColor('unifi_protect')).toBe('#0559C9');
    expect(brandMarkColor('matter')).toBeNull();
    for (const mark of BRAND_MARKS) expect(brandMarkColor(mark) ?? '#ABCDEF').toMatch(/^#[\dA-F]{6}$/);
  });

  it('draws six makers without their written consent, and keeps the terms of each', () => {
    const sources = readFileSync(new URL('../assets/marks/SOURCES.md', import.meta.url), 'utf8');
    const from = sources.indexOf('## Drawn without the maker’s written consent');
    const part = sources.slice(from, sources.indexOf('## Not drawn'));
    expect(from).toBeGreaterThan(0);
    for (const [slug, mark, terms] of [
      ['knx', 'knx', 'https://www.knx.org/legal-notice'],
      ['solaredge', 'solaredge', 'https://www.solaredge.com/en/terms-and-conditions'],
      ['denonavr', 'denon', 'https://www.denon.com/en-us/support/terms-of-use.html'],
      ['marantz', 'marantz', 'https://www.marantz.com/en-us/support/terms-of-use.html'],
      ['heos', 'heos', 'https://www.denon.com/en-us/support/terms-of-use.html'],
      ['motion-blinds', 'motion_blinds', 'https://motionblinds.com/disclaimer'],
      ['motion_blinds', 'motion_blinds', 'https://motionblinds.com/disclaimer'],
    ] as const) {
      expect(homeBrandMarkName(slug), slug).toBe(mark);
      expect(sources).toContain(`| \`${mark}.svg\` |`);
      expect(part).toContain(`\`${mark}.svg\``);
      expect(part).toContain(`<${terms}>`);
    }
  });

  it('tells a Marantz receiver from a Denon by what it is called', () => {
    const named = (called: string | null, brand = 'denonavr') => homeBrandMarkName(brand, null, called);
    expect(named(null)).toBe('denon');
    // What a box says of one it found: its own name for it starts with the driver's.
    expect(named('Marantz AV8805 Denonavr 1')).toBe('marantz');
    expect(named('Denon AVR-X2700H')).toBe('denon');
    expect(named('Marantz AV8805 Denon AVR-X2700H')).toBe('denon');
    expect(named(null, 'av-receiver')).toBeNull();
    expect(named('Marantz AV8805', 'av-receiver')).toBe('marantz');
    expect(named('Marantz', 'sonos')).toBe('sonos');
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
