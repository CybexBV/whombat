import { describe, expect, it } from 'vitest';
import { WHATS_NEW_PATH } from './updates';
import {
  appReadsPoint,
  changelogForApp,
  changelogPointAudience,
  whatsNewAppOf,
  whatsNewAppText,
  whatsNewPathFor,
} from './whatsNewApps';

const CHANGELOG = `# What's new in Whombat

New things and fixes you can notice, newest first.

## 18 December 2026

- [Home] Scenes can dim the lights slowly.
- [Whombat and Home] Your passkey opens both apps.
- Chats load faster.
- [Whombat] Servers show their disks.

## 17 December 2026

- [Home] Cameras show live pictures when the owner
  allows it.
- [Beta] Tags that name no app stay as written.

## 16 December 2026

- [Both] Sign-in links open the app that asked.

---

**Keeping this page up to date.** Lines below the rule are for those who keep it.
`;

/** The points of a changelog as an app reads it, per day. */
function points(markdown: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  let day = '';
  for (const line of markdown.split('\n')) {
    if (line.startsWith('## ')) {
      day = line.slice(3);
      out[day] = [];
    } else if (line.startsWith('- ')) out[day]?.push(line.slice(2));
    else if (/^\s+\S/.test(line) && day) {
      const list = out[day] as string[];
      list[list.length - 1] = `${list.at(-1)} ${line.trim()}`;
    }
  }
  return out;
}

describe('changelog audiences', () => {
  it('reads the app a point names, and leaves untagged points to Whombat', () => {
    expect(changelogPointAudience('Chats load faster.')).toEqual({
      audience: 'whombat',
      text: 'Chats load faster.',
    });
    expect(changelogPointAudience('[Home] Scenes dim.')).toEqual({ audience: 'home', text: 'Scenes dim.' });
    expect(changelogPointAudience('[Whombat Home] Scenes dim.').audience).toBe('home');
    expect(changelogPointAudience('[Whombat] Disks.')).toEqual({ audience: 'whombat', text: 'Disks.' });
    for (const tag of ['[Whombat and Home]', '[Both]', '[home, whombat]', '[Whombat & Home]'])
      expect(changelogPointAudience(`${tag} Passkeys.`)).toEqual({ audience: 'both', text: 'Passkeys.' });
    // Brackets that name no app are words of the line, which stays Whombat's.
    expect(changelogPointAudience('[Beta] Tags.')).toEqual({ audience: 'whombat', text: '[Beta] Tags.' });
  });

  it('shows each app its own points and the shared ones', () => {
    expect(appReadsPoint('whombat', 'whombat')).toBe(true);
    expect(appReadsPoint('whombat', 'both')).toBe(true);
    expect(appReadsPoint('whombat', 'home')).toBe(false);
    expect(appReadsPoint('home', 'home')).toBe(true);
    expect(appReadsPoint('home', 'both')).toBe(true);
    expect(appReadsPoint('home', 'whombat')).toBe(false);
  });

  it('gives Whombat its file as before, without Home’s points or any tag', () => {
    const whombat = changelogForApp(CHANGELOG, 'whombat');
    expect(whombat.markdown.startsWith("# What's new in Whombat\n\nNew things and fixes")).toBe(true);
    expect(points(whombat.markdown)).toEqual({
      '18 December 2026': [
        'Your passkey opens both apps.',
        'Chats load faster.',
        'Servers show their disks.',
      ],
      '17 December 2026': ['[Beta] Tags that name no app stay as written.'],
      '16 December 2026': ['Sign-in links open the app that asked.'],
    });
    expect(whombat.days).toBe(3);
    expect(whombat.markdown).not.toContain('Keeping this page');
    // No app named is Whombat, as before Home had an app of its own.
    expect(changelogForApp(CHANGELOG).markdown).toBe(whombat.markdown);
  });

  it('gives Home its own heading and only its points and the shared ones, with their next lines', () => {
    const home = changelogForApp(CHANGELOG, 'home');
    expect(home.markdown.split('\n')[0]).toContain('Whombat Home');
    expect(home.markdown).not.toContain("What's new in Whombat\n");
    expect(points(home.markdown)).toEqual({
      '18 December 2026': ['Scenes can dim the lights slowly.', 'Your passkey opens both apps.'],
      '17 December 2026': ['Cameras show live pictures when the owner allows it.'],
      '16 December 2026': ['Sign-in links open the app that asked.'],
    });
    expect(home.days).toBe(3);
  });

  it('leaves out a day with nothing for the app, and says so when nothing is left', () => {
    const onlyWhombat = '# What’s new\n\n## 18 December 2026\n\n- Chats load faster.\n';
    const home = changelogForApp(onlyWhombat, 'home');
    expect(home.days).toBe(0);
    expect(home.markdown).not.toContain('18 December 2026');
    expect(home.markdown).not.toContain('Chats load faster.');
    expect(home.markdown.trim().split('\n\n')).toHaveLength(3);
  });

  it('reads the app from an address and links to each app’s page', () => {
    expect(whatsNewAppOf('?app=home')).toBe('home');
    expect(whatsNewAppOf(new URLSearchParams('app=home&x=1'))).toBe('home');
    expect(whatsNewAppOf('?app=whombat')).toBe('whombat');
    expect(whatsNewAppOf('?app=elsewhere')).toBe('whombat');
    expect(whatsNewAppOf('')).toBe('whombat');
    expect(whatsNewAppOf(null)).toBe('whombat');
    expect(whatsNewPathFor('whombat')).toBe(WHATS_NEW_PATH);
    expect(whatsNewPathFor(undefined)).toBe(WHATS_NEW_PATH);
    expect(whatsNewAppOf(new URL(`https://example.com${whatsNewPathFor('home')}`).search)).toBe('home');
  });

  it('names Whombat Home in its row, in English and Dutch', () => {
    const en = whatsNewAppText('home', 'en');
    const nl = whatsNewAppText('home', 'nl');
    expect(en.linkMeta).toContain('Whombat Home');
    expect(en.readLabel).toContain('Whombat Home');
    expect(nl.linkMeta).toContain('Whombat Home');
    expect(nl.linkMeta).not.toBe(en.linkMeta);
    expect(nl.open).not.toBe(en.open);
    expect(whatsNewAppText('whombat', 'en').linkMeta).not.toContain('Home');
  });
});
