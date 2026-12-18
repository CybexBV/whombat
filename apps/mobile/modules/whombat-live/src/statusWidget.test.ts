import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { WIDGET_EMPTY_COPY, widgetEmptyCopy } from '@whombat/client';
import { fixedColors, themeColors } from '@whombat/tokens';
import { describe, expect, it } from 'vitest';
import {
  createStatusWidgetQueue,
  type StatusWidgetPayload,
  shouldClearStatusWidget,
  statusWidgetLabels,
} from './statusWidget';

const require = createRequire(import.meta.url);
const ROOT = join(__dirname, '..');

function parseAndroidColors(filePath: string): Record<string, string> {
  const xml = readFileSync(filePath, 'utf8');
  return Object.fromEntries(
    [...xml.matchAll(/<color name="([^"]+)">([^<]+)<\/color>/g)].map((m) => [
      m[1] as string,
      (m[2] as string).toLowerCase(),
    ]),
  );
}

function rgbaToAndroidHex(rgba: string): string {
  const m = /^rgba\((\d+),(\d+),(\d+),([.\d]+)\)$/.exec(rgba.replace(/\s+/g, ''));
  if (!m) throw new Error(`Expected rgba(...): ${rgba}`);
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  const alpha = Math.round(Number(m[4]) * 255);
  return `#${hex(alpha)}${hex(Number(m[1]))}${hex(Number(m[2]))}${hex(Number(m[3]))}`;
}

function parseSwiftPalette(filePath: string): Record<string, { light: string; dark: string }> {
  const swift = readFileSync(filePath, 'utf8');
  return Object.fromEntries(
    [
      ...swift.matchAll(/static let (\w+) = Color\(light: 0x([0-9A-Fa-f]{6}), dark: 0x([0-9A-Fa-f]{6})\)/g),
    ].map((m) => [
      m[1] as string,
      { light: `#${(m[2] as string).toLowerCase()}`, dark: `#${(m[3] as string).toLowerCase()}` },
    ]),
  );
}

it('gives the native redraws date templates with their placeholders, in Dutch too', () => {
  for (const locale of ['en-GB', 'nl-NL']) {
    const labels = statusWidgetLabels(locale);
    expect(labels.asOfTemplate).toContain('{when}');
    expect(labels.asOfYesterdayTemplate).toContain('{clock}');
  }
});

describe('home-screen status widget tokens and copy', () => {
  it('mirrors @whombat/tokens in Android light and dark colors.xml', () => {
    const light = parseAndroidColors(join(ROOT, 'android/src/main/res/values/colors.xml'));
    const dark = parseAndroidColors(join(ROOT, 'android/src/main/res/values-night/colors.xml'));
    for (const [themeName, actual] of [
      ['light', light],
      ['dark', dark],
    ] as const) {
      const tokens = themeColors[themeName];
      expect(actual).toEqual({
        whombat_widget_bg: tokens.bg,
        whombat_widget_border: rgbaToAndroidHex(tokens.line),
        whombat_widget_ink: tokens.ink,
        whombat_widget_mut: tokens.mut,
        whombat_widget_logo: tokens.logo,
        whombat_widget_ok: tokens.ok,
        whombat_widget_warn: tokens.warn,
        whombat_widget_bad: tokens.bad,
        whombat_widget_sf: tokens.sf,
        whombat_widget_btn: tokens.btn,
        whombat_widget_btnfg: tokens.btnfg,
      });
    }
  });

  it('mirrors @whombat/tokens in the iOS widget Palette', () => {
    // Both apps' widgets draw with it (`WidgetDesign.swift`, copied into each widget extension).
    const palette = parseSwiftPalette(join(ROOT, 'ios/widget/WidgetDesign.swift'));
    for (const key of [
      'bg',
      'sf',
      'sf2',
      'ink',
      'ink2',
      'mut',
      'logo',
      'btn',
      'btnfg',
      'ok',
      'warn',
      'bad',
    ] as const) {
      expect(palette[key]).toEqual({ light: themeColors.light[key], dark: themeColors.dark[key] });
    }
    expect(palette.progress).toEqual({ light: fixedColors.progress, dark: fixedColors.progress });
  });

  it.each([
    ['en-GB', 'values'],
    ['nl-NL', 'values-nl'],
  ])('uses the shared empty-state copy in %s on Android and iOS', (locale, folder) => {
    const xml = readFileSync(join(ROOT, `android/src/main/res/${folder}/strings.xml`), 'utf8');
    const strings = Object.fromEntries(
      [...xml.matchAll(/<string name="([^"]+)">([^<]+)<\/string>/g)].map((match) => [match[1], match[2]]),
    );
    const copy = locale === 'en-GB' ? WIDGET_EMPTY_COPY : widgetEmptyCopy(locale);
    expect(strings.whombat_widget_empty_box).toBe(copy.boxName);
    expect(strings.whombat_widget_empty_status).toBe(copy.status);
    expect(strings.whombat_widget_empty_as_of).toBe(copy.asOf);
    const swift = readFileSync(join(ROOT, 'ios/widget/WhombatStatusWidget.swift'), 'utf8');
    expect(swift).toContain(`"${copy.boxName}"`);
    expect(swift).toContain(`"${copy.status}"`);
    expect(swift).toContain(`"${copy.asOf}"`);
  });

  it('uses only Android @RemoteView tags in widget layouts', () => {
    const allowed = new Set(['FrameLayout', 'LinearLayout', 'RelativeLayout', 'ImageView', 'TextView']);
    for (const name of [
      'whombat_status_widget.xml',
      'whombat_status_widget_preview.xml',
      'whombat_home_widget.xml',
      'whombat_home_widget_preview.xml',
    ]) {
      const xml = readFileSync(join(ROOT, 'android/src/main/res/layout', name), 'utf8');
      const tags = [...xml.matchAll(/<([A-Za-z][A-Za-z0-9_.]*)\b/g)].map((m) => m[1] as string);
      expect(tags.length).toBeGreaterThan(0);
      for (const tag of tags) expect(allowed.has(tag)).toBe(true);
    }
  });

  it('keeps the iOS module and widget extension storage keys and widget kind aligned', () => {
    const moduleSwift = readFileSync(join(ROOT, 'ios/WhombatLiveModule.swift'), 'utf8');
    const widgetSwift = readFileSync(join(ROOT, 'ios/widget/WhombatStatusWidget.swift'), 'utf8');
    const homeSwift = readFileSync(join(ROOT, 'ios/widget/WhombatHomeWidget.swift'), 'utf8');
    const sharedSwift = readFileSync(join(ROOT, 'ios/WhombatLiveShared.swift'), 'utf8');
    const plugin = require('../app.plugin.cjs') as { APP_GROUP_INFO_KEY: string; PRODUCT_INFO_KEY: string };
    // The app and its widget find their App Group and product through the keys the plugin writes.
    expect(sharedSwift).toContain(`"${plugin.APP_GROUP_INFO_KEY}"`);
    expect(sharedSwift).toContain(`"${plugin.PRODUCT_INFO_KEY}"`);
    for (const swift of [moduleSwift, widgetSwift, homeSwift]) expect(swift).toContain('LiveProduct.');
    for (const [widget, shared] of [
      [widgetSwift, ['"com.whombat.live.widget.status"', '"WhombatStatusWidget"']],
      [homeSwift, ['"com.whombat.live.widget.home"', '"WhombatHomeWidget"']],
    ] as const) {
      for (const key of shared) {
        expect(moduleSwift).toContain(key);
        expect(widget).toContain(key);
      }
    }
  });

  it('words “as of” at draw time and redraws at midnight on Android and iOS', () => {
    const storeKt = readFileSync(
      join(ROOT, 'android/src/main/java/com/whombat/live/StatusWidgetStore.kt'),
      'utf8',
    );
    const providerKt = readFileSync(
      join(ROOT, 'android/src/main/java/com/whombat/live/WhombatStatusWidgetProvider.kt'),
      'utf8',
    );
    // Whombat's manifest registers the status widget's receiver (`app.plugin.cjs`) for these.
    const statusActions = (
      require('../app.plugin.cjs') as { PRODUCTS: { whombat: { receiver: { actions: string[] } } } }
    ).PRODUCTS.whombat.receiver.actions;
    const infoXml = readFileSync(
      join(ROOT, 'android/src/main/res/xml/whombat_status_widget_info.xml'),
      'utf8',
    );
    const widgetSwift = readFileSync(join(ROOT, 'ios/widget/WhombatStatusWidget.swift'), 'utf8');

    // Both keep when the status was read and word it at draw time, so “yesterday” follows the clock.
    expect(storeKt).toContain('val updatedAt: Long');

    // Android redraws at midnight via a non-waking alarm, and on clock, date and zone changes.
    expect(providerKt).toContain('AlarmManager.RTC');
    expect(providerKt).not.toContain('RTC_WAKEUP');
    expect(providerKt).toContain('Intent.ACTION_TIME_CHANGED');
    expect(providerKt).toContain('Intent.ACTION_TIMEZONE_CHANGED');
    expect(providerKt).toContain('Intent.ACTION_DATE_CHANGED');
    expect(statusActions).toContain('android.intent.action.DATE_CHANGED');
    expect(statusActions).toContain('android.intent.action.TIME_SET');
    expect(statusActions).toContain('android.intent.action.TIMEZONE_CHANGED');
    const periodMatch = /android:updatePeriodMillis="(\d+)"/.exec(infoXml);
    expect(Number(periodMatch?.[1])).toBeLessThanOrEqual(1_800_000);

    // iOS schedules timeline entries at the midnights the words change on.
    expect(widgetSwift).toContain('rolloverDates(after: now)');
  });
});

describe('createStatusWidgetQueue invalidation', () => {
  const makePayload = (
    applianceId: string,
    status: string,
    source: 'cloud' | 'community' = 'cloud',
  ): StatusWidgetPayload => ({
    applianceId,
    source,
    boxName: applianceId,
    status,
    tone: 'ok',
    timeZone: 'Europe/Amsterdam',
    updatedAt: 1_763_730_300_000,
  });

  it('drops matching writes still waiting in the native queue when a clear arrives while keeping non-matching writes', async () => {
    let stored: StatusWidgetPayload | null = null;
    const calls: string[] = [];
    let enteredFirst!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      enteredFirst = resolve;
    });
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let holdFirst = true;

    const queue = createStatusWidgetQueue(() => ({
      async setStatusWidget(json) {
        const parsed = JSON.parse(json) as StatusWidgetPayload;
        if (holdFirst) {
          holdFirst = false;
          enteredFirst();
          await firstGate;
        }
        calls.push(`set:${parsed.applianceId}:${parsed.status}`);
        stored = parsed;
      },
      async clearStatusWidget(applianceId, source) {
        calls.push(`clear:${applianceId ?? '*'}:${source ?? '*'}`);
        const filter =
          applianceId || source
            ? { ...(applianceId ? { applianceId } : {}), ...(source ? { source } : {}) }
            : undefined;
        if (shouldClearStatusWidget(stored, filter)) stored = null;
      },
    }));

    const notified: unknown[] = [];
    const unsubscribe = queue.onClearStatusWidget((filter) => notified.push(filter));

    const w1 = queue.setStatusWidget(makePayload('wb-a', 'first'));
    await firstEntered;
    const w2 = queue.setStatusWidget(makePayload('wb-a', 'stale-queued'));
    const w3 = queue.setStatusWidget(makePayload('wb-b', 'other-box', 'community'));
    const c1 = queue.clearStatusWidget('wb-a');
    releaseFirst();

    await Promise.all([w1, w2, w3, c1]);
    expect(notified).toEqual(['wb-a']);
    // w2 was cancelled before touching native storage; w3 (for wb-b) survived and wasn't wiped by wb-a's clear.
    expect(calls).toEqual(['set:wb-a:first', 'set:wb-b:other-box', 'clear:wb-a:*']);
    expect(stored).toMatchObject({ applianceId: 'wb-b', status: 'other-box' });

    unsubscribe();
  });
});
