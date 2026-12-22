import type { EventsSetupInput } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { createSetupChange } from './connectionsSetupChange';
import {
  eventAnswersView,
  eventChangeOf,
  eventForm,
  eventFormProblemText,
  eventHeardFields,
  eventNamed,
  eventsSetupWords,
  eventWord,
  presenceChangeOf,
  presenceForm,
} from './eventsSetup';
import { createFakeHomeApp, FAKE_CALENDARS } from './fake';
import { FAKE_SOURCE_SECRETS } from './fakeConnections';

const w = eventsSetupWords('en');
const broker = 'co_cccccccccccccccc';

describe('a new source', () => {
  it('gets a short name from its name, until the owner types one', () => {
    expect(eventWord('Bélen aan de deur!')).toBe('belen-aan-de-deur');
    expect(eventWord('  ♻  ')).toBe('');
    const form = eventNamed(eventForm('webhook'), 'Letterbox');
    expect(form.word).toBe('letterbox');
    expect(eventNamed({ ...form, word: 'post', ownWord: true }, 'Mail').word).toBe('post');
  });

  it('says what is missing', () => {
    expect(eventChangeOf(eventForm('webhook'))).toEqual({ problem: 'badName' });
    const mqtt = { ...eventNamed(eventForm('mqtt'), 'Hall'), topic: 'hall/#' };
    expect(eventChangeOf(mqtt)).toEqual({ problem: 'noBroker' });
    expect(eventChangeOf({ ...mqtt, broker })).toEqual({ problem: 'badTopic' });
    const calendar = eventNamed(eventForm('calendar'), 'Bins');
    expect(eventChangeOf(calendar)).toEqual({ problem: 'noDashboard' });
    expect(eventChangeOf({ ...calendar, calendar: 'file' })).toEqual({ problem: 'badFile' });
    expect(eventChangeOf(eventNamed(eventForm('camera'), 'Porch'))).toEqual({ problem: 'noCamera' });
  });

  it('refuses an address outside the home, and a login in the path', () => {
    const server = {
      ...eventNamed(eventForm('calendar'), 'Bins'),
      calendar: 'server' as const,
      address: '192.168.4.9',
      path: '/bins.ics',
    };
    expect(eventChangeOf({ ...server, address: '8.8.8.8' })).toEqual({ problem: 'badAddress' });
    expect(eventChangeOf({ ...server, path: '/bins.ics?token=x' })).toEqual({ problem: 'badPath' });
    expect(eventChangeOf(server, { username: 'home', secret: 'made-up' })).toMatchObject({
      change: { spec: { calendar: { login: { username: 'home', password: 'made-up' } } } },
    });
    expect(eventChangeOf(server, { username: '', secret: '' })).toMatchObject({
      change: { spec: { calendar: { login: null } } },
    });
    // The form that stays on screen never has it.
    expect(JSON.stringify(server)).not.toContain('made-up');
  });
});

describe('a calendar server with a login', () => {
  const login = { username: FAKE_SOURCE_SECRETS.username, secret: FAKE_SOURCE_SECRETS.password };
  const formAt = (address: string) => ({
    ...eventNamed(eventForm('calendar'), 'Holidays'),
    calendar: 'server' as const,
    address,
    path: '/holidays.ics',
  });
  function setup(address: string) {
    const box = createFakeHomeApp({ as: 'owner', route: 'home_network' });
    const sent: EventsSetupInput[] = [];
    const states: string[] = [];
    const change = createSetupChange(
      'events.setup',
      () => ({
        call: (call, input) => {
          sent.push(input as EventsSetupInput);
          return box.session.call(call, input);
        },
      }),
      { revision: async () => 1, onState: () => states.push(JSON.stringify(change.state())) },
    );
    const ask = async (
      identity: Parameters<typeof eventChangeOf>[2] = null,
      as: { username: string; secret: string } = login,
    ) => {
      const made = eventChangeOf(formAt(address), as, identity);
      if ('problem' in made) throw new Error(made.problem);
      await change.preview(made.change);
      return change.state();
    };
    return { change, sent, states, ask };
  }

  it('asks who answers first, and sends the login there only after the owner agreed', async () => {
    const { change, sent, states, ask } = setup(FAKE_CALENDARS.server);
    const { answers, preview } = await ask();
    expect(preview).toBeNull();
    expect(answers).toMatchObject({ identity: { kind: 'certificate' }, problem: null, before: null });
    if (!answers) throw new Error('nobody');
    expect(eventAnswersView(answers, FAKE_CALENDARS.server, w, 'en')).toMatchObject({
      warning: null,
      who: { lead: expect.stringContaining(FAKE_CALENDARS.server), sides: [{ key: 'new' }], plain: null },
    });
    // Nothing can be saved yet.
    await change.confirm();
    expect(sent).toHaveLength(1);
    expect(await ask(answers.identity)).toMatchObject({ answers: null, preview: { next: [{}] } });
    expect(sent.at(-1)).toMatchObject({
      change: { spec: { calendar: { identity: answers.identity, login: { username: 'home' } } } },
    });
    await change.confirm();
    expect(change.state().saved).toMatchObject({ row: { name: 'Holidays' } });
    // What a screen draws from never holds the login.
    expect(states.join()).not.toContain(login.secret);
  });

  it('says it when the login would go unencrypted, and when somebody else answers than was checked', async () => {
    const plain = (await setup(FAKE_CALENDARS.plain).ask()).answers;
    expect(plain && eventAnswersView(plain, FAKE_CALENDARS.plain, w, 'en')).toMatchObject({
      warning: null,
      who: { plain: w.who.plain },
    });
    const other = setup(FAKE_CALENDARS.changes);
    const first = (await other.ask()).answers;
    const { answers, preview } = await other.ask(first?.identity);
    expect(preview).toBeNull();
    expect(answers).toMatchObject({ problem: 'changed', before: first?.identity });
    expect(answers && eventAnswersView(answers, 'x', w, 'en')).toMatchObject({
      warning: w.who.changed,
      who: {
        sides: [
          { key: 'old', label: 'Before' },
          { key: 'new', label: 'Now' },
        ],
      },
    });
    expect((await other.ask(answers?.identity)).preview).not.toBeNull();
  });

  it('keeps the same one there when it refuses the login, to try again', async () => {
    const { change, ask } = setup(FAKE_CALENDARS.server);
    const first = (await ask()).answers;
    const { answers, preview } = await ask(first?.identity, { ...login, secret: 'not this one' });
    expect(preview).toBeNull();
    expect(answers).toEqual({ identity: first?.identity, problem: 'login_refused', before: null });
    expect(answers && eventAnswersView(answers, 'x', w, 'en')).toMatchObject({
      warning: null,
      login: 'The login isn’t right.',
      who: { sides: [{ key: 'new', label: null }] },
    });
    expect(
      answers && eventAnswersView({ ...answers, problem: 'login_too_narrow' }, 'x', w, 'en').login,
    ).toContain('may not see');
    // Nothing to save until it takes one.
    await change.confirm();
    expect(change.state().saved).toBeNull();
    expect((await ask(answers?.identity)).preview).not.toBeNull();
  });

  it('has nobody to agree to when nothing answers, and names a login that is only half there', async () => {
    const { answers } = await setup('192.168.4.99').ask();
    expect(answers && eventAnswersView(answers, 'x', w, 'en')).toEqual({
      warning: expect.stringContaining('Nothing responds'),
      login: null,
      who: null,
    });
    const half = eventChangeOf(formAt(FAKE_CALENDARS.server), { username: 'home', secret: '' });
    expect(half).toEqual({ problem: 'badLogin' });
    expect(eventFormProblemText('badLogin', w, 'en')).toContain('both');
    // Without a login there is nobody to agree to first.
    expect(eventChangeOf(formAt(FAKE_CALENDARS.server), null, { kind: 'plain' })).toMatchObject({
      change: { spec: { calendar: { login: null } } },
    });
  });
});

it('takes a device for who is home only when home and away differ', () => {
  const form = { ...presenceForm(), name: 'Router' };
  const person = 'hp_robinrobinrobin';
  expect(presenceChangeOf(form, person)).toMatchObject({
    change: { via: { by: 'webhook' }, freshMinutes: 60 },
  });
  expect(presenceChangeOf({ ...form, fresh: '0' }, person)).toEqual({ problem: 'badFresh' });
  const mqtt = { ...form, by: 'mqtt' as const, broker, topic: 'router/robin' };
  expect(presenceChangeOf({ ...mqtt, away: 'home' }, person)).toEqual({ problem: 'differ' });
  expect(presenceChangeOf(mqtt, person)).toMatchObject({
    change: { via: { home: 'home', away: 'not_home' } },
  });
});

it('says which fields of a message it couldn’t read', () => {
  expect(
    eventHeardFields(
      [
        { field: 'open', read: true, says: true },
        { field: 'level', read: false, says: null },
      ],
      w,
    ),
  ).toEqual(['open: Yes', 'level: not read']);
});
