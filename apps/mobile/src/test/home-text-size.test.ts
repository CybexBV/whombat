/** Whombat Home's text in the phone app is at least 12: labels, badges and a chart's hours too. */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const SRC = new URL('../', import.meta.url);
const FILES = (['screens/homeBox', 'homeBoxApp'] as const).flatMap((dir) =>
  (readdirSync(new URL(`${dir}/`, SRC), { recursive: true }) as string[])
    .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))
    .map((f) => `${dir}/${f}`),
);

/** The sizes under 12 on every `<Text>` and `<SvgText>`, read from its opening tag. */
function tooSmall(source: string): string[] {
  return [...source.matchAll(/<(?:Svg)?Text\b/g)].flatMap((m) => {
    let depth = 0;
    let end = m.index;
    for (; end < source.length; end++) {
      if (source[end] === '{') depth++;
      else if (source[end] === '}') depth--;
      else if (source[end] === '>' && depth === 0) break;
    }
    const size = /\b(?:size|fontSize)=\{([^}]*)\}/.exec(source.slice(m.index, end))?.[1] ?? '';
    const small = [...size.matchAll(/(?<![\w.])\d+(?:\.\d+)?/g)].filter(
      (n) => Number(n[0]) > 6 && Number(n[0]) < 12,
    );
    return small.length ? [`size={${size}}`] : [];
  });
}

describe("Home's text on the phone", () => {
  it('finds a size that is too small', () => {
    expect(
      tooSmall('<Text size={small ? 11 : 14} onPress={() => 1}>a</Text><SvgText fontSize={12} />'),
    ).toHaveLength(1);
  });

  it('is at least 12', () => {
    expect(FILES.length).toBeGreaterThan(0);
    expect(
      FILES.flatMap((f) => tooSmall(readFileSync(new URL(f, SRC), 'utf8')).map((s) => `${f}: ${s}`)),
    ).toEqual([]);
  });
});
