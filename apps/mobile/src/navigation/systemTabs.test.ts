import { describe, expect, it } from 'vitest';
import { BROKEN_WORDS, DOT_BADGE, systemBadgeValue, systemTabLabel, tabBarKind } from './systemTabs';

describe('which bar the tabs get (native-feel.md)', () => {
  it('is iOS’s own along the bottom of an iPhone, ours on Android, our side tabs down the side on either', () => {
    expect(tabBarKind('bottom', 'ios')).toBe('system');
    expect(tabBarKind('bottom', 'android')).toBe('bottom');
    // The Duo, a wide window.
    for (const side of ['left', 'right'] as const) {
      expect(tabBarKind(side, 'ios')).toBe('side');
      expect(tabBarKind(side, 'android')).toBe('side');
    }
  });
});

describe('a badge on iOS’s bar', () => {
  it('writes the count as our bar does, a dot as a badge without words, a count over a dot, else nothing', () => {
    expect(systemBadgeValue({ count: 3, dot: false })).toBe('3');
    expect(systemBadgeValue({ count: 120, dot: false })).toBe('99+');
    expect(systemBadgeValue({ count: 0, dot: true, tone: 'ok' })).toBe(DOT_BADGE);
    expect(systemBadgeValue({ count: 2, dot: true })).toBe('2');
    expect(systemBadgeValue(undefined)).toBeUndefined();
    expect(systemBadgeValue({ count: 0, dot: false })).toBeUndefined();
  });
});

describe('what VoiceOver hears for a tab of iOS’s bar', () => {
  it('is the tab’s name (iOS reads a count from the badge), with what is broken and what a dot means', () => {
    expect(systemTabLabel('Chat', undefined)).toBe('Chat');
    expect(systemTabLabel('Needs you', { count: 3, dot: false })).toBe('Needs you');
    // Every iPhone badge has the same colour, so something that isn’t working is said.
    expect(systemTabLabel('Inbox', { count: 3, dot: false, tone: 'bad' })).toBe(`Inbox, ${BROKEN_WORDS}`);
    expect(systemTabLabel('Inbox', { count: 3, dot: false, tone: 'warn' })).toBe('Inbox');
    const label = systemTabLabel('Settings', { count: 0, dot: true, spoken: 'a newer app is ready' });
    expect(label).toContain('Settings');
    expect(label).toContain('a newer app is ready');
  });
});
