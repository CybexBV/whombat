/**
 * Whombat's way to Whombat Home: a home opened from a Whombat's page, a link or a tap opens Home's https link (the
 * Home app where it is installed, else the browser); Whombat's own page stays drawn and no home's pages show in it.
 */
import { Linking } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { Text } from '../theme/Text';
import { Button } from '../ui/primitives';
import { homePagesOver, useOpenHomePages } from './over';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));

function Place() {
  const open = useOpenHomePages();
  return (
    <>
      <Text>The Whombat</Text>
      <Button label="Open Linden Lane" onPress={() => open({ screen: 'box', box: 'box_linden' })} />
    </>
  );
}

const opened = () => vi.mocked(Linking.openURL).mock.calls.map(([url]) => url);

describe('Whombat’s way to Whombat Home', () => {
  afterEach(() => vi.restoreAllMocks());

  it('opens a home in Whombat Home, with the Whombat still shown', async () => {
    vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const screen = await renderOnPhone(<Place />);
    await screen
      .buttons()
      .find((b) => b.label === 'Open Linden Lane')
      ?.press();
    expect(opened()).toEqual([expect.stringMatching(/^https:\/\/[^/]+\/homebox\/box_linden$/)]);
    expect(screen.texts()).toContain('The Whombat');
    await screen.unmount();
  });

  it('takes every link and tap for a home, and never puts an invite in the link', () => {
    vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    expect(homePagesOver.open({ screen: 'add', invite: 'box.secret' })).toBe(true);
    expect(homePagesOver.open({ screen: 'box', box: 'box_linden', page: 'settings' })).toBe(true);
    homePagesOver.close();
    const urls = opened();
    expect(urls[0]).toMatch(/\/homebox$/);
    expect(urls[1]).toMatch(/\/homebox\/box_linden\/settings$/);
    expect(urls.join(' ')).not.toContain('secret');
  });
});
