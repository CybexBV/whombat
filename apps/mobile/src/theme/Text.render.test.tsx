/**
 * A mono figure's decimal comma: on Android in the sans font beside the digits, on iOS kept in DM Mono and pulled in,
 * since a run in another font there draws the whole number in that font.
 */
import { nativeFontFamilies } from '@whombat/tokens';
import { Platform } from 'react-native';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';
import { memoryStore } from '../lib/kv';
import { Text } from './Text';
import { ThemeProvider } from './theme';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const os = Platform.OS;
afterEach(() => {
  (Platform as { OS: string }).OS = os;
});

/** The mono text drawn on `platform`: its words, and the font of each run inside it. */
async function drawn(platform: 'ios' | 'android', words: string) {
  (Platform as { OS: string }).OS = platform;
  let root: ReturnType<typeof create> | null = null;
  await act(async () => {
    root = create(
      <ThemeProvider store={memoryStore()}>
        <Text size={19} weight={500} mono>
          {words}
        </Text>
      </ThemeProvider>,
    );
  });
  // The stand-in React Native draws a text as a host `Text` (src/test/native/).
  const runs = (root as unknown as ReturnType<typeof create>).root.findAll(
    (n) => (n.type as unknown) === 'Text',
  );
  const outer = runs[0] as ReactTestInstance;
  const text = (n: ReactTestInstance): string =>
    n.children.map((c) => (typeof c === 'string' ? c : text(c))).join('');
  const fontOf = (n: ReactTestInstance): string | undefined =>
    [n.props.style]
      .flat(3)
      .reduce<string | undefined>((f, s) => (s?.fontFamily as string | undefined) ?? f, undefined);
  return { text: text(outer), inner: runs.slice(1).map(fontOf) };
}

describe('a mono figure’s decimal comma', () => {
  it('stays in DM Mono on iOS, every digit with it', async () => {
    const ios = await drawn('ios', '21,8 °C');
    expect(ios.text).toBe('21,8 °C');
    // Each run inside names DM Mono itself: one that names no font, or another, turns the whole number sans there.
    expect(ios.inner.length).toBeGreaterThan(0);
    expect(ios.inner.every((f) => f === nativeFontFamilies.mono[500])).toBe(true);
  });

  it('is drawn in the sans font on Android', async () => {
    const android = await drawn('android', '21,8 °C');
    expect(android.text).toBe('21,8 °C');
    expect(android.inner).toContain(nativeFontFamilies.sans[500]);
  });
});
