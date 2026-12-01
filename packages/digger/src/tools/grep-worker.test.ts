import { describe, expect, it } from 'vitest';
import { LineMatcher, LineMatchStopped } from './grep-worker';

describe('Grep’s line matcher', () => {
  it('numbers lines as Grep splits them and stops at the number asked for', async () => {
    const matcher = new LineMatcher({
      source: 'x',
      flags: '',
      deadlineMs: 10_000,
      signal: new AbortController().signal,
    });
    try {
      expect(await matcher.matchingLines('x\r\ny\r\nx\r\n', 10)).toEqual([0, 2]);
      expect(await matcher.matchingLines('x\nx\nx', 2)).toEqual([0, 1]);
      expect(await matcher.matchingLines('', 5)).toEqual([]);
    } finally {
      matcher.close();
    }
  });

  it('agrees with Grep’s own line splitting on awkward line endings', async () => {
    // How `Grep` splits a file for its output (`splitLines` in files.ts).
    const grepLines = (content: string): string[] => {
      if (content.length === 0) return [];
      const normalized = content.replace(/\r\n/g, '\n');
      const lines = normalized.split('\n');
      if (normalized.endsWith('\n')) lines.pop();
      return lines;
    };
    const texts = [
      '\n',
      '\n\n',
      'a',
      'a\n',
      'a\r\nb',
      '\r\r\n',
      'a\r',
      'a\rb\r\n\r\n',
      'b\n\nb\r\n',
      ' \r\n\n',
    ];
    for (const source of ['', '^$', '\\r', 'b']) {
      const matcher = new LineMatcher({
        source,
        flags: '',
        deadlineMs: 10_000,
        signal: new AbortController().signal,
      });
      try {
        const pattern = new RegExp(source);
        for (const text of texts) {
          const expected = grepLines(text).flatMap((line, i) => (pattern.test(line) ? [i] : []));
          expect(await matcher.matchingLines(text, 1000), JSON.stringify({ source, text })).toEqual(expected);
        }
      } finally {
        matcher.close();
      }
    }
  });

  it('ends a match that would never finish as soon as Stop comes', async () => {
    const stop = new AbortController();
    const matcher = new LineMatcher({
      source: '(a+)+$',
      flags: '',
      deadlineMs: 600_000,
      signal: stop.signal,
    });
    // A quick match first, so the worker is up when the endless one is handed over.
    expect(await matcher.matchingLines('aaa', 1)).toEqual([0]);

    const endless = matcher.matchingLines(`${'a'.repeat(60)}b`, 1);
    await new Promise<void>((resolve) => setImmediate(resolve));
    stop.abort();

    await expect(endless).rejects.toMatchObject({ reason: 'cancelled' });
    await expect(matcher.matchingLines('aaa', 1)).rejects.toBeInstanceOf(LineMatchStopped);
    matcher.close();
  });
});
