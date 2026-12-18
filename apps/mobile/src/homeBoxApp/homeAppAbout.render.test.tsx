/**
 * This app in a home's Settings in the Whombat Home app: its version, What’s new in Whombat Home (the hosted page with
 * `?app=home`) and the privacy policy, in English and Dutch.
 */
import { whatsNewAppText } from '@whombat/client/managed';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';

const opened = vi.hoisted(() => ({ open: vi.fn(async (_url: string) => {}) }));

vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: unknown }) => children,
}));
vi.mock('../managed/openSignInPage', () => ({ openSignInPage: opened.open }));
// The app's own version, as app.config gives it to a Home build.
vi.mock('expo-constants', () => ({
  default: {
    expoConfig: { version: '1.0.0', android: { versionCode: 10000 }, ios: { buildNumber: '10000' } },
  },
}));
// No Whombat around the Home app: nothing to ask for a newer build here.
vi.mock('../managed/useAppUpdate', () => ({ useUpdateCheck: () => null, useAppUpdate: () => null }));
vi.mock('../managed/useAppInstall', () => ({ useAppInstall: () => null }));

const { HomeAppAboutPart } = await import('./HomeAppAboutPart');
const { versionText } = await import('../settings/version');
const { WHATS_NEW_URL, whatsNewRow, whatsNewUrl } = await import('../managed/whatsNew');

describe('this app in a home’s Settings', () => {
  it.each(['en', 'nl'])('shows its version, What’s new in Whombat Home and privacy (%s)', async (locale) => {
    opened.open.mockClear();
    const phone = await renderOnPhone(<HomeAppAboutPart />, { locale });
    const words = whatsNewAppText('home', locale);
    const texts = phone.texts();
    expect(texts).toContain(versionText(locale).app);
    expect(texts.some((t) => t.startsWith('1.0.0'))).toBe(true);
    expect(texts).toContain(words.link);
    expect(texts).toContain(words.linkMeta);
    expect(texts).toContain(versionText(locale).privacy);
    const row = whatsNewRow(locale, 'home');
    const news = phone.buttons().find((b) => b.label === row.label);
    expect(news).toBeTruthy();
    await news?.press();
    expect(opened.open).toHaveBeenCalledWith(whatsNewUrl('home'));
    expect(new URL(whatsNewUrl('home')).searchParams.get('app')).toBe('home');
  });

  it('keeps Whombat’s page where a Whombat’s update is told of', () => {
    expect(WHATS_NEW_URL).toBe(whatsNewUrl());
    expect(new URL(WHATS_NEW_URL).search).toBe('');
    expect(whatsNewRow('en').body).not.toContain('Home');
    expect(whatsNewRow('en', 'home').body).toContain('Whombat Home');
  });
});
