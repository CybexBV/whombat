import { PEOPLE } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { createFakeHomeModes } from '../homeBox/fakeModes';
import { homeModesSpoken, homeModeView, homePresenceSpoken, homePresenceView } from './modes';

const NOW = new Date('2026-12-12T14:32:00+01:00');
const o = { locale: 'en', now: NOW, timeZone: 'Europe/Amsterdam' };

describe('which Home boxes have modes and who’s home', () => {
  it('is Home API 2.8 or later', () => {
    expect(homeModesSpoken({ major: 2, minor: 7 })).toBe(false);
    expect(homeModesSpoken({ major: 2, minor: 8 })).toBe(true);
    expect(homePresenceSpoken({ major: 1, minor: 9 })).toBe(false);
    expect(homePresenceSpoken(null)).toBe(false);
  });
});

describe('the mode card', () => {
  const at = '2026-12-12T22:10:00+01:00';
  it('says who or what set it', () => {
    const person = { who: 'person', person: PEOPLE.mara.person, name: PEOPLE.mara.name } as const;
    const nowLater = { ...o, now: new Date('2026-12-12T23:00:00+01:00') };
    expect(homeModeView({ mode: 'night', guests: false, since: at, by: person }, nowLater).line).toContain(
      PEOPLE.mara.name,
    );
    expect(
      homeModeView(
        { mode: 'night', guests: false, since: at, by: person },
        { ...nowLater, person: person.person },
      ).line,
    ).toContain('you');
    const rule = { who: 'rule', rule: 'hr_everyoneleavesaa', name: 'Away when everyone leaves' } as const;
    expect(homeModeView({ mode: 'away', guests: false, since: at, by: rule }, nowLater).line).toContain(
      'Away when everyone leaves',
    );
    const view = homeModeView({ mode: 'away', guests: true, since: at, by: null }, nowLater);
    expect(view.line).toContain('22:10');
    expect(view.guests).toBe(true);
    expect(view.options.map((x) => [x.mode, x.current])).toEqual([
      ['home', false],
      ['away', true],
      ['night', false],
      ['holiday', false],
    ]);
  });
});

describe('who’s home', () => {
  it('puts the person first, then home before away before not known', () => {
    const view = homePresenceView(
      {
        sharing: true,
        people: [
          { ...PEOPLE.teo, state: 'away', since: '2026-12-12T09:00:00+01:00' },
          { ...PEOPLE.ines, state: 'unknown', since: null },
          { ...PEOPLE.mara, state: 'home', since: '2026-12-12T08:10:00+01:00' },
        ],
      },
      { ...o, person: PEOPLE.teo.person },
    );
    expect(view.rows.map((r) => [r.person, r.state])).toEqual([
      [PEOPLE.teo.person, 'away'],
      [PEOPLE.mara.person, 'home'],
      [PEOPLE.ines.person, 'unknown'],
    ]);
    expect(view.rows[0]?.you).toBe(true);
    expect(view.rows[1]?.line).toContain('08:10');
    expect(view.own).toBe('away');
  });

  it('has no own state while the person doesn’t share', () => {
    expect(homePresenceView({ sharing: false, people: [] }, o).own).toBeNull();
  });
});

describe('the made-up Home box', () => {
  const make = () => {
    const said: string[][] = [];
    const modes = createFakeHomeModes({
      now: () => NOW,
      emit: (m) => {
        if (m.kind === 'changed') said.push([...m.what]);
      },
      people: [
        { ...PEOPLE.mara, shares: 'home' },
        { ...PEOPLE.ines, shares: null },
      ],
    });
    return { modes, said };
  };
  const ines = { person: PEOPLE.ines.person, name: PEOPLE.ines.name };

  it('limits a demo check-in to its audience and forgets it on opt-out and expiry', () => {
    let ms = NOW.getTime();
    const { mara, teo } = PEOPLE;
    const modes = createFakeHomeModes({
      now: () => new Date(ms),
      people: [mara, teo, ines].map((p) => ({ ...p, shares: 'home' })),
    });
    const check = (who: { person: string; name: string }) =>
      modes.answer('presence.location', { action: 'read' }, who);
    const send = () =>
      modes.answer(
        'presence.location',
        {
          action: 'set',
          place: 'Library',
          durationMinutes: 15,
          recipients: [ines.person],
        },
        mara,
      );
    expect(send()).toMatchObject({ ok: true, output: { locations: [{ recipients: [ines.person] }] } });
    expect(check(teo)).toMatchObject({ output: { locations: [] } });
    const read = check(ines);
    expect(read).toMatchObject({ output: { locations: [{ place: 'Library' }] } });
    expect(read).not.toHaveProperty('output.locations.0.recipients');
    for (const sharing of [false, true]) modes.answer('presence.share.set', { sharing }, ines);
    expect(check(ines)).toMatchObject({ output: { locations: [] } });
    send();
    ms += 15 * 60_000;
    expect(check(ines)).toMatchObject({ output: { locations: [] } });
    send();
    modes.forget(mara.person);
    expect(check(ines)).toMatchObject({ output: { locations: [] } });
  });

  it('sets the mode as the person and says it changed', () => {
    const { modes, said } = make();
    const out = modes.answer('mode.set', { mode: 'night', guests: true }, ines);
    expect(out).toEqual({
      ok: true,
      output: expect.objectContaining({ mode: 'night', guests: true, by: expect.objectContaining(ines) }),
    });
    expect(said).toEqual([['mode']]);
    expect(modes.answer('mode.set', { mode: 'away' }, { ...ines, readOnly: true })?.ok).toBe(false);
  });

  it('keeps nothing of a report until the person shares, and forgets it when they stop', () => {
    const { modes, said } = make();
    expect(modes.answer('presence.report', { at: 'home', via: 'manual' }, ines)).toEqual({
      ok: true,
      output: { sharing: false, state: 'unknown', since: null },
    });
    modes.answer('presence.share.set', { sharing: true }, ines);
    modes.answer('presence.report', { at: 'away', via: 'geofence' }, ines);
    const seen = modes.answer('presence', {}, ines);
    expect(
      seen?.ok && (seen.output as { people: { person: string; state: string }[] }).people,
    ).toContainEqual(expect.objectContaining({ person: ines.person, state: 'away' }));
    modes.answer('presence.share.set', { sharing: false }, ines);
    const after = modes.answer('presence', {}, ines);
    expect(
      after?.ok && (after.output as { people: { person: string }[] }).people.map((p) => p.person),
    ).toEqual([PEOPLE.mara.person]);
    expect(said.every((w) => w[0] === 'presence')).toBe(true);
    expect(modes.answer('rules', {}, ines)).toBeUndefined();
  });
});
