import { describe, expect, it } from 'vitest';
import { splitEndLines } from './end-lines';

describe('a reply’s end lines', () => {
  it('reads quick replies and “More detail” from the last lines, in either order', () => {
    const a = splitEndLines('Shall I add it?\nREPLIES: Yes | No\nMORE: why then');
    const b = splitEndLines('Shall I add it?\nMORE: why then\nREPLIES: Yes | No');
    for (const r of [a, b])
      expect(r).toEqual({ text: 'Shall I add it?', more: 'why then', replies: ['Yes', 'No'] });
  });

  it.each([
    ['bold label', '**REPLIES:** Yes, add it | Another day'],
    ['bold label, colon outside', '**Replies**: Yes, add it | Another day'],
    ['the whole line in backticks', '`REPLIES: Yes, add it | Another day`'],
    ['any case', 'replies: Yes, add it | Another day'],
    ['trailing spaces', 'REPLIES:   Yes, add it | Another day   '],
    ['quoted answers', 'REPLIES: “Yes, add it” | `Another day`'],
    ['italic', '_Replies:_ "Yes, add it" | ‘Another day’'],
  ])('accepts the line written with a %s', (_, line) => {
    expect(splitEndLines(`Shall I add it like this?\n${line}\n`)).toEqual({
      text: 'Shall I add it like this?',
      more: null,
      replies: ['Yes, add it', 'Another day'],
    });
  });

  it('reads MORE in upper case or emphasised, and leaves an ordinary “More:” line as text', () => {
    expect(splitEndLines('Disk is full.\n**MORE:** what can go').more).toBe('what can go');
    expect(splitEndLines('Disk is full.\n**More**: what can go').more).toBe('what can go');
    expect(splitEndLines('Disk is full.\n`More: what can go`').more).toBe('what can go');
    expect(splitEndLines('Disk is full.\nMORE: what can go').more).toBe('what can go');
    for (const line of ['More: the logs are in /var/log.', 'more: what can go'])
      expect(splitEndLines(`Disk is full.\n${line}`)).toEqual({
        text: `Disk is full.\n${line}`,
        more: null,
        replies: [],
      });
    // REPLIES stays lenient.
    expect(splitEndLines('Which one?\nReplies: A | B').replies).toEqual(['A', 'B']);
  });

  it('reads Windows line endings and blank lines between and after the end lines', () => {
    expect(splitEndLines('Shall I add it?\r\n\r\nREPLIES: Yes | No\r\n\r\nMORE: why then\r\n\r\n')).toEqual({
      text: 'Shall I add it?',
      more: 'why then',
      replies: ['Yes', 'No'],
    });
  });

  it('takes off only the quotes, backticks and bold that wrap a whole answer', () => {
    expect(
      splitEndLines('What now?\nREPLIES: Add “Dentist” | Restart `nginx` | **Leave it**').replies,
    ).toEqual(['Add “Dentist”', 'Restart `nginx`', 'Leave it']);
    expect(splitEndLines('What now?\n`REPLIES: Yes | Restart `nginx``').replies).toEqual([
      'Yes',
      'Restart `nginx`',
    ]);
    expect(splitEndLines('Which?\nREPLIES: "Dentist" or "Doctor" | “Yes”').replies).toEqual([
      '"Dentist" or "Doctor"',
      'Yes',
    ]);
  });

  it('leaves the first answer its own markup after a plain label', () => {
    expect(splitEndLines('Add it?\nREPLIES: **Yes** | **No**').replies).toEqual(['Yes', 'No']);
    expect(splitEndLines('Add it?\nREPLIES: `Yes` | `No`').replies).toEqual(['Yes', 'No']);
    expect(splitEndLines('Add it?\nREPLIES: _Yes_ | No').replies).toEqual(['Yes', 'No']);
    expect(splitEndLines('Disk is full.\nMORE: **disk details**').more).toBe('disk details');
    expect(splitEndLines('Add it?\n**Replies**: **Yes** | No').replies).toEqual(['Yes', 'No']);
    expect(splitEndLines('Add it?\n**REPLIES:** **Yes** | **No**').replies).toEqual(['Yes', 'No']);
    expect(splitEndLines('Add it?\n**REPLIES: Yes | No**').replies).toEqual(['Yes', 'No']);
  });

  it('keeps at most three distinct replies that fit a button', () => {
    const long = 'x'.repeat(81);
    expect(splitEndLines(`Which one?\nREPLIES: “A” | B | A | ${long} | C | D`).replies).toEqual([
      'A',
      'B',
      'C',
    ]);
  });

  it('offers nothing for an empty line or text without one', () => {
    expect(splitEndLines('Done.\nREPLIES:')).toEqual({ text: 'Done.', more: null, replies: [] });
    expect(splitEndLines('Done.')).toEqual({ text: 'Done.', more: null, replies: [] });
  });

  it('reads only the last lines, each kind once', () => {
    expect(splitEndLines('REPLIES: a | b\nThe answer.')).toEqual({
      text: 'REPLIES: a | b\nThe answer.',
      more: null,
      replies: [],
    });
    expect(splitEndLines('Pick one.\nREPLIES: a\nREPLIES: b | c').text).toBe('Pick one.\nREPLIES: a');
  });

  it('leaves NO_REPLY as the body when end lines follow it', () => {
    expect(splitEndLines('NO_REPLY\nREPLIES: Yes | No\nMORE: x')).toEqual({
      text: 'NO_REPLY',
      more: 'x',
      replies: ['Yes', 'No'],
    });
  });

  it('does not take a line that only starts like one', () => {
    expect(splitEndLines('Here is what changed.\nMore details are in the pull request.').more).toBeNull();
    expect(splitEndLines('Done.\nRepliesLeft: 3').text).toBe('Done.\nRepliesLeft: 3');
  });
});
