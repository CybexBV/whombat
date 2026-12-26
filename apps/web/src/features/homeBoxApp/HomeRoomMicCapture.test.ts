import { readWavHeader } from '@whombat/client/voice';
import { describe, expect, it } from 'vitest';
import { roomRequest, roomSpeechGate } from './HomeRoomMicCapture';

describe('the start of one spoken request', () => {
  it('only accepts the advertised local phrase in each recording language', () => {
    expect(roomRequest('Hey, Home! Which lights are on?', 'en')).toBe('Which lights are on?');
    expect(roomRequest('Hé computer, zet hem uit.', 'nl')).toBe('zet hem uit.');
    expect(roomRequest('Hey computer, which lights are on?', 'en')).toBeNull();
    expect(roomRequest('Hey home, wie is er thuis?', 'nl')).toBeNull();
    expect(roomRequest('Hé computer', 'nl')).toBeNull();
    expect(roomRequest('Hey, home. -20 degrees.', 'en')).toBe('-20 degrees.');
  });

  it.each([
    ['Hey Whombat, Which lights are on?', 'Which lights are on?'],
    ['  Hey, Wombat! Turn on the Hall Light. ', 'Turn on the Hall Light.'],
    ['HÉ WHOMBAT – Zet de lamp aan.', 'Zet de lamp aan.'],
    ['He\u0301 Wombat, hoe warm is het?', 'hoe warm is het?'],
    ['Hee Whombat: 20 graden', '20 graden'],
    ['Hey, whom bat and in the kitchen.', 'and in the kitchen.'],
    ['Hey Whombat, -20 degrees.', '-20 degrees.'],
    ['Hey Whombat, - 20 degrees.', '- 20 degrees.'],
    ['Hé Wombat. -3%', '-3%'],
    ['Hey, Wombat, .5 degrees', '.5 degrees'],
    ['Hé Whombat, ,5 graden', ',5 graden'],
  ])('keeps only the words after the wake phrase in %s', (words, expected) => {
    expect(roomRequest(words)).toBe(expected);
  });

  it.each([
    'Hey Whombat',
    'Hey Home',
    'Hey homeowner, any lights on?',
    'Tell her Hey Home, turn off the hall',
    'Hé Wombat…!',
    'Whombat switch on the light',
    'Hey Whombats, turn off the hall',
    'Tell her Hey Whombat, who is home?',
    'HeyWhombat who is home?',
    'Hey, who bought the kitchen lights?',
    'Hey, whom bet turn off the kitchen lights.',
    'Hey, whom bats like best?',
    'Hey, whom bat.',
    'Hey, one bat, two bats.',
    'Hey mom, wat wil je doen?',
    'Who is home?',
    'yes',
  ])('ignores %s', (words) => {
    expect(roomRequest(words)).toBeNull();
  });
});

describe('room microphone loudness gate', () => {
  const rate = 48_000;
  const frame = (level: number) => new Float32Array(2_048).fill(level);
  it('discards quiet rooms and short knocks, and caps the lead-in to real speech', () => {
    const take = roomSpeechGate(rate);
    for (let i = 0; i < 400; i++) expect(take(frame(0.005))).toBeNull();
    expect(take(frame(0.6))).toBeNull();
    for (let i = 0; i < 100; i++) expect(take(frame(0))).toBeNull();
    for (let i = 0; i < 20; i++) expect(take(frame(0.08))).toBeNull();
    for (let i = 0; i < 18; i++) expect(take(frame(0))).toBeNull();
    const wav = take(frame(0));
    if (!(wav instanceof Uint8Array)) throw new Error('Missing audio');
    const header = readWavHeader(wav);
    expect(header).toMatchObject({ rate: 16_000, channels: 1, bits: 16 });
    expect(header?.seconds).toBeCloseTo((44 * 2048) / rate, 3);
    expect(take(frame(0))).toBeNull();
  });

  it('rejects continuous noise instead of splitting it into uploads', () => {
    const take = roomSpeechGate(rate);
    for (let i = 0; i < 281; i++) expect(take(frame(0.05))).toBeNull();
    expect(take(frame(0.05))).toBe('long');
  });
});
