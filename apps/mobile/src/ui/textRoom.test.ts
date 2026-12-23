import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { buttonWidth, fitsBeside, LETTERS, textWidth, widestWord } from './textRoom';

/** A font file's own width for a character, in thousandths of the size (`cmap` format 4 and `hmtx`). */
function widths(file: string) {
  const font = readFileSync(file);
  const table: Record<string, number> = {};
  for (let i = 0; i < font.readUInt16BE(4); i++) {
    const at = 12 + i * 16;
    table[font.toString('latin1', at, at + 4)] = font.readUInt32BE(at + 8);
  }
  const { head = 0, hhea = 0, cmap = 0, hmtx = 0 } = table;
  let map = 0;
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const at = cmap + font.readUInt32BE(cmap + 8 + i * 8);
    if (font.readUInt16BE(at) === 4) map = at;
  }
  const twice = font.readUInt16BE(map + 6);
  return (code: number) => {
    for (let s = 0; s < twice; s += 2) {
      if (code > font.readUInt16BE(map + 14 + s)) continue;
      const start = font.readUInt16BE(map + 16 + twice + s);
      const offset = map + 16 + twice * 3 + s;
      const range = font.readUInt16BE(offset);
      const base = range ? font.readUInt16BE(offset + range + (code - start) * 2) : code;
      const glyph = (base + font.readUInt16BE(map + 16 + twice * 2 + s)) & 0xffff;
      const last = font.readUInt16BE(hhea + 34) - 1;
      return (font.readUInt16BE(hmtx + Math.min(glyph, last) * 4) * 1000) / font.readUInt16BE(head + 18);
    }
    return 0;
  };
}

it('has the letters of the app’s font, as wide as its boldest', () => {
  const folder = createRequire(import.meta.url)
    .resolve('@expo-google-fonts/bricolage-grotesque/package.json')
    .replace('package.json', '');
  const fonts = ['400Regular', '500Medium', '600SemiBold', '700Bold'].map((name) =>
    widths(`${folder}${name}/BricolageGrotesque_${name}.ttf`),
  );
  expect(LETTERS).toEqual(
    Array.from({ length: 95 }, (_, i) => Math.ceil(Math.max(...fonts.map((width) => width(32 + i))) / 10)),
  );
});

describe('what fits beside a button', () => {
  it('measures the piece that can’t be broken', () => {
    expect(widestWord('SolarEdge-omvormer', 16)).toBe(
      Math.max(textWidth('SolarEdge-', 16), textWidth('omvormer', 16)),
    );
    // A number after a hyphen stays with it, and an accent takes no room of its own.
    expect(widestWord('HWE-1', 16)).toBe(textWidth('HWE-1', 16));
    expect(textWidth('één', 16)).toBe(textWidth('een', 16));
  });

  it('never leaves the longest word less than its width, at any width or text size', () => {
    const words = [{ text: 'HomeWizard', size: 16 }];
    for (const width of [320, 360, 368, 390, 411, 430])
      for (const scale of [1, 1.15, 1.3, 1.6]) {
        const end = buttonWidth('Alles toevoegen', scale);
        const row = { inset: 58, lead: 56, end, words };
        const room = width - 58 - 56 - 12 - end;
        if (fitsBeside(width, scale, row)) expect(room).toBeGreaterThan(textWidth('HomeWizard', 16) * scale);
        else expect(room).toBeLessThan(textWidth('HomeWizard', 16) * 1.05 * scale);
      }
  });

  it('gives a long note the whole row', () => {
    const row = {
      inset: 58,
      lead: 56,
      end: buttonWidth('Connect', 1),
      words: [{ text: 'WLED light', size: 16 }],
    };
    expect(fitsBeside(360, 1, row)).toBe(true);
    const note = {
      text: 'Home found a matching connector. New downloads need Whombat Link first.',
      size: 14,
    };
    expect(fitsBeside(360, 1, { ...row, words: [...row.words, note] })).toBe(false);
  });
});
