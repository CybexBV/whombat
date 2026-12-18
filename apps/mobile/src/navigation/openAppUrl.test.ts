/**
 * Whombat opens its own links in its navigator and hands Whombat Home's on (docs/decisions/product-apps.md): a tapped
 * link to a Home box's page, or to a Whombat's old Home pages, names no screen here.
 */
import { Linking } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { navigationRef, openAppUrl } from './hooks';

vi.mock('expo-web-browser', () => ({ openBrowserAsync: vi.fn(async () => ({ type: 'opened' })) }));
// The navigator's own parts, as a test can load them: a link reads as one screen, opened by one action.
vi.mock('@react-navigation/native', () => ({
  createNavigationContainerRef: () => ({ isReady: () => false, dispatch: () => {}, resetRoot: () => {} }),
  getStateFromPath: (path: string) => ({ routes: [{ name: path.replace(/^\//, '') }] }),
  getActionFromState: (state: { routes: { name: string }[] }) => ({
    type: 'NAVIGATE',
    payload: { name: state.routes[0]?.name },
  }),
  useNavigation: () => ({}),
}));

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';

/** The navigator up, every way it could open a screen watched. */
function ready() {
  vi.spyOn(navigationRef, 'isReady').mockReturnValue(true);
  return {
    dispatch: vi.spyOn(navigationRef, 'dispatch').mockImplementation(() => {}),
    reset: vi.spyOn(navigationRef, 'resetRoot').mockImplementation(() => {}),
    open: vi.spyOn(Linking, 'openURL').mockResolvedValue(true),
  };
}

afterEach(() => vi.restoreAllMocks());

describe('a link opened inside Whombat', () => {
  it('goes on to Whombat Home when it is Home’s, opening no screen here', () => {
    const { dispatch, reset, open } = ready();
    expect(openAppUrl(`whombat://homebox/${BOX}/people`)).toBe(true);
    expect(open).toHaveBeenLastCalledWith(`https://app.whombat.com/homebox/${BOX}/people`);
    // A Whombat's old Home pages: Home's start, carrying nothing.
    expect(openAppUrl('whombat://home/room/kitchen')).toBe(true);
    expect(open).toHaveBeenLastCalledWith('https://app.whombat.com/homebox');
    expect(dispatch).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
  });

  it('opens Whombat’s own screens in its navigator', () => {
    const { dispatch, reset, open } = ready();
    expect(openAppUrl('whombat://vault')).toBe(true);
    expect(dispatch.mock.calls.length + reset.mock.calls.length).toBe(1);
    expect(open).not.toHaveBeenCalled();
  });
});
