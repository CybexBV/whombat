/** Whombat Home's text on the web is at least 12px: labels, counts and a chart's hours too. */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const FEATURES = resolve(import.meta.dirname, '..');
const HOME = ['homeAccess', 'homeBox', 'homeBoxApp', 'homeCharger', 'homeDashboards', 'homeEnergy'];

/** Every size a stylesheet writes in px or rem that is under 12px; 0 hides a word beside its icon. */
function tooSmall(css: string): string[] {
  return [...css.matchAll(/^\s*(?:--type-[\w-]+|font|font-size):([^;]+);/gm)].flatMap((m) => {
    const size = /(?<![\w.])(\d*\.?\d+)(px|rem)\b/.exec(m[1] as string);
    const px = size ? Number(size[1]) * (size[2] === 'rem' ? 16 : 1) : 12;
    return px > 0 && px < 12 ? [m[0].trim()] : [];
  });
}

describe("Home's text on the web", () => {
  it('finds a size that is too small', () => {
    expect(
      tooSmall(
        '.a {\n  font: 500 0.6875rem / 1.4 var(--font-mono);\n  font-size: 11.5px;\n  font-size: 12px;\n}',
      ),
    ).toHaveLength(2);
  });

  it.each(HOME)('is at least 12px in %s', (dir) => {
    const folder = join(FEATURES, dir);
    const sheets = readdirSync(folder).filter((f) => f.endsWith('.css'));
    expect(sheets.length).toBeGreaterThan(0);
    expect(
      sheets.flatMap((f) => tooSmall(readFileSync(join(folder, f), 'utf8')).map((line) => `${f}: ${line}`)),
    ).toEqual([]);
  });
});
