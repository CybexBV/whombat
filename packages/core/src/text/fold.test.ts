import { describe, expect, it } from 'vitest';
import { FOLD_TEXT_MIN, foldLead, LEAD_LONG, leadOf } from './fold.js';
import { messageBlockSpans, parseMessage } from './markdown.js';

/** A sentence of about 60 characters, numbered so cuts can be told apart. */
const sentence = (n: number) => `This is sentence number ${n} of a longer reply about the disks.`;
const sentences = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => sentence(from + i)).join(' ');

/** Whatever the lead, it is the text's own beginning and parses like it. */
function expectPrefix(text: string, lead: string) {
  expect(text.replace(/\r\n?/g, '\n').trim().startsWith(lead)).toBe(true);
}

describe('leadOf', () => {
  it('is the whole text when it is short', () => {
    expect(leadOf('Done. The backup ran.')).toBe('Done. The backup ran.');
    expect(foldLead('Done. The backup ran.')).toBeNull();
  });

  it('cuts one long paragraph at a sentence end near 300 characters', () => {
    const text = sentences(1, 14);
    const lead = leadOf(text);
    expectPrefix(text, lead);
    expect(lead.endsWith('disks.')).toBe(true);
    expect(lead.length).toBeGreaterThan(200);
    expect(lead.length).toBeLessThanOrEqual(360);
    expect(foldLead(text)).toBe(lead);
  });

  it('keeps a long paragraph whole when it has no sentence end to cut at', () => {
    const text = `${'word '.repeat(150).trim()}\n\n${sentences(1, 4)}`;
    expect(leadOf(text)).toBe('word '.repeat(150).trim());
  });

  it('is the first paragraph of several', () => {
    const first = 'The disk on web-1 is nearly full, so I cleared the old logs.';
    const text = `${first}\n\n${sentences(1, 6)}\n\n${sentences(7, 6)}`;
    expect(leadOf(text)).toBe(first);
    expect(foldLead(text)).toBe(first);
  });

  it('takes along what a first paragraph ending with a colon introduces', () => {
    const list = `- ${sentence(1)}\n- ${sentence(2)}\n- ${sentence(3)}`;
    const text = `There are three:\n\n${list}\n\n${sentences(4, 10)}`;
    expect(foldLead(text)).toBe(`There are three:\n\n${list}`);
    expect(leadOf(`**There are three:**\n${list}\n\n${sentence(4)}`)).toBe(`**There are three:**\n${list}`);
    // Little is left after the list: it shows whole.
    expect(
      foldLead(`There are three:\n\n- ${sentences(1, 5)}\n- ${sentences(6, 5)}\n\nMore tomorrow.`),
    ).toBeNull();
    expect(leadOf(`What changed:\n\n## Chat\n${sentence(1)}`)).toBe('What changed:');
  });

  it('stops at a list or table right under the first line', () => {
    const list = `Three things changed.\n- ${sentences(1, 4)}\n- ${sentences(5, 4)}\n- ${sentences(9, 4)}`;
    expect(leadOf(list)).toBe('Three things changed.');
    const table =
      'Release 0.330 is in Beta.\n| What | Where |\n| --- | --- |\n| Chat | web |\n| Inbox | phone |';
    expect(leadOf(table)).toBe('Release 0.330 is in Beta.');
  });

  it('folds a short reply with a table', () => {
    const text = `Release 0.330 is in Beta.\n\n| What | Where |\n| --- | --- |\n${'| Chat fold | web and phone |\n'.repeat(8)}`;
    expect(text.length).toBeLessThan(FOLD_TEXT_MIN);
    expect(foldLead(text)).toBe('Release 0.330 is in Beta.');
  });

  it('keeps headings above the first paragraph', () => {
    const text = `## What changed\nChat folds long replies now.\n\n## Why\n${sentences(1, 3)}`;
    expect(leadOf(text)).toBe('## What changed\nChat folds long replies now.');
    expect(foldLead(text)).toBe('## What changed\nChat folds long replies now.');
    expect(parseMessage(leadOf(text)).map((b) => b.type)).toEqual(['heading', 'paragraph']);
  });

  it('does not fold a short reply with a heading when little would be hidden', () => {
    expect(foldLead('## Done\nAll good.\n\nNext check tomorrow.')).toBeNull();
  });

  it('takes the first items of a list it starts with', () => {
    const items = Array.from({ length: 12 }, (_, i) => `- ${sentence(i + 1)}`);
    const text = items.join('\n');
    const lead = leadOf(text);
    expect(lead).toBe(items.slice(0, 4).join('\n'));
    expect(parseMessage(lead)[0]).toMatchObject({ type: 'list' });
    expect(foldLead(text)).toBe(lead);
  });

  it('keeps a nested item with its parent', () => {
    const text = `- ${sentence(1)}\n  - ${sentence(2)}\n- ${sentence(3)}\n${Array.from({ length: 6 }, (_, i) => `- ${sentence(i + 4)}`).join('\n')}`;
    expect(leadOf(text).split('\n').slice(0, 2)).toEqual([`- ${sentence(1)}`, `  - ${sentence(2)}`]);
  });

  it('never cuts inside a code block', () => {
    const code = '```sh\ndf -h /\n# a note. Another note.\n```';
    const text = `${code}\n\n${sentences(1, 12)}`;
    expect(leadOf(text)).toBe(text.trim());
    expect(foldLead(text)).toBeNull();
    const intro = `Run this on web-1.\n${code}\n\n${sentences(1, 12)}`;
    expect(leadOf(intro)).toBe('Run this on web-1.');
    const listed = `- Run:\n  \`\`\`sh\n  df -h\n  \`\`\`\n- ${sentences(1, 12)}`;
    expect(leadOf(listed)).toBe(listed);
  });

  it('never folds a message that is only code', () => {
    const text = `\`\`\`ts\n${'const x = 1; // a long line. Of code.\n'.repeat(30)}\`\`\``;
    expect(foldLead(text)).toBeNull();
  });

  it('cuts Dutch text at a sentence end and not after an abbreviation', () => {
    const text = [
      'De schijf van web-1 is bijna vol, dus ik heb de oude logbestanden opgeruimd en de back-up opnieuw gestart.',
      'Dat ging goed, bijv. de map met foto’s staat er weer helemaal in en de rest volgt vannacht vanzelf.',
      'Morgen kijk ik nog een keer of alles klopt en laat ik het je weten als er iets niet goed gaat.',
      'Er stonden ook nog drie oude versies van de database in de map, die heb ik laten staan.',
      'Wil je dat ik die ook opruim, of houd je ze liever nog een week als reserve?',
      'Zeg het maar, dan regel ik het meteen.',
    ].join(' ');
    const lead = leadOf(text);
    expectPrefix(text, lead);
    expect(lead.endsWith('gaat.')).toBe(true);
    expect(lead).not.toMatch(/bijv\.$/);
  });

  it('never cuts inside a link, code or bold', () => {
    const link = `[${sentences(1, 6)}](https://example.com/report)`;
    const text = `${sentence(0)} ${link} ${sentences(10, 3)}`;
    const lead = leadOf(text);
    expectPrefix(text, lead);
    // The link is either whole in the lead or not in it at all.
    expect(lead.includes('[') ? lead.includes('](https://example.com/report)') : true).toBe(true);
    const bold = `${sentence(0)} **${sentences(1, 6)}** ${sentences(10, 3)}`;
    const boldLead = leadOf(bold);
    expect((boldLead.match(/\*\*/g) ?? []).length % 2).toBe(0);
    const code = `${sentence(0)} \`${sentences(1, 6)}\` ${sentences(10, 3)}`;
    expect((leadOf(code).match(/`/g) ?? []).length % 2).toBe(0);
  });

  it('keeps a link in the lead whole', () => {
    const text = `See [the run](https://example.com/runs/1). ${sentences(1, 12)}`;
    const lead = leadOf(text);
    expect(lead.startsWith('See [the run](https://example.com/runs/1).')).toBe(true);
    expect(parseMessage(lead)[0]).toMatchObject({ type: 'paragraph' });
  });

  it('reads Windows line endings as the parser does', () => {
    const text = `First paragraph here.\r\n\r\n${sentences(1, 12)}`;
    expect(leadOf(text)).toBe('First paragraph here.');
  });

  it('does not fold when the lead is most of the text', () => {
    const text = `${sentences(1, 6)}\n\n${sentence(7)}`;
    expect(text.length).toBeGreaterThan(LEAD_LONG);
    expect(foldLead(text)).toBeNull();
  });
});

describe('a reply with a chart or a mockup', () => {
  const chart = '```mermaid\npie title Disks\n  "used" : 80\n  "free" : 20\n```';
  const page = '```html\n<!DOCTYPE html><html><body><h1>Plan</h1><p>The new page.</p></body></html>\n```';
  const svg =
    '```svg\n<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>\n```';

  it.each([
    ['a diagram', chart, chart.replace('\n```', `\n${'  %% a comment line\n'.repeat(40)}\`\`\``)],
    ['a page', page, page.replace('</body>', `${'<p>A line of the page.</p>\n'.repeat(40)}</body>`)],
    [
      'a drawing',
      svg,
      svg.replace('</svg>', `${'<rect x="1" y="1" width="2" height="2"/>\n'.repeat(40)}</svg>`),
    ],
  ])('never folds %s sent with a caption, however long the drawing', (_, block, big) => {
    expect(big.length).toBeGreaterThan(FOLD_TEXT_MIN);
    expect(parseMessage(big)[0]).toMatchObject({ type: 'code', preview: expect.any(String) });
    expect(foldLead(`Here is how the disks look.\n\n${big}`)).toBeNull();
    expect(foldLead(`## Disks\n\n${block}\n\nThe NAS is the fullest.`)).toBeNull();
  });

  it('folds long words around a drawing only after the drawing', () => {
    const text = `Here is how the disks look.\n\n${chart}\n\n${sentences(1, 8)}\n\n${sentences(9, 8)}`;
    const lead = foldLead(text) as string;
    expect(lead).toBe(`Here is how the disks look.\n\n${chart}`);
    expectPrefix(text, lead);
    expect(parseMessage(lead).at(-1)).toMatchObject({ type: 'code', preview: 'mermaid' });
  });

  it('shows a drawing that opens the reply, and every drawing before the words fold', () => {
    const opens = `${page}\n\n${sentences(1, 8)}\n\n${sentences(9, 8)}`;
    expect(foldLead(opens)).toBe(page);
    const two = `${sentences(1, 2)}\n\n${chart}\n\n${sentences(3, 2)}\n\n${svg}\n\n${sentences(5, 12)}`;
    const lead = foldLead(two) as string;
    expect(lead.endsWith(svg)).toBe(true);
    expect(lead).toContain(chart);
  });

  it('shows whole a long reply whose drawing comes last', () => {
    expect(foldLead(`${sentences(1, 8)}\n\n${sentences(9, 8)}\n\n${chart}`)).toBeNull();
  });

  it('folds as before around code that isn’t drawn', () => {
    const code = '```sh\nsystemctl restart nginx\n```';
    const text = `Restarting it fixed the page.\n\n${code}\n\n${sentences(1, 12)}`;
    expect(foldLead(text)).toBe('Restarting it fixed the page.');
  });
});

describe('messageBlockSpans', () => {
  it('gives each top-level block its lines', () => {
    const { spans } = messageBlockSpans('# Hi\nText\nmore\n\n- a\n- b\n\n```\ncode\n```\nend');
    expect(spans).toEqual([
      { type: 'heading', from: 0, to: 1 },
      { type: 'paragraph', from: 1, to: 3 },
      { type: 'list', from: 4, to: 6 },
      { type: 'code', from: 7, to: 10 },
      { type: 'paragraph', from: 10, to: 11 },
    ]);
  });

  it('says which code block a client draws', () => {
    const { spans } = messageBlockSpans(
      'Look:\n\n```mermaid\ngraph TD; A-->B\n```\n\n```ts\nconst a = 1;\n```',
    );
    expect(spans.map((s) => s.preview)).toEqual([undefined, 'mermaid', undefined]);
  });
});
