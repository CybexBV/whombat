import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@bsky.app/react-native-uitextview', () => ({
  UITextView: ({ children, ...props }: Record<string, unknown> & { children?: ReactNode }) =>
    createElement('Text', props, children),
}));
vi.mock('react-native-gesture-handler', () => ({
  Gesture: { Native: () => ({}) },
  GestureDetector: ({ children }: { children?: ReactNode }) => children ?? null,
}));
vi.mock('mermaid/dist/mermaid.min.js', () => ({ default: '' }));
vi.mock('react-native-webview', () => ({
  WebView: (props: Record<string, unknown>) => createElement('WebView', props),
}));
vi.mock('../navigation/hooks', () => ({
  useOpenUrl: () => vi.fn(),
}));
vi.mock('./haptics', () => ({ haptic: vi.fn() }));

import { largeEmojiSize } from '../data/emojiText';
import { renderOnPhone } from '../test/render';
import { RichText } from './rich';

const STREAM_REPLY = [
  '## Cluster update 👍',
  '',
  'Checked **web-1** (`10.100.0.10`) for @Alice — "all green", step 1️⃣ & 👩‍💻 done.',
  '',
  '| Host | CPU | Mem |',
  '| :--- | ---: | :---: |',
  '| web-1 | 12% | `48%` |',
  '| web-2 | **19%** | 51% |',
  '',
  '- [x] Verified backups',
  '- [ ] Archive report',
  '',
  '> Quoted note with _italic_ and ~~stale~~ text.',
  '',
  '```ts',
  'export const ok = true;',
  '```',
].join('\n');

describe('mobile RichText formatting, tables, emoji, and streaming', () => {
  it('renders headings, formatting, tables, task lists, quotes, code, and emoji identically when streamed chunk by chunk', async () => {
    const streamed = await renderOnPhone(
      <RichText text="" color="#111" accentColor="#2563eb" codeBackground="#eee" />,
    );
    const direct = await renderOnPhone(
      <RichText text={STREAM_REPLY} color="#111" accentColor="#2563eb" codeBackground="#eee" />,
    );
    try {
      let prefix = '';
      for (let i = 0; i < STREAM_REPLY.length; i += 19) {
        prefix += STREAM_REPLY.slice(i, i + 19);
        await streamed.rerender(
          <RichText text={prefix} color="#111" accentColor="#2563eb" codeBackground="#eee" />,
        );
      }

      expect(streamed.texts()).toEqual(direct.texts());
      expect(streamed.texts().join('\n')).toContain('Cluster update 👍');
      expect(streamed.texts().join('\n')).toContain('1️⃣');
      expect(streamed.texts().join('\n')).toContain('👩‍💻');
      expect(streamed.texts().join('\n')).toContain('web-1');
      expect(streamed.texts().join('\n')).toContain('48%');

      const tables = streamed.all('ScrollView').filter((n) => n.props.accessibilityLabel === 'Table');
      expect(tables).toHaveLength(1);
      const checkboxes = streamed.all('View').filter((n) => n.props.accessibilityRole === 'checkbox');
      expect(checkboxes.map((c) => c.props.accessibilityState?.checked)).toEqual([true, false]);

      // Shrinking back (as when folding a reply) resets cleanly.
      await streamed.rerender(
        <RichText text="## Cluster update 👍" color="#111" accentColor="#2563eb" codeBackground="#eee" />,
      );
      expect(streamed.texts()).toEqual(['Cluster update 👍']);
    } finally {
      await streamed.unmount();
      await direct.unmount();
    }
  });

  it('sizes emoji-only messages large and falls back to normal body size when prose streams after them', async () => {
    const emojiText = '👍 🎉';
    const phone = await renderOnPhone(
      <RichText text={emojiText} color="#111" accentColor="#2563eb" {...largeEmojiSize(emojiText)} />,
    );
    try {
      const first = phone.all('Text')[0];
      expect((first?.props.style as { fontSize?: number } | undefined)?.fontSize).toBe(34);

      const prose = '👍 🎉 All checks passed.';
      await phone.rerender(
        <RichText text={prose} color="#111" accentColor="#2563eb" {...largeEmojiSize(prose)} />,
      );
      const second = phone.all('Text')[0];
      expect((second?.props.style as { fontSize?: number } | undefined)?.fontSize).toBe(15.5);
    } finally {
      await phone.unmount();
    }
  });

  it('handles late-closing raw SVG across chunk boundaries cleanly', async () => {
    const full = [
      'Chart below:',
      '',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">',
      '',
      '# Not a heading',
      '',
      '<circle r="4"/>',
      '</svg>',
      '',
      'Done.',
    ].join('\n');

    const streamed = await renderOnPhone(<RichText text="" color="#111" accentColor="#2563eb" />);
    const direct = await renderOnPhone(<RichText text={full} color="#111" accentColor="#2563eb" />);
    try {
      let prefix = '';
      for (let i = 0; i < full.length; i += 13) {
        prefix += full.slice(i, i + 13);
        await streamed.rerender(<RichText text={prefix} color="#111" accentColor="#2563eb" />);
      }
      expect(streamed.texts()).toEqual(direct.texts());
    } finally {
      await streamed.unmount();
      await direct.unmount();
    }
  });
});
