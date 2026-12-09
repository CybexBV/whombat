import { describe, expect, it } from 'vitest';
import { threadPreview, withoutDrawnBlocks } from './conversation.js';

describe('a list row’s preview of a message', () => {
  it('reads a link as its words and a bare address without its scheme', () => {
    expect(threadPreview('The cleanup is ready in [PR 69](https://github.com/acme/shop/pull/69).')).toBe(
      'The cleanup is ready in PR 69.',
    );
    expect(threadPreview('See [the docs](https://example.com/a_(b)) and https://www.example.com/x')).toBe(
      'See the docs and example.com/x',
    );
    expect(threadPreview('![A chart](https://example.com/c.png) of the week')).toBe('A chart of the week');
  });

  it('goes on into the next lines, without Markdown marks', () => {
    expect(threadPreview('**Done.**\n\n- `main` is pushed\n- 2 tests added\n\n> as asked')).toBe(
      'Done. main is pushed 2 tests added as asked',
    );
    expect(threadPreview('## Result\n1. my_app.py is _fixed_\n```sh\npnpm check\n```')).toBe(
      'Result my_app.py is fixed pnpm check',
    );
    expect(threadPreview('| Name | Size |\n|---|---|\n| a | 1 |')).toBe('Name Size a 1');
  });

  it('leaves out a chart, an SVG or a diagram it draws, and keeps other code', () => {
    const chart = '<style>.b{fill:var(--chart-1)}</style>\n<svg viewBox="0 0 10 10"><rect class="b"/></svg>';
    expect(threadPreview(`Saved **€10.52** today.\n\n\`\`\`html\n${chart}\n\`\`\`\n\nMore tomorrow.`)).toBe(
      'Saved €10.52 today. More tomorrow.',
    );
    expect(threadPreview('A plan:\n~~~mermaid\ngraph TD; A-->B\n~~~')).toBe('A plan:');
    expect(threadPreview('Logo:\n```\n<svg viewBox="0 0 1 1"></svg>\n```')).toBe('Logo:');
    // Cut off before its end (the server reads a message's first 2000 characters): the rest is the block's.
    expect(threadPreview('Today:\n```html\n<div class="chart">')).toBe('Today:');
    expect(withoutDrawnBlocks('Run it:\n```sh\npnpm check\n```')).toBe('Run it:\n```sh\npnpm check\n```');
    expect(threadPreview('```html\n<p>only a page</p>\n```')).toBe('');
  });

  it('clips at its limit and is empty without words', () => {
    const long = threadPreview('word '.repeat(80));
    expect([...long]).toHaveLength(200);
    expect(long.endsWith('…')).toBe(true);
    expect(threadPreview('abcdef', 4)).toBe('abc…');
    expect(threadPreview('  \n\n ')).toBe('');
  });
});
