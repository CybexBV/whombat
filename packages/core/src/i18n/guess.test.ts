import { describe, expect, it } from 'vitest';
import { messageLanguage, replyLanguageFor } from './guess';

describe('the language a message is in', () => {
  it.each([
    'is the docs page updated too?',
    'Why do the two environments show different version numbers?',
    'Yes, add it',
    'Can you check whether the backup ran last night?',
  ])('reads English: %s', (text) => expect(messageLanguage(text)).toBe('en'));

  it.each([
    'Zal ik hem zo toevoegen?',
    'Waarom staat er een andere versie op de beta?',
    'Kun je kijken of de back-up vannacht gelukt is?',
    'Ja, voeg hem maar toe',
  ])('reads Dutch: %s', (text) => expect(messageLanguage(text)).toBe('nl'));

  it.each([
    'ok',
    'ja',
    'Thanks',
    '👍',
    'https://example.com/docs/release-notes',
    'Add to calendar',
    'Not useful',
  ])('can’t tell from something this short: %s', (text) => expect(messageLanguage(text)).toBeNull());

  it.each([
    ['Waarom crasht PostgreSQL telkens?', 'nl'],
    ['Kun je de back-up checken?', 'nl'],
    ['Wat is er mis met pve-02?', 'nl'],
    ['Draait pve-02 nog?', 'nl'],
    ['Hoe laat?', 'nl'],
    ['Werkt Plex weer?', 'nl'],
    ['Is the NAS up?', 'en'],
    ['Why is web-03 slow?', 'en'],
    ['Does Plex work?', 'en'],
    ['How come?', 'en'],
    ['Where’s the log?', 'en'],
    ['Is alles ok?', 'nl'],
    ['Waarom mislukt de back-up?', 'nl'],
    ['Is de back-up gelukt?', 'nl'],
    ['Is alles up-to-date?', 'nl'],
    ['Draait Plex?', 'nl'],
    ['Lukt het?', 'nl'],
    ['Is Proxmox up?', 'en'],
    ['Can you check the NAS?', 'en'],
    ['Is Plex running?', 'en'],
    ['Is Proxmox down?', 'en'],
    ['What’s wrong with pve-02?', 'en'],
    ['Is it done?', 'en'],
    ['Is it fixed?', 'en'],
    ['Is it ok?', 'en'],
    ['Any news?', 'en'],
    ['Is de NAS online?', 'nl'],
    ['Staat er iets?', 'nl'],
    ['Is dat ok?', 'nl'],
  ] as const)('reads a short technical question: %s', (text, language) =>
    expect(messageLanguage(text)).toBe(language),
  );

  it.each([
    'Call Dan',
    'Run de-dupe now',
    'Change it',
    'Mark done',
    'Restart nginx',
    'Why?',
    'Waarom?',
    'Afspraak do 14:00',
    'Is de NAS fixed?',
    'Is het done?',
  ])('can’t tell from one word that might be either: %s', (text) => expect(messageLanguage(text)).toBeNull());

  it.each(['Is web-03 ok?', 'Proxmox?', 'Status pve-02', 'Is de server down?', 'Back-up?', 'Update Plex'])(
    'can’t tell from a short question in words both use: %s',
    (text) => expect(messageLanguage(text)).toBeNull(),
  );

  it('can’t tell from a message that mixes both evenly', () => {
    expect(messageLanguage('ja, the build')).toBeNull();
    expect(messageLanguage('dank je, thanks for it')).toBeNull();
    expect(messageLanguage('Waarom is the backup kapot?')).toBeNull();
  });

  it('leaves code, links and mentions out', () => {
    expect(messageLanguage('`de het een` https://example.com/the/and/it')).toBeNull();
    expect(messageLanguage('@Dusty kun je dit even nakijken?')).toBe('nl');
  });
});

describe('the language a reply is in', () => {
  it('follows the person’s message over their setting', () => {
    expect(replyLanguageFor({ message: 'is the docs page updated too?', earlier: [], setting: 'nl' })).toBe(
      'en',
    );
    expect(replyLanguageFor({ message: 'Werkt de back-up weer?', earlier: [], setting: 'en' })).toBe('nl');
  });

  it('falls back to their earlier messages, newest first, then the setting', () => {
    const earlier = ['ok', 'Can you look at the disk on the NAS?', 'Kijk je even naar de schijf?'];
    expect(replyLanguageFor({ message: 'ja', earlier, setting: 'nl' })).toBe('en');
    expect(replyLanguageFor({ message: '👍', earlier: ['ok'], setting: 'nl' })).toBe('nl');
    expect(replyLanguageFor({ message: null, earlier: [], setting: 'en' })).toBe('en');
  });
});
