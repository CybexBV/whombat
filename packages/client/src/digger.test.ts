import { describe, expect, it } from 'vitest';
import { diggerSwitch, diggerSwitchText } from './digger';

describe('diggerSwitch', () => {
  it('shows off on Beta and turns on diggerAllTurns', () => {
    expect(
      diggerSwitch({
        burrow: { diggerNewChats: false, diggerAllTurns: false },
        channel: 'development',
      }),
    ).toEqual({
      shown: true,
      on: false,
      calls: [{ endpoint: 'burrows.setDiggerAllTurns', body: { diggerAllTurns: true } }],
    });
  });

  it('hides on Production while off', () => {
    expect(
      diggerSwitch({
        burrow: { diggerNewChats: false, diggerAllTurns: false },
        channel: 'production',
      }),
    ).toEqual({
      shown: false,
      on: false,
      calls: [],
    });
  });

  it('shows on Production while on so it can be turned off', () => {
    expect(
      diggerSwitch({
        burrow: { diggerNewChats: false, diggerAllTurns: true },
        channel: 'production',
      }),
    ).toEqual({
      shown: true,
      on: true,
      calls: [{ endpoint: 'burrows.setDiggerAllTurns', body: { diggerAllTurns: false } }],
    });
  });

  it('hides while the channel is unknown unless Digger is already on', () => {
    for (const channel of [null, undefined] as const) {
      expect(diggerSwitch({ burrow: {}, channel })).toEqual({
        shown: false,
        on: false,
        calls: [],
      });
      expect(diggerSwitch({ burrow: { diggerAllTurns: true }, channel })).toEqual({
        shown: true,
        on: true,
        calls: [{ endpoint: 'burrows.setDiggerAllTurns', body: { diggerAllTurns: false } }],
      });
      expect(diggerSwitch({ burrow: { diggerNewChats: true }, channel })).toEqual({
        shown: true,
        on: true,
        calls: [
          { endpoint: 'burrows.setDiggerAllTurns', body: { diggerAllTurns: false } },
          { endpoint: 'burrows.setDiggerNewChats', body: { diggerNewChats: false } },
        ],
      });
    }
  });

  it('turns off both settings when diggerNewChats is on', () => {
    expect(
      diggerSwitch({
        burrow: { diggerNewChats: true, diggerAllTurns: true },
        channel: 'development',
      }),
    ).toEqual({
      shown: true,
      on: true,
      calls: [
        { endpoint: 'burrows.setDiggerAllTurns', body: { diggerAllTurns: false } },
        { endpoint: 'burrows.setDiggerNewChats', body: { diggerNewChats: false } },
      ],
    });
    expect(
      diggerSwitch({
        burrow: { diggerNewChats: true, diggerAllTurns: false },
        channel: 'production',
      }),
    ).toEqual({
      shown: true,
      on: true,
      calls: [
        { endpoint: 'burrows.setDiggerAllTurns', body: { diggerAllTurns: false } },
        { endpoint: 'burrows.setDiggerNewChats', body: { diggerNewChats: false } },
      ],
    });
  });

  it('hides for viewers who cannot manage the Whombat', () => {
    expect(
      diggerSwitch({
        burrow: { diggerAllTurns: true, diggerNewChats: true },
        channel: 'development',
        canManage: false,
      }),
    ).toEqual({
      shown: false,
      on: true,
      calls: [],
    });
  });
});

describe('diggerSwitchText', () => {
  it('fills the assistant name in English and Dutch', () => {
    const en = diggerSwitchText('Dusty', 'en-GB');
    expect(en.label).toBe('Use Whombat Engine');
    expect(en.hint).toContain('Dusty');
    expect(en.hint).toContain('Whombat’s');
    expect(en.hint).toContain('Beta');

    const nl = diggerSwitchText('Dusty', 'nl-NL');
    expect(nl.label).toBe('Whombat Engine gebruiken');
    expect(nl.hint).toContain('Dusty');
    expect(nl.hint).toContain('Whombats');
    expect(nl.hint).toContain('Beta');
  });
});
