/** What the agent says when its turn carries on after a usage limit's reset (docs/decisions/resourceful-agents.md RA-32). */
import { describe, expect, it } from 'vitest';
import { carriesOnText } from './failure';

describe('a usage limit’s message', () => {
  it('says the agent carries on after the reset instead of asking for Try again', () => {
    const said = carriesOnText(
      'The usage limit was reached. It resets at 14:00; press Try again after that.',
    );
    expect(said).toContain('resets at 14:00');
    expect(said).toContain('carry on');
    expect(said).not.toContain('Try again');
    const other = carriesOnText('Something else.');
    expect(other).toMatch(/^Something else\. .*carry on/);
  });
});
