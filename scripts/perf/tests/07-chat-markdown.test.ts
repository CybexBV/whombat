import { emojiOnlyCount, hasEmoji, splitEmoji } from '@whombat/core/text/emoji';
import { foldLead, leadOf } from '@whombat/core/text/fold';
import { isHtmlDocument, isHtmlPreviewable } from '@whombat/core/text/html';
import { isSvgDocument, svgImageDocument, svgImageSrc } from '@whombat/core/text/images';
import {
  codePreview,
  IncrementalMarkdownParser,
  messageBlockSpans,
  parseInline,
  parseMessage,
  plainMessageText,
  smartQuotes,
} from '@whombat/core/text/markdown';
import { describe, expect, it } from 'vitest';
import {
  codePreviewBaseline,
  emojiOnlyCountBaseline,
  foldLeadBaseline,
  isHtmlDocumentBaseline,
  isHtmlPreviewableBaseline,
  isSvgDocumentBaseline,
  leadOfBaseline,
  messageBlockSpansBaseline,
  parseInlineBaseline,
  parseMessageBaseline,
  plainMessageTextBaseline,
  smartQuotesBaseline,
  splitEmojiBaseline,
  svgImageDocumentBaseline,
  svgImageSrcBaseline,
} from '../baselines/07-chat-markdown-baseline.ts';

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
  'Dutch curly quotes “oké” — € 5 · zo’n test…',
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
  'Text symbols © ™ ↔ vs presentation ❤️ ☀️ ✅ ⭐ ©️ ®️',
  'Scottish flag 🏴󠁧󠁢󠁳󠁣󠁴󠁿 mixed with ASCII',
  `${'Long Dutch reply “met aanhalingstekens” — €12 · '.repeat(200)}👍`,
];

describe('Path 7: Integrated Chat Markdown Pipeline equivalence against original baseline', () => {
  it('matches original baseline parseMessage, parseInline, messageBlockSpans, plainMessageText, smartQuotes, leadOf, and foldLead identically', () => {
    for (const fixture of RICH_FIXTURES) {
      expect(parseMessage(fixture)).toEqual(parseMessageBaseline(fixture));
      expect(messageBlockSpans(fixture)).toEqual(messageBlockSpansBaseline(fixture));
      expect(plainMessageText(fixture)).toEqual(plainMessageTextBaseline(fixture));
      expect(smartQuotes(fixture)).toEqual(smartQuotesBaseline(fixture));
      expect(leadOf(fixture)).toEqual(leadOfBaseline(fixture));
      expect(foldLead(fixture)).toEqual(foldLeadBaseline(fixture));
      expect(parseInline(fixture)).toEqual(parseInlineBaseline(fixture));
    }
  });

  it('matches original baseline isHtmlDocument, isHtmlPreviewable, isSvgDocument, svgImageDocument, svgImageSrc, and codePreview identically', () => {
    const docs = [
      '',
      '   ',
      '<div>fragment</div>',
      '<!DOCTYPE html><html><body>hi</body></html>',
      '\uFEFF  <!-- c1 --> <!-- c2 --> <html lang="en"><body>ok</body></html>',
      '<!-- c1 --> <div>not doc</div>',
      '<svg><rect/></svg>',
      '<svg viewBox="0 0 10 10"><use xlink:href="#a"/></svg>',
      '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN"><svg></svg>',
      '<?xml version="1.0"?><!-- a --><!-- b --><svg width="1"></svg>',
      '<!DOCTYPE svg [<!ENTITY x "y">]><svg></svg>',
      '<svg>unclosed',
    ];
    for (const d of docs) {
      expect(isHtmlDocument(d)).toBe(isHtmlDocumentBaseline(d));
      expect(isHtmlPreviewable(d)).toBe(isHtmlPreviewableBaseline(d));
      expect(isSvgDocument(d)).toBe(isSvgDocumentBaseline(d));
      expect(svgImageDocument(d)).toBe(svgImageDocumentBaseline(d));
      expect(svgImageSrc(d)).toBe(svgImageSrcBaseline(d));
      for (const lang of [null, 'svg', 'html', 'htm', 'xhtml', 'mermaid', 'ts']) {
        expect(codePreview(lang, d)).toBe(codePreviewBaseline(lang, d));
      }
    }
  });

  it('matches original baseline splitEmoji and emojiOnlyCount identically including keycap, Dutch prose, and exhaustive BMP soundness', () => {
    for (const sample of EMOJI_FIXTURES) {
      const parts = splitEmoji(sample);
      expect(parts).toEqual(splitEmojiBaseline(sample));
      expect(hasEmoji(sample)).toBe(parts.some((p) => p.emoji));
      expect(emojiOnlyCount(sample)).toBe(emojiOnlyCountBaseline(sample));
      expect(emojiOnlyCount(sample, 0)).toBe(emojiOnlyCountBaseline(sample, 0));
      expect(emojiOnlyCount(sample, 5)).toBe(emojiOnlyCountBaseline(sample, 5));
    }

    // Exhaustive BMP verification: no BMP code unit (bare, with U+FE0F, or with U+20E3) can be skipped wrongly.
    for (let cp = 0; cp <= 0xffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const ch = String.fromCharCode(cp);
      const baseSplit = splitEmojiBaseline(ch);
      expect(splitEmoji(ch)).toEqual(baseSplit);
      expect(hasEmoji(ch)).toBe(baseSplit.some((p) => p.emoji));
      expect(emojiOnlyCount(ch)).toBe(emojiOnlyCountBaseline(ch));

      const withVs = `${ch}\uFE0F`;
      const vsSplit = splitEmojiBaseline(withVs);
      expect(splitEmoji(withVs)).toEqual(vsSplit);
      expect(hasEmoji(withVs)).toBe(vsSplit.some((p) => p.emoji));
      expect(emojiOnlyCount(withVs)).toBe(emojiOnlyCountBaseline(withVs));

      if (cp < 0x80) {
        for (const seq of [`${ch}\u20E3`, `${ch}\uFE0F\u20E3`]) {
          const kcSplit = splitEmojiBaseline(seq);
          expect(splitEmoji(seq)).toEqual(kcSplit);
          expect(hasEmoji(seq)).toBe(kcSplit.some((p) => p.emoji));
          expect(emojiOnlyCount(seq)).toBe(emojiOnlyCountBaseline(seq));
        }
      }
    }
  });

  it('integrated IncrementalMarkdownParser maintains 100% AST parity with baseline on every streaming chunk', () => {
    const streamCases = [
      // Late-closing </svg> retroactively collapsing multiple blocks
      'Intro paragraph\n\n<svg viewBox="0 0 10 10">\n\n# Heading inside\n\n- list item\n\n<circle r="4"/>\n</svg>\n\nAfter svg.',
      // Late-closing </html> retroactively collapsing multiple blocks
      'Before html\n\n<html>\n\n## Looks like heading\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n</html>\n\nDone.',
      // List continuing past blank lines across chunk boundaries
      '- item one\n\n- item two\n\n  - nested\n\nParagraph ends list.\n\nNext paragraph.',
      // Split CRLF across chunk boundary + table forming on later chunk
      'Line 1\r\nLine 2\r\n\r\n| Name | Val |\r\n| --- | ---: |\r\n| alpha | 1 |\r\n| beta | 2 |\r\n\r\nEnd.',
      // Unclosed fence closing late, plus apparent closing fence gaining trailing text
      'Start\n\n```ts\nconst a = 1;\n```still-code\n<svg>\n```\n\nTrailing text.',
      // Non-pipe line after a table gaining a pipe in a later chunk
      'Lead\n| A | B |\n| - | - |\n| 1 | 2 |\n3 | 4\n\nAfter.',
    ];

    for (const full of streamCases) {
      for (const chunkSize of [1, 3, 7, 19]) {
        const parser = new IncrementalMarkdownParser();
        let prefix = '';
        for (let i = 0; i < full.length; i += chunkSize) {
          const chunk = full.slice(i, i + chunkSize);
          prefix += chunk;
          const inc = parser.append(chunk);
          const expected = parseMessageBaseline(prefix);
          expect(inc).toEqual(expected);
        }
      }
    }
  });

  it('matches original baseline on vertical-tab, form-feed, NBSP, and Unicode line-separator edge cases', () => {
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
      expect(parseMessage(sample)).toEqual(parseMessageBaseline(sample));
    }
  });

  it('closes each leading comment at its first closing delimiter deterministically', () => {
    const malformedHtml = '<!-- note --> x --> <!doctype html>\n<p>hi</p>\n</html>';
    const malformedSvg = '<!-- note --> x --> <svg></svg>';
    expect(parseMessage(malformedHtml)[0]?.type).toBe('paragraph');
    expect(isSvgDocument(malformedSvg)).toBe(false);
    expect(svgImageDocument(malformedSvg)).toBeNull();
  });
});
