// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { type Block, parseMessage } from '@whombat/core';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { useParsedMessage } from './parsedMessage';

describe('useParsedMessage', () => {
  it('parses ordinary text, reuses committed blocks as chunks arrive, and resets on edit or shrink', () => {
    let latest: readonly Block[] = [];
    function Probe({ text }: { text: string }) {
      latest = useParsedMessage(text);
      return null;
    }

    const intro = '# Update\n\nAll checks passed.\n\n| Host | Load |\n| :--- | ---: |\n| web-1 | 12% |\n\n';
    const tail1 = 'Streaming tail';
    const tail2 = ' with **bold** and 👍.\n\n- item 1';
    const tail3 = '\n- item 2';

    const view = render(createElement(Probe, { text: intro }));
    const first = latest;
    expect(first).toEqual(parseMessage(intro));

    // Re-rendering with the exact same text returns the identical array reference.
    view.rerender(createElement(Probe, { text: intro }));
    expect(latest).toBe(first);

    // Growing chunk by chunk promotes to incremental parsing and keeps committed blocks stable.
    view.rerender(createElement(Probe, { text: intro + tail1 }));
    const second = latest;
    expect(second).toEqual(parseMessage(intro + tail1));

    view.rerender(createElement(Probe, { text: intro + tail1 + tail2 }));
    const third = latest;
    expect(third).toEqual(parseMessage(intro + tail1 + tail2));
    expect(third[0]).toBe(second[0]);
    expect(third[1]).toBe(second[1]);

    view.rerender(createElement(Probe, { text: intro + tail1 + tail2 + tail3 }));
    const fourth = latest;
    expect(fourth).toEqual(parseMessage(intro + tail1 + tail2 + tail3));
    expect(fourth[0]).toBe(third[0]);
    expect(fourth[1]).toBe(third[1]);
    expect(fourth[2]).toBe(third[2]);

    // Late-closing HTML collapses earlier tentative blocks cleanly.
    const htmlPrefix = 'Note\n\n<html>\n\n## Tentative\n\n<p>hi</p>';
    const htmlFull = `${htmlPrefix}\n</html>\n\nDone.`;
    view.rerender(createElement(Probe, { text: htmlPrefix }));
    expect(latest).toEqual(parseMessage(htmlPrefix));
    view.rerender(createElement(Probe, { text: htmlFull }));
    expect(latest).toEqual(parseMessage(htmlFull));

    // Shrinking (for example folding a reply back to its lead) resets cleanly.
    view.rerender(createElement(Probe, { text: 'Note' }));
    expect(latest).toEqual(parseMessage('Note'));
    view.unmount();
  });
});
