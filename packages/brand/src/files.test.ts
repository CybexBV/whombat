import { readdirSync, readFileSync } from 'node:fs';
import { brandColors, themeColors } from '@whombat/tokens';
import { describe, expect, it } from 'vitest';
import {
  androidLauncherForegroundXml,
  androidLauncherMonochromeXml,
  androidSmallIconXml,
  brandMarkSvg,
  faviconSvg,
  webManifest,
} from './files.js';
import { SYMBOL_PATH, SYMBOL_SMALL_PATH } from './logoShapes.js';
import { BRAND_MARKS } from './marks.js';

const repoFile = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const STALE = 'stale: run `pnpm --filter @whombat/brand export-icons`';

describe('generated files', () => {
  it('keeps the smile on both Android launchers and simplifies the face for small icons', () => {
    expect(androidLauncherForegroundXml(brandColors)).toContain(SYMBOL_PATH);
    expect(androidLauncherMonochromeXml()).toContain(SYMBOL_PATH);
    expect(androidSmallIconXml()).toContain(SYMBOL_SMALL_PATH);
    expect(faviconSvg(brandColors)).toContain(SYMBOL_SMALL_PATH);
  });

  it('are committed up to date', () => {
    expect(repoFile('apps/web/public/favicon.svg'), STALE).toBe(faviconSvg(brandColors));
    expect(repoFile('apps/web/public/home-favicon.svg'), STALE).toBe(faviconSvg(brandColors, 'home'));
    expect(repoFile('apps/web/public/manifest.webmanifest'), STALE).toBe(
      webManifest({ background: themeColors.light.bg }),
    );
    const drawable = 'apps/mobile/modules/whombat-live/android/src/main/res/drawable';
    for (const product of ['home', 'whombat'] as const) {
      const prefix = product === 'home' ? 'whombat_home' : 'whombat';
      const notification = product === 'home' ? 'whombat_home_small' : 'whombat_live_small';
      expect(repoFile(`${drawable}/${notification}.xml`), STALE).toBe(androidSmallIconXml(product));
      expect(repoFile(`${drawable}/${prefix}_widget_logo.xml`), STALE).toBe(
        androidSmallIconXml(product, true),
      );
    }
    expect(repoFile('apps/mobile/assets/android/whombat_launcher_foreground.xml'), STALE).toBe(
      androidLauncherForegroundXml(brandColors),
    );
    expect(repoFile('apps/mobile/assets/android/whombat_launcher_monochrome.xml'), STALE).toBe(
      androidLauncherMonochromeXml(),
    );
  });

  it('store every mark as a file (MK-03)', () => {
    const MARKS_STALE = 'stale: run `pnpm --filter @whombat/brand export-marks`';
    const dir = new URL('../assets/marks/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.svg'));
    expect(files.sort(), MARKS_STALE).toEqual(BRAND_MARKS.map((m) => `${m}.svg`).sort());
    for (const mark of BRAND_MARKS)
      expect(readFileSync(new URL(`${mark}.svg`, dir), 'utf8'), `${mark}: ${MARKS_STALE}`).toBe(
        brandMarkSvg(mark),
      );
  });
});
