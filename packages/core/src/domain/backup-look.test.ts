import { describe, expect, it } from 'vitest';
import { backupLookDoneLine } from './backup-look';

describe('the line that says how a bring-back went', () => {
  it('names one thing that came back, counts more, says what was here already and who needs a sign-in', () => {
    expect(backupLookDoneLine({ back: 1, already: 0, notBack: 0, titles: ['Roof leak'] })).toContain(
      '“Roof leak”',
    );
    const many = backupLookDoneLine({ back: 3, already: 1, notBack: 0 });
    expect(many).toContain('3 things are');
    expect(many).toContain('1 was');
    const one = backupLookDoneLine({ back: 1, already: 2, notBack: 0 });
    expect(one).toContain('1 thing is');
    expect(one).toContain('2 were');
    expect(backupLookDoneLine({ back: 0, already: 0, notBack: 2 })).toContain('2 things');
    expect(backupLookDoneLine({ back: 0, already: 0, notBack: 0 })).toBeTruthy();
    expect(backupLookDoneLine({ back: 2, already: 0, notBack: 0, signIn: ['Home Assistant'] })).toContain(
      'Home Assistant',
    );
  });
});
