import { emojiOnlyCount, splitEmoji } from '@whombat/core/text/emoji';
import { foldLead } from '@whombat/core/text/fold';
import { isHtmlDocument, isHtmlPreviewable } from '@whombat/core/text/html';
import { isSvgDocument } from '@whombat/core/text/images';
import { messageBlockSpans, parseInline, parseMessage } from '@whombat/core/text/markdown';
import { describe, expect, it } from 'vitest';
import {
  emojiOnlyCountFast,
  foldLeadFast,
  IncrementalMarkdownParser,
  isHtmlDocumentFast,
  isHtmlPreviewableFast,
  isSvgDocumentFast,
  messageBlockSpansFast,
  parseInlineFast,
  parseMessageFast,
  splitEmojiFast,
} from '../prototypes/07-chat-markdown.ts';

const RICH_FIXTURES: readonly string[] = [
  '',
  '   ',
  'Simple plain ASCII message.',
  'Quotes: "hello", \'world\', don\'t, \'90s, ("nested"), —"dash".',
  'Nested **bold and *italic* and ~~strike~~** and `code with *stars*` and ``double `tick` code``.',
  'Snake_case_name and _italic_ and __bold__ and ___triple___ and ***bold-em***.',
  'Unmatched *a *b *c *d *e and **x **y and _u _v _w and ~~s ~~t.',
  'Backticks with emphasis: *foo `bar` baz* and *foo `bar* baz` end*.',
  'Escapes: \\*not em\\* \\[not link](https://example.com) \\@Alice \\`not code\\`.',
  'Links: [Example](https://example.com/wiki/Rust_(language)) and bare https://example.com/a(b).',
  'Mentions: @Alice met @Bob at alice@example.com and @Über.',
  'Images: ![alt text](https://example.com/pic.png) ![bad](javascript:alert(1))',
  '# Heading 1\n## Heading 2 ##\n###### Heading 6\n---',
  'Paragraph line 1\nParagraph line 2\n| Col A | Col B | Col C |\n| :--- | :---: | ---: |\n| 1 | `a\\|b` | **c** |\n| 2 | x | y |',
  'Paragraph interrupted by list\n- item one\n- item two\n  - nested a\n  - nested b\n\n- item three after blank line',
  '- [ ] todo item\n- [x] done item\n- plain item\n\n1. ordered one\n2. ordered two',
  '> Outer quote\n> > Inner quote\n> Back to outer\n\nAfter quote.',
  '```ts\nconst x = 1;\n```\n\n~~~html\n<div>hi</div>\n~~~',
  '```svg\n<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>\n```',
  '```mermaid\ngraph TD; A-->B;\n```',
  '<?xml version="1.0"?>\n<!-- note -->\n<svg viewBox="0 0 10 10">\n<rect width="10" height="10"/>\n</svg>',
  '<!DOCTYPE html>\n<html>\n<head><title>Demo</title></head>\n<body><p>Hello</p></body>\n</html>',
  '<!-- leading --> <html>\n<body>hi</body>\n</html>',
  '<html>\nNo closing tag so this stays plain text.',
  '<!DOCTYPE html>\nNo closing tag runs to end of message.',
  'CRLF\r\nLine two\r\n\r\n- item 1\r\n- item 2\r\n',
  'Long paragraph with many sentences. '.repeat(25) + '\n\nSecond paragraph after lead. '.repeat(15),
  '# Report Title\n\n' +
    'First sentence e.g. foo and i.e. bar stays together. '.repeat(8) +
    'Next sentence starts uppercase! ' +
    'More trailing details here.\n\n' +
    'Follow-up section with extra commentary. '.repeat(12),
  'Intro caption with lots of words. '.repeat(25) +
    '\n\n```svg\n<svg><circle r="3"/></svg>\n```\n\n' +
    'Trailing explanation after drawing. '.repeat(15),
];

const EMOJI_FIXTURES: readonly string[] = [
  '',
  '   ',
  'Pure ASCII text 123 # * !',
  '👍',
  '👍 ❤️ 😂',
  '👍 ❤️ 😂 🎉',
  'ok 👍',
  '1\uFE0F\u20E3',
  '1\u20E3',
  '#\uFE0F\u20E3 *\uFE0F\u20E3 9\uFE0F\u20E3',
  'Keycaps 1\uFE0F\u20E3 and 2\u20E3 inside text',
  'Flags 🇳🇱 🇺🇸 🇯🇵',
  'ZWJ 👩‍💻 🧑‍💻 👨‍👩‍👧‍👦 and skin tone 👍🏽',
  'Text symbols © ™ ↔ vs presentation ❤️ ☀️ ✅ ⭐',
  'Scottish flag 🏴󠁧󠁢󠁳󠁣󠁴󠁿 mixed with ASCII',
];

describe('Path 7: Chat Markdown Pipeline equivalence', () => {
  it('matches parseMessage, parseInline, messageBlockSpans, and foldLead identically across rich fixtures', () => {
    for (const fixture of RICH_FIXTURES) {
      expect(parseMessageFast(fixture)).toEqual(parseMessage(fixture));
      expect(messageBlockSpansFast(fixture)).toEqual(messageBlockSpans(fixture));
      expect(foldLeadFast(fixture)).toEqual(foldLead(fixture));
      expect(parseInlineFast(fixture)).toEqual(parseInline(fixture));
    }
  });

  it('matches isHtmlDocument, isHtmlPreviewable, and isSvgDocument identically', () => {
    const docs = [
      '',
      '   ',
      '<div>fragment</div>',
      '<!DOCTYPE html><html><body>hi</body></html>',
      '\uFEFF  <!-- c1 --> <!-- c2 --> <html lang="en"><body>ok</body></html>',
      '<!-- c1 --> <div>not doc</div>',
      '<svg><rect/></svg>',
      '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN"><svg></svg>',
      '<?xml version="1.0"?><!-- a --><!-- b --><svg width="1"></svg>',
      '<!DOCTYPE svg [<!ENTITY x "y">]><svg></svg>',
      '<svg>unclosed',
    ];
    for (const d of docs) {
      expect(isHtmlDocumentFast(d)).toBe(isHtmlDocument(d));
      expect(isHtmlPreviewableFast(d)).toBe(isHtmlPreviewable(d));
      expect(isSvgDocumentFast(d)).toBe(isSvgDocument(d));
    }
  });

  it('matches splitEmoji and emojiOnlyCount identically including ASCII-leading keycap emoji', () => {
    for (const sample of EMOJI_FIXTURES) {
      expect(splitEmojiFast(sample)).toEqual(splitEmoji(sample));
      expect(emojiOnlyCountFast(sample)).toBe(emojiOnlyCount(sample));
    }
  });

  it('7b IncrementalMarkdownParser maintains 100% AST parity on every streaming chunk', () => {
    const streamCases = [
      // Late-closing </svg> retroactively collapsing multiple blocks
      'Intro paragraph\n\n<svg viewBox="0 0 10 10">\n\n# Heading inside\n\n- list item\n\n<circle r="4"/>\n</svg>\n\nAfter svg.',
      // Late-closing </html> retroactively collapsing multiple blocks
      'Before html\n\n<html>\n\n## Looks like heading\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n</html>\n\nDone.',
      // List continuing past blank lines across chunk boundaries
      '- item one\n\n- item two\n\n  - nested\n\nParagraph ends list.\n\nNext paragraph.',
      // Split CRLF across chunk boundary + table forming on later chunk
      'Line 1\r\nLine 2\r\n\r\n| Name | Val |\r\n| --- | ---: |\r\n| alpha | 1 |\r\n| beta | 2 |\r\n\r\nEnd.',
      // Unclosed fence closing late
      'Start\n\n```ts\nconst a = 1;\n<svg>\n```\n\nTrailing text.',
    ];

    for (const full of streamCases) {
      for (const chunkSize of [1, 3, 7, 19]) {
        const parser = new IncrementalMarkdownParser();
        let prefix = '';
        for (let i = 0; i < full.length; i += chunkSize) {
          const chunk = full.slice(i, i + chunkSize);
          prefix += chunk;
          const inc = parser.append(chunk);
          const expected = parseMessage(prefix);
          expect(inc).toEqual(expected);
        }
      }
    }
  });

  it('matches production on vertical-tab, form-feed, NBSP, and Unicode line-separator edge cases', () => {
    const edgeCases = [
      'para1\n\f\npara2',
      'para1\n\v\npara2',
      'para1\n\u00a0\npara2',
      '<!--\u2028--> <!doctype html>\n<p>hi</p>\n</html>',
      '<!--\u2029--> <html lang="en">\n</html>',
      '```js\ncode\n```\u00a0',
      '  \t<!doctype html>\n<p>ok</p>\n</html>',
    ];
    for (const sample of edgeCases) {
      expect(parseMessageFast(sample)).toEqual(parseMessage(sample));
    }
  });

  it('closes each leading comment at its first closing delimiter deterministically', () => {
    // A linear HTML/SVG preamble scanner stops each leading comment at its first `-->`,
    // so stray text before a later `-->` keeps the message classified as ordinary prose.
    const malformedHtml = '<!-- note --> x --> <!doctype html>\n<p>hi</p>\n</html>';
    const malformedSvg = '<!-- note --> x --> <svg></svg>';
    expect(parseMessageFast(malformedHtml)[0]?.type).toBe('paragraph');
    expect(isSvgDocumentFast(malformedSvg)).toBe(false);
  });
});
