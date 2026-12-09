import { describe, expect, it } from 'vitest';
import { diggerSwitch } from './digger';

describe('diggerSwitch', () => {
  it('stays hidden and reports on for everyone now that Digger is the default', () => {
    for (const channel of ['development', 'production', null] as const) {
      expect(
        diggerSwitch({
          burrow: { diggerNewChats: false, diggerAllTurns: false },
          channel,
        }),
      ).toEqual({
        shown: false,
        on: true,
        calls: [],
      });
      expect(
        diggerSwitch({
          burrow: { diggerNewChats: true, diggerAllTurns: true },
          channel,
          canManage: true,
        }),
      ).toEqual({
        shown: false,
        on: true,
        calls: [],
      });
    }
  });
});
