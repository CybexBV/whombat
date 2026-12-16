/**
 * The bottom tab bar, drawn over the demo world: an owner's four tabs in order, each a labelled tab big enough to
 * touch, and a tap on another tab opens it.
 */
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { TABS, tabWords } from '../data/shell';
import { renderOnPhone } from '../test/render';
import { TabBar } from './TabBar';

vi.mock('expo-notifications', () => ({ setBadgeCountAsync: async () => true }));
vi.mock('../data/BurrowProvider', () => ({ useBurrowBase: () => ({ mode: 'fixtures', slug: 'example' }) }));
vi.mock('../managed/context', () => ({ useManaged: () => null }));
vi.mock('../all/host', () => ({ useAllOn: () => false }));
vi.mock('../all/dataContext', () => ({ useAllCounts: () => null }));
vi.mock('../push/elsewhereStore', () => ({ useElsewhere: () => ({ homes: 0, total: 0 }) }));
vi.mock('../settings/useSettingsFacts', () => ({ useSettingsTabDot: () => null }));

describe('the tab bar', () => {
  it('draws the owner’s four tabs, and a tap on another opens it', async () => {
    const navigate = vi.fn();
    const props = {
      state: { index: 0, routes: TABS.map((name) => ({ name, key: `${name}-key` })) },
      navigation: { emit: () => ({ defaultPrevented: false }), navigate },
    } as unknown as BottomTabBarProps;
    const screen = await renderOnPhone(<TabBar {...props} />);
    await screen.settle();

    const tabs = screen.all('Pressable').filter((node) => node.props.accessibilityRole === 'tab');
    const words = tabWords('en');
    expect(tabs.map((tab) => String(tab.props.accessibilityLabel).split(',')[0])).toEqual(
      TABS.map((t) => words[t]),
    );
    expect(tabs.map((tab) => tab.props.accessibilityState?.selected)).toEqual([true, false, false, false]);
    for (const tab of tabs)
      expect(Object.assign({}, ...[tab.props.style].flat())).toMatchObject({ minHeight: 48 });

    await act(async () => {
      tabs[2]?.props.onPress?.({});
    });
    expect(navigate).toHaveBeenCalledWith('Automations');
  });
});
