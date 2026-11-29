import { describe, expect, it } from 'vitest';
import { splitFinal } from './prompt';

describe('splitFinal', () => {
  it('reads quick replies and “More detail” from the last lines, in either order', () => {
    const a = splitFinal('Shall I add it?\nREPLIES: Yes | No\nMORE: why then');
    const b = splitFinal('Shall I add it?\nMORE: why then\nREPLIES: Yes | No');
    for (const r of [a, b])
      expect(r).toEqual({ text: 'Shall I add it?', more: 'why then', replies: ['Yes', 'No'] });
  });

  it('keeps at most three distinct replies that fit a button, without quotes', () => {
    const long = 'x'.repeat(81);
    const r = splitFinal(`Which one?\nREPLIES: “A” | B | A | ${long} | C | D`);
    expect(r.replies).toEqual(['A', 'B', 'C']);
  });

  it('offers nothing for an empty line or text without one', () => {
    expect(splitFinal('Done.\nREPLIES:')).toEqual({ text: 'Done.', more: null, replies: [] });
    expect(splitFinal('Done.')).toEqual({ text: 'Done.', more: null, replies: [] });
  });

  it('reads only the last lines, not a REPLIES: earlier in the text', () => {
    const r = splitFinal('REPLIES: a | b\nThe answer.');
    expect(r).toEqual({ text: 'REPLIES: a | b\nThe answer.', more: null, replies: [] });
  });
});
