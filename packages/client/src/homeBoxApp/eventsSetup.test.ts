import { describe, expect, it } from 'vitest';
import {
  eventChangeOf,
  eventForm,
  eventHeardFields,
  eventNamed,
  eventsSetupWords,
  eventWord,
  presenceChangeOf,
  presenceForm,
} from './eventsSetup';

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
